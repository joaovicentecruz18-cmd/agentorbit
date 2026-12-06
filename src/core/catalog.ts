// Catálogo dos agentes (~/.claude/agents) e das skills (~/.claude/skills) instalados.
// Lê só o frontmatter (primeiros 4 KB): nome, modelo e descrição. Nunca o corpo do arquivo.
// A descrição NÃO vai para o banco: fica só em memória (por Db) e é refeita a cada releitura.
import { closeSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { cleanId, cleanText, modelFamily } from '../../hook/sanitize.mjs';
import type { CatalogEntry, SkillView } from '../shared/protocol.ts';
import type { Db } from './db.ts';
import { transaction } from './db.ts';
import { fnv1a32 } from './seed.ts';

export const CATALOG_MAX_FILES = 500;
const HEAD_BYTES = 4096;
/** Tamanho máximo da descrição em caracteres (o "…" do corte conta). */
export const DESCRIPTION_MAX = 400;

/** `description` ausente (undefined) vale como null. */
export type CatalogDef = { name: string; model: CatalogEntry['model']; description?: string | null };
export type SkillDef = { name: string; description?: string | null };

// ---- descrições em memória (nunca no banco) ----

type Descriptions = { agents: Map<string, string>; skills: Map<string, string> };
/** Por banco: dois servidores no mesmo processo (testes) não se misturam. */
const DESCRIPTIONS = new WeakMap<Db, Descriptions>();

function descriptionsOf(db: Db): Descriptions {
  let d = DESCRIPTIONS.get(db);
  if (!d) {
    d = { agents: new Map(), skills: new Map() };
    DESCRIPTIONS.set(db, d);
  }
  return d;
}

function replaceAll(target: Map<string, string>, entries: Iterable<readonly [string, string | null | undefined]>): void {
  target.clear();
  for (const [name, text] of entries) if (text) target.set(name, text);
}

/** Troca todas as descrições de agentes (nome → texto já saneado; null/vazio = sem descrição). */
export function setAgentDescriptions(db: Db, entries: Iterable<readonly [string, string | null | undefined]>): void {
  replaceAll(descriptionsOf(db).agents, entries);
}

/** Troca todas as descrições de skills. */
export function setSkillDescriptions(db: Db, entries: Iterable<readonly [string, string | null | undefined]>): void {
  replaceAll(descriptionsOf(db).skills, entries);
}

export function agentDescription(db: Db, name: string): string | null {
  return descriptionsOf(db).agents.get(name) ?? null;
}

export function skillDescription(db: Db, name: string): string | null {
  return descriptionsOf(db).skills.get(name) ?? null;
}

/** Cópia das descrições de agentes (para o servidor achar o que mudou entre duas leituras). */
export function agentDescriptions(db: Db): Map<string, string> {
  return new Map(descriptionsOf(db).agents);
}

// ---- frontmatter ----

/** Zero-width, marcas e isolamentos bidirecionais, BOM: invisíveis que só servem para disfarçar texto. */
const INVISIBLE = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;

/**
 * Saneamento da descrição: sem controles nem invisíveis, espaços e quebras juntos, trim, query de URL
 * e segredos mascarados (mesmas regras do hook), no máximo 400 caracteres (corte com "…").
 * Vazio ou não texto = null.
 */
export function cleanDescription(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return cleanText(value.replace(INVISIBLE, ''), DESCRIPTION_MAX) ?? null;
}

export type Frontmatter = { name: string | undefined; model: string | undefined; description: string | null };

const FIELD = /^(name|model|description)[ \t]*:(.*)$/;
/** Cabeça de bloco YAML: `>`, `|`, com indicadores de manutenção/indentação (`>-`, `|+`, `>2`). */
const BLOCK_HEAD = /^[>|][+-]?[0-9]?[+-]?[ \t]*(?:#.*)?$/;

function unquoteDouble(s: string): string {
  let out = '';
  for (let i = 1; i < s.length; i++) {
    const c = s.charAt(i);
    if (c === '"') return out;
    if (c !== '\\') {
      out += c;
      continue;
    }
    const n = s.charAt(++i);
    if (n === '') break;
    if (n === 'n' || n === 'r' || n === 't') out += ' ';
    else if (n === 'u' || n === 'x') {
      const len = n === 'u' ? 4 : 2;
      const hex = s.slice(i + 1, i + 1 + len);
      if (hex.length === len && /^[0-9a-fA-F]+$/.test(hex)) {
        out += String.fromCodePoint(parseInt(hex, 16));
        i += len;
      } else out += n;
    } else out += n; // \" \\ \/ e qualquer outro: o próprio caractere
  }
  return out; // sem aspas de fechamento (cortado nos 4 KB): fica o que veio
}

function unquoteSingle(s: string): string {
  let out = '';
  for (let i = 1; i < s.length; i++) {
    const c = s.charAt(i);
    if (c !== "'") {
      out += c;
      continue;
    }
    if (s.charAt(i + 1) === "'") {
      out += "'";
      i++;
      continue;
    }
    return out;
  }
  return out;
}

/** Valor bruto do `description`: linha única, entre aspas, bloco `>`/`|` ou texto em várias linhas indentadas. */
function descriptionScalar(first: string, cont: readonly string[]): string {
  if (BLOCK_HEAD.test(first)) return cont.join(' ');
  const joined = [first, ...cont].filter((s) => s !== '').join(' ');
  if (joined.startsWith('"')) return unquoteDouble(joined);
  if (joined.startsWith("'")) return unquoteSingle(joined);
  return joined;
}

/**
 * Lê `name`, `model` e `description` do bloco entre as linhas `---` (só chaves no início da linha).
 * `name` e `model` voltam como no arquivo (sem aspas externas); `description` volta saneada.
 */
export function parseFrontmatter(text: string): Frontmatter {
  const out: Frontmatter = { name: undefined, model: undefined, description: null };
  const lines = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return out;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (/^---\s*$/.test(line)) break;
    const m = FIELD.exec(line);
    if (!m) continue;
    const rest = (m[2] ?? '').trim();
    if (m[1] === 'description') {
      // continuação: as linhas seguintes indentadas (ou em branco) pertencem ao valor
      const cont: string[] = [];
      while (i + 1 < lines.length) {
        const next = lines[i + 1] ?? '';
        if (next.trim() !== '' && !/^[ \t]/.test(next)) break;
        cont.push(next.trim());
        i++;
      }
      out.description = cleanDescription(descriptionScalar(rest, cont));
    } else {
      const value = rest.replace(/^(["'])(.*)\1$/, '$2').trim();
      if (m[1] === 'name') out.name = value;
      else out.model = value;
    }
  }
  return out;
}

/** Primeiros 4 KB do arquivo como texto. null = ilegível. */
function readHead(file: string): string | null {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    const text = buf.toString('utf8', 0, n);
    // o corte nos 4 KB pode partir um caractere de vários bytes ao meio
    return n === HEAD_BYTES ? text.replace(/�+$/, '') : text;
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

// ---- agentes ----

/**
 * Lê o frontmatter (primeiros 4 KB, só o bloco entre as linhas `---`) e devolve nome, modelo e descrição.
 * null = arquivo ilegível ou com nome inválido.
 */
export function readCatalogFile(file: string, fallbackName: string): CatalogDef | null {
  const text = readHead(file);
  if (text === null) return null;
  const fm = parseFrontmatter(text);
  const valid = cleanId(fm.name || fallbackName);
  if (!valid) return null;
  const cleaned = cleanId(fm.model);
  return { name: valid, model: cleaned && cleaned !== 'inherit' ? modelFamily(cleaned) : null, description: fm.description };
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

/** Catálogo atual (present=1) por belt_slot. A descrição vem da memória (releitura de 15 s), não do banco. */
export function catalogViews(db: Db): CatalogEntry[] {
  const rows = db.prepare('SELECT name, model, belt_slot FROM catalog WHERE present = 1 ORDER BY belt_slot').all() as {
    name: string;
    model: CatalogEntry['model'];
    belt_slot: number;
  }[];
  return rows.map((r) => ({
    name: r.name,
    model: r.model,
    description: agentDescription(db, r.name),
    seed: fnv1a32(r.name),
    beltSlot: r.belt_slot,
  }));
}

/** Sincroniza o banco com a leitura da pasta. Devolve true se algo visível mudou (inclusive a descrição). */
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
  setAgentDescriptions(db, defs.map((d) => [d.name, d.description] as const));
  return JSON.stringify(catalogViews(db)) !== before;
}

// ---- skills (~/.claude/skills/<pasta>/SKILL.md) ----

export const SKILLS_MAX_DIRS = 500;

/** Nome e descrição do frontmatter (primeiros 4 KB). Sem name → nome da pasta. null = ilegível ou inválido. */
export function readSkillFile(file: string, folderName: string): SkillDef | null {
  const text = readHead(file);
  if (text === null) return null;
  const fm = parseFrontmatter(text);
  const name = cleanId(fm.name || folderName);
  return name ? { name, description: fm.description } : null;
}

/** Só o nome da skill (frontmatter ou pasta). null = ilegível ou inválido. */
export function readSkillName(file: string, folderName: string): string | null {
  return readSkillFile(file, folderName)?.name ?? null;
}

/** Skills da pasta (nome e descrição). Pasta ausente = []. Outro erro ao listar = null (não mexe na tabela). */
export function readSkillsDir(dir: string): SkillDef[] | null {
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
  const seen = new Map<string, SkillDef>();
  for (const f of folders) {
    const def = readSkillFile(join(dir, f, 'SKILL.md'), f);
    if (def && !seen.has(def.name)) seen.set(def.name, def);
  }
  return [...seen.values()];
}

const SKILL_SELECT = `SELECT name, slot, installed, first_seen, last_used_at, uses, errors, running FROM skills
  WHERE (installed = 1 OR uses > 0 OR errors > 0)`;

/** Skills instaladas ou já usadas, por slot. `names` limita às linhas pedidas. A descrição vem da memória. */
export function skillViews(db: Db, names?: readonly string[]): SkillView[] {
  if (names && names.length === 0) return [];
  const where = names ? ` AND name IN (${names.map(() => '?').join(',')})` : '';
  const rows = db.prepare(`${SKILL_SELECT}${where} ORDER BY slot`).all(...(names ?? [])) as Record<string, string | number | null>[];
  return rows.map((r) => ({
    name: r.name as string,
    description: skillDescription(db, r.name as string),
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
 * perde a flag (se já foi usada continua na lista; se nunca foi, some da lista). Devolve true se algo
 * visível mudou (inclusive a descrição).
 */
export function syncSkills(db: Db, defs: readonly SkillDef[], now: number): boolean {
  const before = JSON.stringify(skillViews(db));
  const names = defs.map((d) => d.name);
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
  setSkillDescriptions(db, defs.map((d) => [d.name, d.description] as const));
  return JSON.stringify(skillViews(db)) !== before;
}
