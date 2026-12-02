import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { install, listBackups, uninstall } from '../src/cli/install.ts';

const NODE = 'C:\\Program Files\\nodejs\\node.exe';
const HOOK = 'C:\\Users\\x\\.agentorbit\\hook\\agentorbit-hook.mjs';

let dir: string;
let settingsPath: string;
let backupsDir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentorbit-install-'));
  settingsPath = path.join(dir, 'claude', 'settings.json');
  backupsDir = path.join(dir, 'backups');
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const opts = (extra: object = {}) => ({ settingsPath, nodePath: NODE, hookPath: HOOK, backupsDir, ...extra });
const un = (extra: object = {}) => ({ settingsPath, backupsDir, ...extra });
const put = (s: string) => {
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, s);
};
const bytes = () => fs.readFileSync(settingsPath);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const listing = () => (fs.existsSync(backupsDir) ? fs.readdirSync(backupsDir).sort() : []);

describe('install', () => {
  it('arquivo ausente: cria settings (e a pasta) e backup vazio com existed=false', () => {
    const r = install(opts());
    expect(r.status).toBe('installed');
    const written = JSON.parse(bytes().toString('utf8'));
    expect(Object.keys(written.hooks)).toHaveLength(10);
    expect(written.hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: NODE, args: [HOOK], async: true, timeout: 10 }] }]);
    const [b] = listBackups(backupsDir, settingsPath);
    expect(b?.bytes.length).toBe(0);
    expect(b?.meta.existed).toBe(false);
    expect(r.backupPath).toBe(b?.file);
  });

  it('arquivo vazio e {}', () => {
    put('   \n');
    expect(install(opts()).status).toBe('installed');
    put('{}');
    expect(install(opts()).status).toBe('installed');
  });

  it('preserva outras chaves e hooks do usuário', () => {
    put(JSON.stringify({ model: 'opus', permissions: { deny: ['x'] }, hooks: { Stop: [{ matcher: 'm', hooks: [{ type: 'command', command: 'u' }] }] } }, null, 2));
    install(opts());
    const w = JSON.parse(bytes().toString('utf8'));
    expect(w.model).toBe('opus');
    expect(w.permissions).toEqual({ deny: ['x'] });
    expect(w.hooks.Stop).toHaveLength(2);
    expect(w.hooks.Stop[0]).toEqual({ matcher: 'm', hooks: [{ type: 'command', command: 'u' }] });
    expect(Object.keys(w)).toEqual(['model', 'permissions', 'hooks']);
  });

  it('backup tem os bytes exatos e meta com sha256 correto', () => {
    const original = '\uFEFF{\r\n\t"model": "x"\r\n}\r\n';
    put(original);
    const orig = bytes();
    const r = install(opts());
    expect(fs.readFileSync(r.backupPath as string).equals(orig)).toBe(true);
    const metaFile = (r.backupPath as string).replace(/\.json$/, '.meta.json');
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    expect(meta).toMatchObject({ existed: true, sha256: sha(orig), settingsPath: path.resolve(settingsPath) });
    expect(typeof meta.createdAt).toBe('string');
    expect(path.basename(r.backupPath as string)).toMatch(/^settings-\d{8}-\d{6}-\d{3}(-\d+)?\.json$/);
  });

  it('preserva BOM, CRLF, tab e ausência de quebra final ao escrever', () => {
    put('\uFEFF{\r\n\t"model": "x"\r\n}');
    install(opts());
    const s = bytes().toString('utf8');
    expect(s.startsWith('\uFEFF{\r\n\t"model": "x",\r\n\t"hooks"')).toBe(true);
    expect(s.endsWith('}')).toBe(true);
    expect(s.replaceAll('\r\n', '').includes('\n')).toBe(false);
  });

  it('idempotente: segunda é unchanged, sem escrita nem novo backup', () => {
    install(opts());
    const first = bytes();
    const files = listing();
    const r = install(opts());
    expect(r.status).toBe('unchanged');
    expect(bytes().equals(first)).toBe(true);
    expect(listing()).toEqual(files);
  });

  it('mudar nodePath atualiza sem duplicar', () => {
    install(opts());
    const r = install(opts({ nodePath: 'D:\\n\\node.exe' }));
    expect(r.status).toBe('updated');
    const w = JSON.parse(bytes().toString('utf8'));
    for (const g of Object.values(w.hooks) as Array<Array<{ hooks: Array<{ command: string }> }>>) {
      expect(g).toHaveLength(1);
      expect(g[0]?.hooks).toHaveLength(1);
      expect(g[0]?.hooks[0]?.command).toBe('D:\\n\\node.exe');
    }
  });

  it('dois backups no mesmo milissegundo têm nomes únicos', () => {
    const RealDate = Date;
    const fixed = new RealDate('2026-12-02T10:00:00.123Z').getTime();
    globalThis.Date = class extends RealDate {
      constructor(...a: unknown[]) {
        // @ts-expect-error repasse variádico
        super(...(a.length ? a : [fixed]));
      }
      static override now() {
        return fixed;
      }
    } as DateConstructor;
    try {
      put('{"a":1}');
      install(opts());
      install(opts({ nodePath: 'D:\\n\\node.exe' }));
    } finally {
      globalThis.Date = RealDate;
    }
    const jsons = listing().filter((n) => !n.endsWith('.meta.json'));
    expect(jsons).toHaveLength(2);
    expect(listBackups(backupsDir, settingsPath)).toHaveLength(2);
  });

  it('JSON inválido: lança, arquivo intacto, sem backup', () => {
    put('{ "a": ');
    const before = bytes();
    expect(() => install(opts())).toThrow();
    expect(() => uninstall(un())).toThrow();
    expect(bytes().equals(before)).toBe(true);
    expect(listing()).toEqual([]);
    put('[1,2]');
    expect(() => install(opts())).toThrow();
    expect(listing()).toEqual([]);
  });

  it('dryRun não escreve nada e devolve diff com linhas +', () => {
    put('{\n  "model": "x"\n}\n');
    const before = bytes();
    const r = install(opts({ dryRun: true }));
    expect(r.status).toBe('installed');
    expect(r.backupPath).toBeUndefined();
    expect(bytes().equals(before)).toBe(true);
    expect(fs.existsSync(backupsDir)).toBe(false);
    expect(r.diff.split('\n').some((l) => l.startsWith('+ '))).toBe(true);
    expect(r.before).toEqual({ model: 'x' });
    expect(Object.keys(r.after.hooks as object)).toHaveLength(10);

    fs.rmSync(settingsPath);
    install(opts({ dryRun: true }));
    expect(fs.existsSync(settingsPath)).toBe(false);
  });
});

describe('uninstall', () => {
  it('ausente ou sem nossos hooks → not-installed, nada escrito', () => {
    expect(uninstall(un()).status).toBe('not-installed');
    put('{"model":"x"}');
    expect(uninstall(un()).status).toBe('not-installed');
    expect(listing()).toEqual([]);
  });

  it('restaura byte a byte após install', () => {
    const original = '{\n  "model": "opus",\n  "permissions": {\n    "allow": []\n  }\n}\n';
    put(original);
    const h = sha(bytes());
    install(opts());
    const r = uninstall(un());
    expect(r.status).toBe('uninstalled');
    expect(r.restoredFrom).toBeDefined();
    expect(sha(bytes())).toBe(h);
  });

  it.each([
    ['hooks vazio', '{\n  "model": "opus",\n  "hooks": {}\n}\n'],
    ['evento com lista vazia', '{\n  "hooks": {\n    "PostToolUse": []\n  }\n}\n'],
    ['lista vazia ao lado de hook do usuário', '{"hooks":{"Stop":[],"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"x"}]}]}}'],
  ])('restaura byte a byte com contêineres de hooks vazios do usuário (%s)', (_nome, original) => {
    put(original);
    const h = sha(bytes());
    install(opts());
    install(opts());
    const r = uninstall(un());
    expect(r.restoredFrom).toBeDefined();
    expect(sha(bytes())).toBe(h);
  });

  it('restaura após install repetido', () => {
    put('{"model":"opus"}');
    const h = sha(bytes());
    install(opts());
    install(opts());
    uninstall(un());
    expect(sha(bytes())).toBe(h);
  });

  it('restaura após install com nodePath mudado', () => {
    put('{"model":"opus"}');
    const h = sha(bytes());
    install(opts());
    install(opts({ nodePath: 'D:\\n\\node.exe' }));
    uninstall(un());
    expect(sha(bytes())).toBe(h);
  });

  it('original com CRLF + tab + BOM', () => {
    put('\uFEFF{\r\n\t"model": "opus",\r\n\t"env": {\r\n\t\t"A": "1"\r\n\t}\r\n}\r\n');
    const orig = bytes();
    install(opts());
    uninstall(un());
    expect(bytes().equals(orig)).toBe(true);
  });

  it('original ausente: o arquivo some', () => {
    install(opts());
    expect(fs.existsSync(settingsPath)).toBe(true);
    const r = uninstall(un());
    expect(r.status).toBe('uninstalled');
    expect(fs.existsSync(settingsPath)).toBe(false);
  });

  it("original '' vazio", () => {
    put('');
    install(opts());
    uninstall(un());
    expect(bytes().length).toBe(0);
  });

  it('usuário editou depois: mantém a edição e remove só os nossos', () => {
    put('{\n  "model": "opus"\n}\n');
    install(opts());
    const w = JSON.parse(bytes().toString('utf8'));
    w.theme = 'dark';
    w.hooks.Stop.unshift({ hooks: [{ type: 'command', command: 'meu.sh' }] });
    fs.writeFileSync(settingsPath, JSON.stringify(w, null, 2) + '\n');
    const r = uninstall(un());
    expect(r.status).toBe('uninstalled');
    expect(r.restoredFrom).toBeUndefined();
    expect(JSON.parse(bytes().toString('utf8'))).toEqual({
      model: 'opus',
      theme: 'dark',
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'meu.sh' }] }] },
    });
    expect(bytes().toString('utf8').endsWith('}\n')).toBe(true);
  });

  it('faz backup do estado atual antes de desinstalar', () => {
    install(opts());
    const withOurs = bytes();
    const r = uninstall(un());
    expect(fs.readFileSync(r.backupPath as string).equals(withOurs)).toBe(true);
  });

  it('dryRun não escreve nada', () => {
    put('{"model":"x"}');
    install(opts());
    const before = bytes();
    const files = listing();
    const r = uninstall(un({ dryRun: true }));
    expect(r.status).toBe('uninstalled');
    expect(r.diff.split('\n').some((l) => l.startsWith('- '))).toBe(true);
    expect(bytes().equals(before)).toBe(true);
    expect(listing()).toEqual(files);
  });

  it('ignora backups de outro settingsPath', () => {
    put('{"model":"x"}');
    install(opts());
    const other = path.join(dir, 'outro', 'settings.json');
    expect(listBackups(backupsDir, other)).toEqual([]);
    expect(listBackups(backupsDir, settingsPath)).toHaveLength(1);
  });
});
