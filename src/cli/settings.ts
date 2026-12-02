// Lógica pura para instalar/desinstalar os hooks do AgentOrbit em um settings.json
// do Claude Code. Sem I/O: tudo aqui recebe e devolve valores.

import { HOOK_EVENTS } from '../../hook/sanitize.mjs';

export type JsonObject = Record<string, unknown>;

export interface HookHandler {
  type: 'command';
  command: string;
  args: string[];
  async: true;
  timeout: number;
}

export interface TextFormat {
  bom: boolean;
  eol: '\n' | '\r\n';
  indent: string;
  finalNewline: boolean;
}

export const HOOK_FILE_NAME = 'agentorbit-hook.mjs';
export const DEFAULT_FORMAT: TextFormat = { bom: false, eol: '\n', indent: '  ', finalNewline: true };

export function isObject(v: unknown): v is JsonObject {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  }
  if (isObject(a)) {
    if (!isObject(b)) return false;
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

function norm(s: string): string {
  return s.replaceAll('\\', '/').toLowerCase();
}

/** Handler do AgentOrbit (forma exec, sem shell). */
export function buildHandler(nodePath: string, hookPath: string): HookHandler {
  return { type: 'command', command: nodePath, args: [hookPath], async: true, timeout: 10 };
}

/** Reconhece handler nosso, na forma exec (args) ou na forma shell antiga (command). */
export function isOurHandler(h: unknown): boolean {
  if (!isObject(h) || h.type !== 'command') return false;
  const needle = HOOK_FILE_NAME;
  if (Array.isArray(h.args) && h.args.some((a) => typeof a === 'string' && norm(a).endsWith(needle))) return true;
  return typeof h.command === 'string' && norm(h.command).includes(needle);
}

function hooksOf(group: unknown): unknown[] | undefined {
  return isObject(group) && Array.isArray(group.hooks) ? group.hooks : undefined;
}

function getHooksObject(settings: JsonObject): JsonObject | undefined {
  const h = settings.hooks;
  if (h === undefined) return undefined;
  if (!isObject(h)) throw new Error('settings.json: "hooks" não é um objeto');
  return h;
}

/** Devolve um novo objeto com o handler instalado em todos os eventos. Não altera a entrada. */
export function merge(settings: JsonObject, handler: HookHandler): JsonObject {
  const out = structuredClone(settings);
  let hooks = getHooksObject(out);
  if (!hooks) {
    hooks = {};
    out.hooks = hooks;
  }
  for (const event of HOOK_EVENTS) {
    const current = hooks[event];
    if (current !== undefined && !Array.isArray(current)) {
      throw new Error(`settings.json: hooks.${event} não é uma lista`);
    }
    const groups: unknown[] = current ?? [];
    let replaced = false;
    for (let gi = 0; gi < groups.length; gi++) {
      const list = hooksOf(groups[gi]);
      if (!list) continue;
      let dropped = false;
      for (let hi = 0; hi < list.length; hi++) {
        if (!isOurHandler(list[hi])) continue;
        if (!replaced) {
          list[hi] = structuredClone(handler);
          replaced = true;
        } else {
          list.splice(hi, 1); // duplicata nossa: descarta
          hi--;
          dropped = true;
        }
      }
      if (dropped && list.length === 0) {
        groups.splice(gi, 1);
        gi--;
      }
    }
    if (!replaced) groups.push({ hooks: [structuredClone(handler)] });
    hooks[event] = groups;
  }
  return out;
}

/** Remove só os handlers nossos; limpa grupos/eventos/hooks que ficaram vazios por causa disso. */
export function unmerge(settings: JsonObject): JsonObject {
  const out = structuredClone(settings);
  const hooks = getHooksObject(out);
  if (!hooks) return out;
  let removedAny = false;
  for (const event of Object.keys(hooks)) {
    const groups = hooks[event];
    if (!Array.isArray(groups)) continue;
    let touchedEvent = false;
    for (let gi = 0; gi < groups.length; gi++) {
      const list = hooksOf(groups[gi]);
      if (!list) continue;
      let touchedGroup = false;
      for (let hi = 0; hi < list.length; hi++) {
        if (isOurHandler(list[hi])) {
          list.splice(hi, 1);
          hi--;
          touchedGroup = true;
        }
      }
      if (touchedGroup) {
        touchedEvent = true;
        if (list.length === 0) {
          groups.splice(gi, 1);
          gi--;
        }
      }
    }
    if (touchedEvent) {
      removedAny = true;
      if (groups.length === 0) delete hooks[event];
    }
  }
  if (removedAny && Object.keys(hooks).length === 0) delete out.hooks;
  return out;
}

/**
 * Forma comparável para achar o backup no uninstall: tira listas de eventos vazias e um "hooks" vazio.
 * O unmerge apaga esses contêineres quando ficam vazios, mas o usuário pode tê-los tido antes do install
 * (ex.: "PostToolUse": [] ou "hooks": {}); sem isso o backup certo não seria reconhecido.
 */
export function withoutEmptyHooks(settings: JsonObject): JsonObject {
  if (!isObject(settings.hooks)) return settings;
  const out = structuredClone(settings);
  const hooks = out.hooks as JsonObject;
  for (const event of Object.keys(hooks)) {
    const groups = hooks[event];
    if (Array.isArray(groups) && groups.length === 0) delete hooks[event];
  }
  if (Object.keys(hooks).length === 0) delete out.hooks;
  return out;
}

// ---------------------------------------------------------------- formato

export interface ParsedSettings {
  value: JsonObject;
  format: TextFormat;
}

/** Interpreta o texto. Vazio/só espaços → {}. JSON inválido ou topo não-objeto → lança. */
export function parseSettings(text: string): ParsedSettings {
  let bom = false;
  let body = text;
  if (body.charCodeAt(0) === 0xfeff) {
    bom = true;
    body = body.slice(1);
  }
  if (body.trim() === '') {
    return { value: {}, format: { ...DEFAULT_FORMAT, bom } };
  }
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (e) {
    throw new Error(`settings.json não é um JSON válido: ${(e as Error).message}`);
  }
  if (!isObject(value)) throw new Error('settings.json: o topo não é um objeto JSON');
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const m = /^([ \t]+)\S/m.exec(body.replaceAll('\r\n', '\n'));
  let indent = DEFAULT_FORMAT.indent;
  if (m && m[1]) indent = m[1].startsWith('\t') ? '\t' : ' '.repeat(m[1].length);
  const finalNewline = body.endsWith('\n');
  return { value, format: { bom, eol, indent, finalNewline } };
}

export function serializeSettings(value: JsonObject, format: TextFormat = DEFAULT_FORMAT): string {
  let s = JSON.stringify(value, null, format.indent);
  if (format.eol === '\r\n') s = s.replaceAll('\n', '\r\n');
  if (format.finalNewline) s += format.eol;
  return (format.bom ? '﻿' : '') + s;
}

// ---------------------------------------------------------------- diff

/** Diff de linhas (LCS), estilo unificado simples: prefixos '+ ', '- ', '  ', 3 linhas de contexto. */
export function diff(before: string, after: string, context = 3): string {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  const n = a.length;
  const m = b.length;
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] =
        a[i] === b[j] ? (dp[(i + 1) * w + j + 1] as number) + 1 : Math.max(dp[(i + 1) * w + j] as number, dp[i * w + j + 1] as number);
    }
  }
  const ops: Array<{ t: ' ' | '+' | '-'; s: string }> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ t: ' ', s: a[i] as string });
      i++;
      j++;
    } else if ((dp[(i + 1) * w + j] as number) >= (dp[i * w + j + 1] as number)) {
      ops.push({ t: '-', s: a[i++] as string });
    } else {
      ops.push({ t: '+', s: b[j++] as string });
    }
  }
  while (i < n) ops.push({ t: '-', s: a[i++] as string });
  while (j < m) ops.push({ t: '+', s: b[j++] as string });

  const keep = new Array<boolean>(ops.length).fill(false);
  ops.forEach((op, idx) => {
    if (op.t === ' ') return;
    for (let k = Math.max(0, idx - context); k <= Math.min(ops.length - 1, idx + context); k++) keep[k] = true;
  });
  const out: string[] = [];
  let gap = false;
  for (let k = 0; k < ops.length; k++) {
    if (!keep[k]) {
      gap = out.length > 0;
      continue;
    }
    if (gap) {
      out.push('  ...');
      gap = false;
    }
    const op = ops[k] as { t: string; s: string };
    out.push(`${op.t} ${op.s}`);
  }
  return out.join('\n');
}

/** Diff entre dois objetos de settings, pelo JSON formatado. */
export function diffSettings(before: JsonObject, after: JsonObject): string {
  return diff(JSON.stringify(before, null, 2), JSON.stringify(after, null, 2));
}
