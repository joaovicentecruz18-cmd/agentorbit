// Sanitização e allowlist de eventos do AgentOrbit.
// Compartilhado entre o hook (origem) e o servidor (defesa em profundidade).
// Regra de ouro: nada do payload passa sem estar listado aqui. Texto livre do
// usuário (prompts, código, saídas, comandos) nunca é lido.
// Só módulos nativos: este arquivo roda dentro do hook.

import path from 'node:path';

export const WIRE_VERSION = 1;
export const MAX_DESC = 80;
export const MAX_ID = 128;
export const MAX_TARGET = 160;
export const MAX_PROJECT = 64;

/** @typedef {'session_start'|'session_end'|'prompt'|'tool_start'|'tool_end'|'tool_error'|'subagent_start'|'subagent_stop'|'stop'|'notification'} EventKind */
/** @typedef {'input'|'resolved'|'frontmatter'|'session'} ModelSource */

/**
 * Evento já filtrado, como trafega do hook para o servidor (e para o spool).
 * @typedef {object} WireEvent
 * @property {1} v
 * @property {string} uid            UUID gerado no hook (dedupe)
 * @property {number} ts             Date.now() no início do hook
 * @property {EventKind} kind
 * @property {string} session        session_id
 * @property {string} [project]      nome da pasta do cwd (nunca o caminho inteiro)
 * @property {string} [agentId]      agent_id (hook disparado dentro de subagente, ou SubagentStart/Stop)
 * @property {string} [agentType]    agent_type
 * @property {string} [tool]         tool_name
 * @property {string} [toolUseId]    tool_use_id
 * @property {string} [target]       caminho relativo ao projeto, ou só o host de uma URL
 * @property {string} [description]  descrição curta de campo estruturado (Agent/Bash), sanitizada
 * @property {string} [subagentType] tool_input.subagent_type da ferramenta Agent
 * @property {string} [skill]        tool_input.skill da ferramenta Skill (só o nome; args nunca são lidos)
 * @property {string} [model]        id do modelo (Agent input, resolvedModel, frontmatter ou SessionStart)
 * @property {ModelSource} [modelSource]
 * @property {string} [spawnedAgentId] tool_response.agentId da ferramenta Agent
 * @property {'completed'|'async_launched'} [spawnStatus]
 * @property {number} [durationMs]
 * @property {boolean} [interrupted] is_interrupt de PostToolUseFailure
 * @property {string} [source]       SessionStart.source
 * @property {string} [reason]       SessionEnd.reason
 * @property {string} [notificationType]
 * @property {boolean} [strict]      gerado em modo estrito
 */

/** @type {Record<string, EventKind>} */
export const HOOK_EVENT_KIND = {
  SessionStart: 'session_start',
  SessionEnd: 'session_end',
  UserPromptSubmit: 'prompt',
  PreToolUse: 'tool_start',
  PostToolUse: 'tool_end',
  PostToolUseFailure: 'tool_error',
  SubagentStart: 'subagent_start',
  SubagentStop: 'subagent_stop',
  Stop: 'stop',
  Notification: 'notification',
};

/** Eventos de hook que o AgentOrbit instala. */
export const HOOK_EVENTS = Object.keys(HOOK_EVENT_KIND);

/** @type {readonly EventKind[]} */
export const EVENT_KINDS = Object.freeze(Object.values(HOOK_EVENT_KIND));

const SESSION_SOURCES = ['startup', 'resume', 'clear', 'compact', 'fork'];
const END_REASONS = ['clear', 'resume', 'logout', 'prompt_input_exit', 'bypass_permissions_disabled', 'other'];
const SPAWN_STATUSES = /** @type {const} */ (['completed', 'async_launched']);
const MODEL_SOURCES = /** @type {const} */ (['input', 'resolved', 'frontmatter', 'session']);

/** Ferramentas de subagente (Agent; Task é o nome antigo). */
export const AGENT_TOOLS = ['Agent', 'Task'];
/** Ferramenta que executa uma skill. */
export const SKILL_TOOL = 'Skill';
/** Ferramentas cujo alvo é um arquivo: guardamos só o caminho relativo. */
const FILE_TOOLS = { Read: 'file_path', Edit: 'file_path', MultiEdit: 'file_path', Write: 'file_path', NotebookEdit: 'notebook_path', NotebookRead: 'notebook_path' };
/** Ferramentas com URL: guardamos só o host. */
const URL_TOOLS = { WebFetch: 'url' };

/** @type {Array<[RegExp, string]>} */
const SECRET_PATTERNS = [
  [/\bsk-[A-Za-z0-9_-]{6,}/g, 'sk-***'],
  [/\bgithub_pat_[A-Za-z0-9_]{10,}/g, 'github_pat_***'],
  [/\bgh[pousr]_[A-Za-z0-9]{8,}/g, 'gh_***'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***'],
  [/\bAKIA[0-9A-Z]{12,}/g, 'AKIA***'],
  [/\bxox[abposr]-[A-Za-z0-9-]{8,}/g, 'xox-***'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, 'jwt-***'],
  [/\b((?:password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*)\S+/gi, '$1***'],
  [/\b[A-Fa-f0-9]{32,}\b/g, '***'],
];
/** Trechos longos com cara de token (maiúscula + minúscula + dígito). Nomes de arquivo comuns passam. */
const LONG_TOKEN = /[A-Za-z0-9+=_-]{32,}/g;
/** @param {string} chunk */
const maskLongToken = (chunk) => (/[A-Z]/.test(chunk) && /[a-z]/.test(chunk) && /[0-9]/.test(chunk) ? '***' : chunk);
const URL_WITH_QUERY = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s?#]*)[?#]\S*/gi;
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
const ID_PATTERN = /^[\p{L}\p{N}_.:@/+-]+(?: [\p{L}\p{N}_.:@/+-]+)*$/u;

/**
 * Texto curto de campo estruturado: remove quebras de linha e controles, tira
 * query de URLs, mascara segredos e trunca (em code points).
 * @param {unknown} value
 * @param {number} [max]
 * @returns {string | undefined}
 */
export function cleanText(value, max = MAX_DESC) {
  if (typeof value !== 'string') return undefined;
  let s = value.replace(CONTROL_CHARS, ' ');
  s = s.replace(URL_WITH_QUERY, '$1');
  for (const [re, rep] of SECRET_PATTERNS) s = s.replace(re, rep);
  s = s.replace(LONG_TOKEN, maskLongToken);
  s = s.replace(/\s+/g, ' ').trim();
  if (!s) return undefined;
  const chars = Array.from(s);
  if (chars.length > max) s = chars.slice(0, Math.max(1, max - 1)).join('') + '…';
  return s;
}

/**
 * Identificador (nomes de ferramenta/agente, ids). Rejeita em vez de "consertar".
 * @param {unknown} value
 * @param {number} [max]
 * @returns {string | undefined}
 */
export function cleanId(value, max = MAX_ID) {
  if (typeof value !== 'string') return undefined;
  const s = value.trim();
  if (!s || s.length > max || !ID_PATTERN.test(s)) return undefined;
  if (cleanText(s, max) !== s) return undefined; // parece segredo
  return s;
}

const REF_PATTERN = /^[A-Za-z0-9_.:-]+$/;

/**
 * Id opaco (session_id, agent_id, tool_use_id, uid). Não passa pelo filtro de
 * segredos: ids longos em hex seriam mascarados e a correlação quebraria.
 * @param {unknown} value
 * @param {number} [max]
 * @returns {string | undefined}
 */
export function cleanRef(value, max = MAX_ID) {
  if (typeof value !== 'string') return undefined;
  const s = value.trim();
  return s && s.length <= max && REF_PATTERN.test(s) ? s : undefined;
}

/**
 * @template {string} T
 * @param {unknown} value
 * @param {readonly T[]} allowed
 * @returns {T | undefined}
 */
export function oneOf(value, allowed) {
  return typeof value === 'string' && /** @type {readonly string[]} */ (allowed).includes(value) ? /** @type {T} */ (value) : undefined;
}

/**
 * @param {unknown} value
 * @returns {number | undefined}
 */
export function cleanDuration(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.min(Math.round(value), 7 * 24 * 3600 * 1000);
}

/**
 * Caminho no formato do Git Bash (/c/Users/...) → C:\Users\...
 * @param {string} p
 */
function toNativePath(p) {
  const m = /^\/([a-zA-Z])(\/.*)?$/.exec(p);
  return m ? `${m[1]?.toUpperCase()}:${(m[2] ?? '/').replace(/\//g, '\\')}` : p;
}

/**
 * Nome do projeto = última pasta do cwd. Nunca o caminho inteiro.
 * @param {unknown} cwd
 * @returns {string | undefined}
 */
export function projectName(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) return undefined;
  const native = toNativePath(cwd.trim()).replace(/[\\/]+$/, '');
  const base = native.split(/[\\/]/).pop();
  return cleanText(base, MAX_PROJECT);
}

/**
 * Caminho relativo ao projeto. Fora do projeto: só "…/<nome do arquivo>".
 * @param {unknown} filePath
 * @param {unknown} cwd
 * @returns {string | undefined}
 */
export function relativeTarget(filePath, cwd) {
  if (typeof filePath !== 'string' || !filePath.trim()) return undefined;
  const file = toNativePath(filePath.trim());
  const base = typeof cwd === 'string' && cwd.trim() ? toNativePath(cwd.trim()) : '';
  const isWin = /^[A-Za-z]:[\\/]|^\\\\/.test(file) || /^[A-Za-z]:[\\/]|^\\\\/.test(base);
  const p = isWin ? path.win32 : path.posix;
  const name = p.basename(file);
  if (!base || !p.isAbsolute(base)) return cleanText(`…/${name}`, MAX_TARGET);
  const abs = p.isAbsolute(file) ? file : p.resolve(base, file);
  const rel = p.relative(base, abs);
  if (!rel) return '.';
  if (rel.startsWith('..') || p.isAbsolute(rel)) return cleanText(`…/${name}`, MAX_TARGET);
  return cleanText(rel.split(/[\\/]+/).join('/'), MAX_TARGET);
}

/**
 * Só o host de uma URL (sem caminho, query ou credenciais).
 * @param {unknown} value
 * @returns {string | undefined}
 */
export function urlHost(value) {
  if (typeof value !== 'string') return undefined;
  try {
    return cleanId(new URL(value).hostname, 253);
  } catch {
    return undefined;
  }
}

/**
 * Família do modelo para o tamanho do planeta. null = desconhecido.
 * @param {unknown} model
 * @returns {'haiku'|'sonnet'|'opus'|'fable'|null}
 */
export function modelFamily(model) {
  if (typeof model !== 'string') return null;
  const m = model.toLowerCase();
  if (m.includes('haiku')) return 'haiku';
  if (m.includes('sonnet')) return 'sonnet';
  if (m.includes('opus')) return 'opus';
  if (m.includes('fable')) return 'fable';
  return null;
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Extrai do payload do hook só os campos da allowlist.
 * Nunca copia o objeto inteiro; campos desconhecidos são ignorados.
 * @param {unknown} payload  JSON recebido no stdin
 * @param {{ uid: string, ts: number, strict?: boolean }} meta
 * @returns {WireEvent | null}  null = evento que não nos interessa (ou inválido)
 */
export function extractEvent(payload, meta) {
  if (!isObject(payload)) return null;
  const hookName = typeof payload.hook_event_name === 'string' ? payload.hook_event_name : '';
  const kind = Object.hasOwn(HOOK_EVENT_KIND, hookName) ? HOOK_EVENT_KIND[hookName] : undefined;
  const session = cleanRef(payload.session_id);
  if (!kind || !session) return null;
  const strict = meta.strict === true;

  /** @type {Partial<WireEvent> & Record<string, unknown>} */
  const ev = { v: WIRE_VERSION, uid: meta.uid, ts: meta.ts, kind, session };
  ev.project = projectName(payload.cwd);
  ev.agentId = cleanRef(payload.agent_id);
  ev.agentType = cleanId(payload.agent_type);
  if (strict) ev.strict = true;

  switch (kind) {
    case 'session_start': {
      ev.source = oneOf(payload.source, SESSION_SOURCES);
      const model = cleanId(payload.model);
      if (model) {
        ev.model = model;
        ev.modelSource = 'session';
      }
      break;
    }
    case 'session_end':
      ev.reason = oneOf(payload.reason, END_REASONS) ?? (typeof payload.reason === 'string' ? 'other' : undefined);
      break;
    case 'notification':
      ev.notificationType = cleanId(payload.notification_type, 64);
      break;
    case 'tool_start':
    case 'tool_end':
    case 'tool_error': {
      const tool = cleanId(payload.tool_name);
      ev.tool = tool;
      ev.toolUseId = cleanRef(payload.tool_use_id);
      if (kind !== 'tool_start') ev.durationMs = cleanDuration(payload.duration_ms);
      if (kind === 'tool_error') ev.interrupted = payload.is_interrupt === true;
      const input = isObject(payload.tool_input) ? payload.tool_input : {};
      if (tool && AGENT_TOOLS.includes(tool)) {
        ev.subagentType = cleanId(input.subagent_type);
        const model = cleanId(input.model);
        if (model) {
          ev.model = model;
          ev.modelSource = 'input';
        }
        if (!strict) ev.description = cleanText(input.description);
        if (kind === 'tool_end' && isObject(payload.tool_response)) {
          const res = payload.tool_response;
          ev.spawnedAgentId = cleanRef(res.agentId);
          ev.spawnStatus = oneOf(res.status, SPAWN_STATUSES);
          const resolved = cleanId(res.resolvedModel);
          if (resolved) {
            ev.model = resolved;
            ev.modelSource = 'resolved';
          }
          if (ev.durationMs === undefined) ev.durationMs = cleanDuration(res.totalDurationMs);
        }
      } else if (tool === SKILL_TOOL) {
        // só o nome da skill (identificador, vale também no modo estrito); input.args é texto livre e nunca é lido
        ev.skill = cleanId(input.skill);
      } else if (!strict && tool) {
        if (Object.hasOwn(FILE_TOOLS, tool)) {
          ev.target = relativeTarget(input[FILE_TOOLS[/** @type {keyof typeof FILE_TOOLS} */ (tool)]], payload.cwd);
        } else if (Object.hasOwn(URL_TOOLS, tool)) {
          ev.target = urlHost(input[URL_TOOLS[/** @type {keyof typeof URL_TOOLS} */ (tool)]]);
        } else if (tool === 'Bash' || tool === 'PowerShell') {
          ev.description = cleanText(input.description);
        }
      }
      break;
    }
    default:
      break;
  }
  return compact(/** @type {WireEvent} */ (ev));
}

/**
 * Revalida um WireEvent vindo de fora (rede ou spool). Reaplica todas as
 * regras; qualquer campo desconhecido é descartado.
 * @param {unknown} obj
 * @returns {WireEvent | null}
 */
export function validateWireEvent(obj) {
  if (!isObject(obj) || obj.v !== WIRE_VERSION) return null;
  const kind = oneOf(obj.kind, EVENT_KINDS);
  const uid = cleanRef(obj.uid, 64);
  const session = cleanRef(obj.session);
  const ts = typeof obj.ts === 'number' && Number.isFinite(obj.ts) && obj.ts > 0 ? Math.round(obj.ts) : undefined;
  if (!kind || !uid || !session || ts === undefined) return null;
  const strict = obj.strict === true;
  /** @type {WireEvent} */
  const ev = {
    v: WIRE_VERSION,
    uid,
    ts,
    kind,
    session,
    project: cleanText(obj.project, MAX_PROJECT),
    agentId: cleanRef(obj.agentId),
    agentType: cleanId(obj.agentType),
    tool: cleanId(obj.tool),
    toolUseId: cleanRef(obj.toolUseId),
    target: strict ? undefined : cleanText(obj.target, MAX_TARGET),
    description: strict ? undefined : cleanText(obj.description, MAX_DESC),
    subagentType: cleanId(obj.subagentType),
    skill: obj.tool === SKILL_TOOL ? cleanId(obj.skill) : undefined,
    model: cleanId(obj.model),
    modelSource: oneOf(obj.modelSource, MODEL_SOURCES),
    spawnedAgentId: cleanRef(obj.spawnedAgentId),
    spawnStatus: oneOf(obj.spawnStatus, SPAWN_STATUSES),
    durationMs: cleanDuration(obj.durationMs),
    interrupted: obj.interrupted === true ? true : undefined,
    source: oneOf(obj.source, SESSION_SOURCES),
    reason: oneOf(obj.reason, END_REASONS),
    notificationType: cleanId(obj.notificationType, 64),
    strict: strict ? true : undefined,
  };
  return compact(ev);
}

/**
 * Remove chaves undefined (JSON menor, comparação estável).
 * @template {object} T
 * @param {T} obj
 * @returns {T}
 */
function compact(obj) {
  for (const key of Object.keys(obj)) {
    if (/** @type {Record<string, unknown>} */ (obj)[key] === undefined) delete (/** @type {Record<string, unknown>} */ (obj))[key];
  }
  return obj;
}
