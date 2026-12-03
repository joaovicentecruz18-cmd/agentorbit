// Catálogo dos agentes instalados em ~/.claude/agents: só nome e modelo (família) do frontmatter.
// Nunca lê nem guarda a descrição ou o corpo do arquivo.
import { closeSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { cleanId, modelFamily } from '../../hook/sanitize.mjs';
import type { CatalogEntry, SkillView } from '../shared/protocol.ts';
import type { Db } from './db.ts';
import { transaction } from './db.ts';
import { fnv1a32 } from './seed.ts';

export const CATALOG_MAX_FILES = 500;
const HEAD_BYTES = 4096;

export type CatalogDef = { name: string; model: CatalogEntry['model'] };

/**
 * Lê o frontmatter (primeiros 4 KB, só o bloco entre as linhas `---`) e devolve nome e modelo.
 * null = arquivo ilegível ou com nome inválido.
 */
export function readCatalogFile(file: string, fallbackName: string): CatalogDef | null {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    let text = buf.toString('utf8', 0, n);
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const lines = text.split(/\r?\n/);
    let name: string | undefined;
    let model: string | undefined;
    if (lines[0]?.trim() === '---') {
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i] ?? '';
        if (line.trim() === '---') break;
        const m = /^(name|model)\s*:\s*(.*)$/.exec(line);
        if (!m) continue;
        const value = (m[2] ?? '').trim().replace(/^(["'])(.*)\1$/, '$2').trim();
        if (m[1] === 'name') name = value;
        else model = value;
      }
    }
    const valid = cleanId(name || fallbackName);
    if (!valid) return null;
    const cleaned = cleanId(model);
    return { name: valid, model: cleaned && cleaned !== 'inherit' ? modelFamily(cleaned) : null };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignora
      }
    }
  }
}

/**
 * Lista a pasta de agentes. Pasta ausente = []. Outro erro ao listar = null (não mexe no catálogo).
 */
export function readCatalogDir(dir: string): CatalogDef[] | null {
  let files: string[];
  try {
    files = readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.toLowerCase().endsWith('.md'))
      .map((d) => d.name)
      .sort()
      .slice(0, CATALOG_MAX_FILES);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' || (err as NodeJS.ErrnoException).code === 'ENOTDIR' ? [] : null;
  }
  const seen = new Map<string, CatalogDef>();
  for (const f of files) {
    const def = readCatalogFile(join(dir, f), f.slice(0, -3));
    if (def && !seen.has(def.name)) seen.set(def.name, def);
  }
  return [...seen.values()];
}

/** Catálogo atual (present=1) por belt_slot. */
export function catalogViews(db: Db): CatalogEntry[] {
  const rows = db.prepare('SELECT name, model, belt_slot FROM catalog WHERE present = 1 ORDER BY belt_slot').all() as {
    name: string;
    model: CatalogEntry['model'];
    belt_slot: number;
  }[];
  return rows.map((r) => ({ name: r.name, model: r.model, seed: fnv1a32(r.name), beltSlot: r.belt_slot }));
}

/** Sincroniza o banco com a leitura da pasta. Devolve true se algo visível mudou. */
export function syncCatalog(db: Db, defs: readonly CatalogDef[], now: number): boolean {
  const before = JSON.stringify(catalogViews(db));
  transaction(db, () => {
    const known = new Set((db.prepare('SELECT name FROM catalog').all() as { name: string }[]).map((r) => r.name));
    const maxRow = db.prepare('SELECT COALESCE(MAX(belt_slot), -1) AS m FROM catalog').get() as { m: number };
    let slot = maxRow.m + 1;
    const insert = db.prepare('INSERT INTO catalog (name, model, belt_slot, first_seen, present) VALUES (?, ?, ?, ?, 1)');
    const update = db.prepare('UPDATE catalog SET model = ?, present = 1 WHERE name = ?');
    const sorted = [...defs].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const d of sorted) {
      if (known.has(d.name)) update.run(d.model, d.name);
      else insert.run(d.name, d.model, slot++, now);
    }
    const listed = sorted.map((d) => d.name);
    if (listed.length === 0) db.exec('UPDATE catalog SET present = 0');
    else db.prepare(`UPDATE catalog SET present = 0 WHERE name NOT IN (${listed.map(() => '?').join(',')})`).run(...listed);
  });
  return JSON.stringify(catalogViews(db)) !== before;
}

// ---- skills (~/.claude/skills/<pasta>/SKILL.md) ----

export const SKILLS_MAX_DIRS = 500;

/** Só o `name` do frontmatter (primeiros 4 KB). Sem name → nome da pasta. null = ilegível ou inválido. */
export function readSkillName(file: string, folderName: string): string | null {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    let text = buf.toString('utf8', 0, n);
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const lines = text.split(/\r?\n/);
    let name: string | undefined;
    if (lines[0]?.trim() === '---') {
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i] ?? '';
        if (line.trim() === '---') break;
        const m = /^name\s*:\s*(.*)$/.exec(line);
        if (m) name = (m[1] ?? '').trim().replace(/^(["'])(.*)\1$/, '$2').trim();
      }
    }
    return cleanId(name || folderName) ?? null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignora
      }
    }
  }
}

/** Nomes das skills da pasta. Pasta ausente = []. Outro erro ao listar = null (não mexe na tabela). */
export function readSkillsDir(dir: string): string[] | null {
  let folders: string[];
  try {
    folders = readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() || d.isSymbolicLink())
      .map((d) => d.name)
      .sort()
      .slice(0, SKILLS_MAX_DIRS);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' || (err as NodeJS.ErrnoException).code === 'ENOTDIR' ? [] : null;
  }
  const seen = new Set<string>();
  for (const f of folders) {
    const name = readSkillName(join(dir, f, 'SKILL.md'), f);
    if (name) seen.add(name);
  }
  return [...seen];
}

const SKILL_SELECT = `SELECT name, slot, installed, first_seen, last_used_at, uses, errors, running FROM skills
  WHERE (installed = 1 OR uses > 0 OR errors > 0)`;

/** Skills instaladas ou já usadas, por slot. `names` limita às linhas pedidas. */
export function skillViews(db: Db, names?: readonly string[]): SkillView[] {
  if (names && names.length === 0) return [];
  const where = names ? ` AND name IN (${names.map(() => '?').join(',')})` : '';
  const rows = db.prepare(`${SKILL_SELECT}${where} ORDER BY slot`).all(...(names ?? [])) as Record<string, string | number | null>[];
  return rows.map((r) => ({
    name: r.name as string,
    slot: r.slot as number,
    installed: r.installed === 1,
    uses: r.uses as number,
    errors: r.errors as number,
    firstSeen: r.first_seen as number,
    lastUsedAt: r.last_used_at as number | null,
    running: r.running as number,
  }));
}

/**
 * Sincroniza a flag `installed` com a pasta. Skill nova entra com o próximo slot; skill removida só
 * perde a flag (se já foi usada continua na lista; se nunca foi, some da lista). Devolve true se algo visível mudou.
 */
export function syncSkills(db: Db, names: readonly string[], now: number): boolean {
  const before = JSON.stringify(skillViews(db));
  transaction(db, () => {
    const insert = db.prepare(
      `INSERT OR IGNORE INTO skills (name, slot, installed, first_seen)
       VALUES (?, (SELECT COALESCE(MAX(slot) + 1, 0) FROM skills), 1, ?)`,
    );
    const mark = db.prepare('UPDATE skills SET installed = 1 WHERE name = ?');
    for (const n of [...names].sort()) {
      insert.run(n, now);
      mark.run(n);
    }
    if (names.length === 0) db.exec('UPDATE skills SET installed = 0');
    else db.prepare(`UPDATE skills SET installed = 0 WHERE name NOT IN (${names.map(() => '?').join(',')})`).run(...names);
  });
  return JSON.stringify(skillViews(db)) !== before;
}
