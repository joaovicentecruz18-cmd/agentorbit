// Catálogo dos agentes instalados em ~/.claude/agents: só nome e modelo (família) do frontmatter.
// Nunca lê nem guarda a descrição ou o corpo do arquivo.
import { closeSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { cleanId, modelFamily } from '../../hook/sanitize.mjs';
import type { CatalogEntry } from '../shared/protocol.ts';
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
