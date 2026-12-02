// Instalação/desinstalação dos hooks no settings.json, com backup, dry-run e escrita atômica.
// Todas as funções recebem caminhos explícitos (nunca assumem ~/.claude).

import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildHandler,
  deepEqual,
  diffSettings,
  merge,
  parseSettings,
  serializeSettings,
  unmerge,
  withoutEmptyHooks,
  type JsonObject,
  type TextFormat,
} from './settings.ts';

export interface InstallOptions {
  settingsPath: string;
  nodePath: string;
  hookPath: string;
  backupsDir: string;
  dryRun?: boolean;
}

export interface UninstallOptions {
  settingsPath: string;
  backupsDir: string;
  dryRun?: boolean;
}

export interface InstallResult {
  status: 'installed' | 'updated' | 'unchanged';
  before: JsonObject;
  after: JsonObject;
  diff: string;
  backupPath?: string;
}

export interface UninstallResult {
  status: 'uninstalled' | 'not-installed';
  before: JsonObject;
  after: JsonObject;
  diff: string;
  restoredFrom?: string;
  backupPath?: string;
}

export interface BackupMeta {
  existed: boolean;
  sha256: string;
  settingsPath: string;
  createdAt: string;
}

interface Current {
  existed: boolean;
  bytes: Buffer;
  value: JsonObject;
  format: TextFormat;
}

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

function readCurrent(settingsPath: string): Current {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(settingsPath);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      const { value, format } = parseSettings('');
      return { existed: false, bytes: Buffer.alloc(0), value, format };
    }
    throw e;
  }
  // Lança se o JSON for inválido — antes de qualquer escrita.
  const { value, format } = parseSettings(bytes.toString('utf8'));
  return { existed: true, bytes, value, format };
}

function atomicWrite(file: string, data: Buffer | string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // ignora
    }
    throw e;
  }
}

function stamp(d: Date): string {
  const p = (n: number, l = 2) => String(n).padStart(l, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}-${p(d.getUTCMilliseconds(), 3)}`;
}

/** Grava o backup (bytes exatos + meta). Devolve o caminho do arquivo de backup. */
function writeBackup(backupsDir: string, settingsPath: string, cur: Current): string {
  fs.mkdirSync(backupsDir, { recursive: true });
  const now = new Date();
  const base = `settings-${stamp(now)}`;
  let name = base;
  for (let n = 1; ; n++) {
    try {
      fs.writeFileSync(path.join(backupsDir, `${name}.json`), cur.bytes, { flag: 'wx' });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      name = `${base}-${n}`;
    }
  }
  const meta: BackupMeta = {
    existed: cur.existed,
    sha256: sha256(cur.bytes),
    settingsPath: path.resolve(settingsPath),
    createdAt: now.toISOString(),
  };
  fs.writeFileSync(path.join(backupsDir, `${name}.meta.json`), JSON.stringify(meta, null, 2) + '\n');
  return path.join(backupsDir, `${name}.json`);
}

const samePath = (a: string, b: string): boolean => {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
};

export interface BackupEntry {
  file: string;
  meta: BackupMeta;
  bytes: Buffer;
}

/** Backups do mesmo settingsPath, do mais novo ao mais antigo (só os íntegros). */
export function listBackups(backupsDir: string, settingsPath: string): BackupEntry[] {
  let names: string[];
  try {
    names = fs.readdirSync(backupsDir);
  } catch {
    return [];
  }
  const bases = names
    .filter((n) => /^settings-.+\.meta\.json$/.test(n))
    .map((n) => n.slice(0, -'.meta.json'.length))
    .sort()
    .reverse();
  const out: BackupEntry[] = [];
  for (const base of bases) {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(backupsDir, `${base}.meta.json`), 'utf8')) as BackupMeta;
      if (!samePath(meta.settingsPath, settingsPath)) continue;
      const file = path.join(backupsDir, `${base}.json`);
      const bytes = fs.readFileSync(file);
      if (sha256(bytes) !== meta.sha256) continue;
      out.push({ file, meta, bytes });
    } catch {
      // backup ilegível: ignora
    }
  }
  return out;
}

export function install(opts: InstallOptions): InstallResult {
  const cur = readCurrent(opts.settingsPath);
  const after = merge(cur.value, buildHandler(opts.nodePath, opts.hookPath));
  const hadOurs = !deepEqual(cur.value, unmerge(cur.value));
  if (deepEqual(cur.value, after)) {
    return { status: 'unchanged', before: cur.value, after, diff: '' };
  }
  const result: InstallResult = {
    status: hadOurs ? 'updated' : 'installed',
    before: cur.value,
    after,
    diff: diffSettings(cur.value, after),
  };
  if (opts.dryRun) return result;
  result.backupPath = writeBackup(opts.backupsDir, opts.settingsPath, cur);
  atomicWrite(opts.settingsPath, serializeSettings(after, cur.format));
  return result;
}

export function uninstall(opts: UninstallOptions): UninstallResult {
  const cur = readCurrent(opts.settingsPath);
  if (!cur.existed) return { status: 'not-installed', before: cur.value, after: cur.value, diff: '' };
  const stripped = unmerge(cur.value);
  if (deepEqual(cur.value, stripped)) {
    return { status: 'not-installed', before: cur.value, after: cur.value, diff: '' };
  }

  // Backup cujo conteúdo é o atual sem os nossos hooks. Primeiro a igualdade exata; depois ignorando
  // contêineres de hooks vazios que o usuário tinha e o unmerge não tem como saber (ver withoutEmptyHooks).
  const parsedBackups = listBackups(opts.backupsDir, opts.settingsPath).flatMap((b) => {
    try {
      return [{ b, v: b.meta.existed ? parseSettings(b.bytes.toString('utf8')).value : {} }];
    } catch {
      return [];
    }
  });
  const loose = withoutEmptyHooks(stripped);
  const match = (
    parsedBackups.find(({ v }) => deepEqual(v, stripped)) ?? parsedBackups.find(({ v }) => deepEqual(withoutEmptyHooks(v), loose))
  )?.b;
  const after = match ? (match.meta.existed ? parseSettings(match.bytes.toString('utf8')).value : {}) : stripped;
  const result: UninstallResult = {
    status: 'uninstalled',
    before: cur.value,
    after,
    diff: diffSettings(cur.value, after),
  };
  if (match) result.restoredFrom = match.file;
  if (opts.dryRun) return result;

  result.backupPath = writeBackup(opts.backupsDir, opts.settingsPath, cur);
  if (match) {
    if (match.meta.existed) atomicWrite(opts.settingsPath, match.bytes);
    else fs.rmSync(opts.settingsPath, { force: true });
  } else {
    atomicWrite(opts.settingsPath, serializeSettings(stripped, cur.format));
  }
  return result;
}
