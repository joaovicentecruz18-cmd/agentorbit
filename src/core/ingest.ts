// Aplica um WireEvent ao banco: grava o evento (append-only) e atualiza
// sessões, agentes (planetas), tarefas (luas) e a ligação tarefa ↔ chamada Agent.
// Eventos async chegam fora de ordem; tudo aqui tolera isso.
import type { StatementSync } from 'node:sqlite';
import type { WireEvent } from '../../hook/sanitize.mjs';
import { AGENT_TOOLS, SKILL_TOOL, modelFamily, validateWireEvent } from '../../hook/sanitize.mjs';
import { transaction, type Db } from './db.ts';
import { fnv1a32 } from './seed.ts';
import { errorDelta, isTerminal, nextTaskStatus, type TaskSignal, type TaskStatus } from './state-machine.ts';

/** Janela para casar SubagentStart com a chamada Agent por ordem (FIFO). */
export const PAIR_WINDOW_MS = 120_000;

export type ApplyResult = {
  duplicate: boolean;
  event: WireEvent;
  sessions: Set<string>;
  tasks: Set<string>;
  agents: Set<string>;
  skills: Set<string>;
};

type SpawnRow = {
  tool_use_id: string;
  session_id: string;
  subagent_type: string;
  description: string | null;
  model: string | null;
  model_source: string | null;
  ts: number;
  agent_ref: string | null;
  task_id: string | null;
  status: string | null;
  ended_at: number | null;
};

type TaskRow = {
  id: string;
  session_id: string;
  agent: string;
  status: TaskStatus;
  started_at: number;
  ended_at: number | null;
  tool_use_id: string | null;
  model_source: string | null;
};

const MODEL_RANK: Record<string, number> = { frontmatter: 1, input: 2, resolved: 3 };

const statements = new WeakMap<Db, Map<string, StatementSync>>();
function q(db: Db, sql: string): StatementSync {
  let cache = statements.get(db);
  if (!cache) statements.set(db, (cache = new Map()));
  let stmt = cache.get(sql);
  if (!stmt) cache.set(sql, (stmt = db.prepare(sql)));
  return stmt;
}

/** Valida (de novo) e aplica um evento numa transação. null = evento inválido. */
export function applyEvent(db: Db, input: unknown, now: number = Date.now()): ApplyResult | null {
  const ev = validateWireEvent(input);
  if (!ev) return null;
  return transaction(db, () => applyValidated(db, ev, now));
}

function applyValidated(db: Db, ev: WireEvent, now: number): ApplyResult {
  const r: ApplyResult = { duplicate: false, event: ev, sessions: new Set(), tasks: new Set(), agents: new Set(), skills: new Set() };
  const isAgentTool = ev.tool !== undefined && AGENT_TOOLS.includes(ev.tool);
  const status = ev.kind === 'tool_end' ? 'ok' : ev.kind === 'tool_error' ? (ev.interrupted ? 'interrupted' : 'error') : null;
  const target = isAgentTool ? (ev.subagentType ?? null) : (ev.target ?? null);

  const inserted = q(
    db,
    `INSERT OR IGNORE INTO events
       (event_uid, ts, received_at, session_id, project, agent, task_id, kind, tool, skill, target, detail, status, duration_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    ev.uid, ev.ts, now, ev.session, ev.project ?? null, ev.agentType ?? null, ev.agentId ?? null,
    ev.kind, ev.tool ?? null, ev.tool === SKILL_TOOL ? (ev.skill ?? null) : null, target, ev.description ?? null, status, ev.durationMs ?? null,
  );
  if (Number(inserted.changes) === 0) {
    r.duplicate = true;
    return r;
  }

  touchSession(db, ev, r);
  if (ev.tool === SKILL_TOOL && ev.skill) recordSkill(db, ev, ev.skill, r);

  switch (ev.kind) {
    case 'session_start':
      q(
        db,
        `UPDATE sessions SET
           model = COALESCE(?, model),
           end_reason = CASE WHEN ended_at IS NOT NULL AND ended_at < ? THEN NULL ELSE end_reason END,
           ended_at = CASE WHEN ended_at IS NOT NULL AND ended_at < ? THEN NULL ELSE ended_at END
         WHERE id = ?`,
      ).run(ev.model ?? null, ev.ts, ev.ts, ev.session);
      break;
    case 'session_end': {
      q(db, 'UPDATE sessions SET ended_at = MAX(COALESCE(ended_at, 0), ?), end_reason = ? WHERE id = ?').run(
        ev.ts, ev.reason ?? null, ev.session,
      );
      const open = q(db, `SELECT id FROM tasks WHERE session_id = ? AND status = 'running'`).all(ev.session) as { id: string }[];
      for (const t of open) applyTaskSignal(db, t.id, 'session_end', ev.ts, r);
      break;
    }
    case 'tool_start':
      if (isAgentTool) recordSpawnStart(db, ev, r);
      break;
    case 'tool_end':
    case 'tool_error':
      if (isAgentTool) recordSpawnResult(db, ev, r);
      break;
    case 'subagent_start':
      if (ev.agentId && ev.agentType) {
        ensureTask(db, ev.agentId, ev.agentType, ev, 'start', r);
        if (ev.model) applyTaskModel(db, ev.agentId, ev.model, ev.modelSource ?? null, r);
      }
      break;
    case 'subagent_stop':
      if (ev.agentId && ev.agentType) ensureTask(db, ev.agentId, ev.agentType, ev, 'stop', r);
      break;
    default:
      break;
  }

  // Ferramenta chamada dentro de um subagente = atividade da lua.
  if ((ev.kind === 'tool_start' || ev.kind === 'tool_end' || ev.kind === 'tool_error') && ev.agentId && ev.agentType) {
    ensureTask(db, ev.agentId, ev.agentType, ev, 'activity', r);
    if (ev.kind === 'tool_start') q(db, 'UPDATE tasks SET tool_calls = tool_calls + 1 WHERE id = ?').run(ev.agentId);
    // Erro de ferramenta (ex.: Bash com código ≠ 0) é normal no trabalho: não marca o planeta. Só tarefa com erro (adjustErrors).
  }
  return r;
}

/** Skill: uso conta no tool_start, erro no tool_error (interrupção não é erro). A posição (slot) nunca muda. */
function recordSkill(db: Db, ev: WireEvent, name: string, r: ApplyResult): void {
  if (ev.kind !== 'tool_start' && ev.kind !== 'tool_end' && ev.kind !== 'tool_error') return;
  q(
    db,
    `INSERT OR IGNORE INTO skills (name, slot, installed, first_seen)
     VALUES (?, (SELECT COALESCE(MAX(slot) + 1, 0) FROM skills), 0, ?)`,
  ).run(name, ev.ts);
  if (ev.kind === 'tool_start') {
    q(
      db,
      `UPDATE skills SET uses = uses + 1, running = running + 1, first_seen = MIN(first_seen, ?),
         last_used_at = MAX(COALESCE(last_used_at, 0), ?) WHERE name = ?`,
    ).run(ev.ts, ev.ts, name);
  } else {
    const err = ev.kind === 'tool_error' && !ev.interrupted ? 1 : 0;
    q(
      db,
      `UPDATE skills SET errors = errors + ?, running = MAX(0, running - 1), first_seen = MIN(first_seen, ?),
         last_used_at = MAX(COALESCE(last_used_at, 0), ?) WHERE name = ?`,
    ).run(err, ev.ts, ev.ts, name);
  }
  r.skills.add(name);
}

/** Skills com execução "aberta" há staleMs sem evento (fim perdido) deixam de contar como em andamento. */
export function reapStaleSkills(db: Db, now: number, staleMs: number): string[] {
  const rows = q(db, 'SELECT name FROM skills WHERE running > 0 AND COALESCE(last_used_at, 0) < ?').all(now - staleMs) as { name: string }[];
  if (rows.length === 0) return [];
  q(db, 'UPDATE skills SET running = 0 WHERE running > 0 AND COALESCE(last_used_at, 0) < ?').run(now - staleMs);
  return rows.map((x) => x.name);
}

function touchSession(db: Db, ev: WireEvent, r: ApplyResult): void {
  q(
    db,
    `INSERT INTO sessions (id, project, started_at, last_event_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       project = COALESCE(sessions.project, excluded.project),
       started_at = MIN(sessions.started_at, excluded.started_at),
       last_event_at = MAX(sessions.last_event_at, excluded.last_event_at)`,
  ).run(ev.session, ev.project ?? null, ev.ts, ev.ts);
  r.sessions.add(ev.session);
}

/** Planeta: criado só quando um subagente real aparece. A órbita (slot) nunca muda. */
function ensureAgent(db: Db, name: string, ts: number, r: ApplyResult): void {
  const exists = q(db, 'SELECT 1 AS x FROM agents WHERE name = ?').get(name);
  if (exists) {
    q(db, 'UPDATE agents SET last_seen = MAX(last_seen, ?) WHERE name = ?').run(ts, name);
  } else {
    q(
      db,
      `INSERT INTO agents (name, seed, orbit_slot, first_seen, last_seen)
       VALUES (?, ?, (SELECT COALESCE(MAX(orbit_slot) + 1, 0) FROM agents), ?, ?)`,
    ).run(name, fnv1a32(name), ts, ts);
  }
  r.agents.add(name);
}

function ensureTask(db: Db, id: string, agent: string, ev: WireEvent, signal: TaskSignal, r: ApplyResult): void {
  const row = q(db, 'SELECT id FROM tasks WHERE id = ?').get(id);
  ensureAgent(db, agent, ev.ts, r);
  if (!row) {
    const status = nextTaskStatus(undefined, signal);
    const ended = isTerminal(status) ? ev.ts : null;
    q(
      db,
      `INSERT INTO tasks (id, session_id, agent, project, started_at, ended_at, status, duration_ms, last_event_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, ev.session, agent, ev.project ?? null, ev.ts, ended, status, ended === null ? null : 0, ev.ts);
    q(db, 'UPDATE agents SET total_tasks = total_tasks + 1 WHERE name = ?').run(agent);
    adjustErrors(db, agent, errorDelta(undefined, status), ev.ts);
    r.tasks.add(id);
    pairByRef(db, id, r);
    tryPair(db, ev.session, agent, r);
    return;
  }
  q(
    db,
    `UPDATE tasks SET
       started_at = MIN(started_at, ?),
       last_event_at = MAX(last_event_at, ?),
       project = COALESCE(project, ?)
     WHERE id = ?`,
  ).run(ev.ts, ev.ts, ev.project ?? null, id);
  applyTaskSignal(db, id, signal, ev.ts, r);
  if (signal === 'start') tryPair(db, ev.session, agent, r); // início pode ter recuado
}

function applyTaskSignal(db: Db, id: string, signal: TaskSignal, ts: number, r: ApplyResult): void {
  const row = q(db, 'SELECT agent, status, started_at, ended_at FROM tasks WHERE id = ?').get(id) as
    | Pick<TaskRow, 'agent' | 'status' | 'started_at' | 'ended_at'>
    | undefined;
  if (!row) return;
  const prev = row.status;
  // Reabertura (start posterior ao fim, subagente retomado com o mesmo agent_id): volta a running,
  // ended_at/duration_ms zeram, total_tasks NÃO muda (a linha já existe) e total_errors acompanha
  // errorDelta (sai de erro: -1; se terminar em erro de novo: +1).
  const next = nextTaskStatus(prev, signal, { ts, endedAt: row.ended_at });
  let ended: number | null;
  if (!isTerminal(next)) ended = null;
  else if (!isTerminal(prev) || (prev === 'interrupted' && next !== 'interrupted')) ended = ts;
  else ended = row.ended_at ?? ts;
  const duration = ended === null ? null : Math.max(0, ended - row.started_at);
  q(
    db,
    'UPDATE tasks SET status = ?, ended_at = ?, duration_ms = ?, last_event_at = MAX(last_event_at, ?) WHERE id = ?',
  ).run(next, ended, duration, ts, id);
  adjustErrors(db, row.agent, errorDelta(prev, next), ts);
  r.tasks.add(id);
  r.agents.add(row.agent);
}

function adjustErrors(db: Db, agent: string, delta: number, ts: number): void {
  if (delta === 0) return;
  q(
    db,
    `UPDATE agents SET
       total_errors = MAX(0, total_errors + ?),
       last_error_at = CASE WHEN ? > 0 THEN MAX(COALESCE(last_error_at, 0), ?) ELSE last_error_at END
     WHERE name = ?`,
  ).run(delta, delta, ts, agent);
}

/** Modelo da tarefa: fonte mais confiável vence. O planeta guarda a família mais recente. */
function applyTaskModel(db: Db, taskId: string, model: string, source: string | null, r: ApplyResult): void {
  const rank = MODEL_RANK[source ?? ''] ?? 0;
  if (rank === 0) return; // modelo da sessão (chefe) não vale para subagente
  const task = q(db, 'SELECT agent, model_source FROM tasks WHERE id = ?').get(taskId) as
    | Pick<TaskRow, 'agent' | 'model_source'>
    | undefined;
  if (!task || rank < (MODEL_RANK[task.model_source ?? ''] ?? 0)) return;
  q(db, 'UPDATE tasks SET model = ?, model_source = ? WHERE id = ?').run(model, source, taskId);
  const family = modelFamily(model);
  if (family) q(db, 'UPDATE agents SET model = ?, model_source = ? WHERE name = ?').run(family, source, task.agent);
  r.tasks.add(taskId);
  r.agents.add(task.agent);
}

function recordSpawnStart(db: Db, ev: WireEvent, r: ApplyResult): void {
  if (!ev.toolUseId || !ev.subagentType) return;
  q(
    db,
    `INSERT INTO spawns (tool_use_id, session_id, subagent_type, description, model, model_source, ts)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(tool_use_id) DO UPDATE SET
       ts = MIN(spawns.ts, excluded.ts),
       description = COALESCE(spawns.description, excluded.description),
       model_source = CASE WHEN spawns.model IS NULL THEN excluded.model_source ELSE spawns.model_source END,
       model = COALESCE(spawns.model, excluded.model)`,
  ).run(ev.toolUseId, ev.session, ev.subagentType, ev.description ?? null, ev.model ?? null, ev.model ? (ev.modelSource ?? 'input') : null, ev.ts);
  const spawn = getSpawn(db, ev.toolUseId);
  if (spawn?.task_id) bindEffects(db, spawn, spawn.task_id, r);
  tryPair(db, ev.session, ev.subagentType, r);
}

/** PostToolUse / PostToolUseFailure da ferramenta Agent. */
function recordSpawnResult(db: Db, ev: WireEvent, r: ApplyResult): void {
  if (!ev.toolUseId) return;
  let spawn = getSpawn(db, ev.toolUseId);
  if (!spawn) {
    if (!ev.subagentType) return;
    // PreToolUse perdido ou ainda a caminho: estima o início pela duração.
    q(
      db,
      `INSERT INTO spawns (tool_use_id, session_id, subagent_type, description, ts) VALUES (?, ?, ?, ?, ?)`,
    ).run(ev.toolUseId, ev.session, ev.subagentType, ev.description ?? null, ev.ts - (ev.durationMs ?? 0));
    spawn = getSpawn(db, ev.toolUseId);
    if (!spawn) return;
  }
  const status = ev.kind === 'tool_error' ? (ev.interrupted ? 'interrupted' : 'error') : (ev.spawnStatus ?? 'completed');
  const ended = status === 'async_launched' ? null : ev.ts;
  q(
    db,
    `UPDATE spawns SET
       status = ?,
       ended_at = COALESCE(?, ended_at),
       agent_ref = COALESCE(?, agent_ref),
       model_source = CASE WHEN ? IS NOT NULL THEN ? ELSE model_source END,
       model = COALESCE(?, model)
     WHERE tool_use_id = ?`,
  ).run(status, ended, ev.spawnedAgentId ?? null, ev.model ?? null, ev.modelSource ?? null, ev.model ?? null, ev.toolUseId);

  if (ev.spawnedAgentId) pairByRef(db, ev.spawnedAgentId, r);
  const updated = getSpawn(db, ev.toolUseId);
  if (updated?.task_id) bindEffects(db, updated, updated.task_id, r);
  else tryPair(db, spawn.session_id, spawn.subagent_type, r);
}

function getSpawn(db: Db, toolUseId: string): SpawnRow | undefined {
  return q(db, 'SELECT * FROM spawns WHERE tool_use_id = ?').get(toolUseId) as SpawnRow | undefined;
}

function bind(db: Db, spawn: SpawnRow, taskId: string, r: ApplyResult): void {
  q(db, 'UPDATE spawns SET task_id = ? WHERE tool_use_id = ?').run(taskId, spawn.tool_use_id);
  q(db, 'UPDATE tasks SET tool_use_id = ?, description = ? WHERE id = ?').run(spawn.tool_use_id, spawn.description, taskId);
  bindEffects(db, { ...spawn, task_id: taskId }, taskId, r);
}

/** Leva para a tarefa o que a chamada Agent já sabe (modelo e resultado). */
function bindEffects(db: Db, spawn: SpawnRow, taskId: string, r: ApplyResult): void {
  if (spawn.model) applyTaskModel(db, taskId, spawn.model, spawn.model_source, r);
  const when = spawn.ended_at ?? spawn.ts;
  if (spawn.status === 'completed') applyTaskSignal(db, taskId, 'stop', when, r);
  else if (spawn.status === 'error') applyTaskSignal(db, taskId, 'fail', when, r);
  else if (spawn.status === 'interrupted') applyTaskSignal(db, taskId, 'interrupt', when, r);
  r.tasks.add(taskId);
}

function unbind(db: Db, toolUseId: string, taskId: string): void {
  q(db, 'UPDATE spawns SET task_id = NULL WHERE tool_use_id = ?').run(toolUseId);
  q(db, 'UPDATE tasks SET tool_use_id = NULL, description = NULL WHERE id = ?').run(taskId);
}

/** Ligação confirmada: a chamada Agent devolveu agentId = id da tarefa. */
function pairByRef(db: Db, taskId: string, r: ApplyResult): void {
  const spawn = q(db, 'SELECT * FROM spawns WHERE agent_ref = ?').get(taskId) as SpawnRow | undefined;
  if (!spawn || spawn.task_id === taskId) return;
  const task = q(db, 'SELECT id, session_id, agent, tool_use_id FROM tasks WHERE id = ?').get(taskId) as
    | Pick<TaskRow, 'id' | 'session_id' | 'agent' | 'tool_use_id'>
    | undefined;
  if (!task) return;
  if (spawn.task_id) unbind(db, spawn.tool_use_id, spawn.task_id);
  if (task.tool_use_id) {
    const wrong = getSpawn(db, task.tool_use_id);
    unbind(db, task.tool_use_id, taskId);
    // o fim (erro, interrupção, conclusão) que veio da chamada errada não é desta tarefa
    if (wrong && isSpawnEnd(wrong.status)) resetTaskFromEvents(db, taskId, r);
  }
  bind(db, { ...spawn, task_id: null }, taskId, r);
  tryPair(db, task.session_id, task.agent, r);
}

function isSpawnEnd(status: string | null): boolean {
  return status === 'completed' || status === 'error' || status === 'interrupted';
}

/** Volta a tarefa ao que os próprios eventos dizem: concluída se houve SubagentStop, senão em andamento. */
function resetTaskFromEvents(db: Db, taskId: string, r: ApplyResult): void {
  const row = q(db, 'SELECT agent, status, started_at, last_event_at FROM tasks WHERE id = ?').get(taskId) as
    | (Pick<TaskRow, 'agent' | 'status' | 'started_at'> & { last_event_at: number })
    | undefined;
  if (!row) return;
  const stop = q(db, `SELECT MAX(ts) AS ts FROM events WHERE task_id = ? AND kind = 'subagent_stop'`).get(taskId) as { ts: number | null };
  const next: TaskStatus = stop.ts === null ? 'running' : 'completed';
  const ended = stop.ts === null ? null : Math.max(stop.ts, row.started_at);
  q(db, 'UPDATE tasks SET status = ?, ended_at = ?, duration_ms = ? WHERE id = ?').run(
    next,
    ended,
    ended === null ? null : ended - row.started_at,
    taskId,
  );
  adjustErrors(db, row.agent, errorDelta(row.status, next), row.last_event_at);
  if (errorDelta(row.status, next) < 0) {
    q(
      db,
      `UPDATE agents SET last_error_at = (SELECT MAX(COALESCE(t.ended_at, t.last_event_at)) FROM tasks t
         WHERE t.agent = agents.name AND t.status IN ('error', 'interrupted')) WHERE name = ?`,
    ).run(row.agent);
  }
  r.tasks.add(taskId);
  r.agents.add(row.agent);
}

/**
 * Casa tarefas sem chamada Agent com chamadas sem tarefa, na ordem de ts,
 * dentro da janela. Pares provisórios (sem agentId e sem resultado) são
 * refeitos a cada chamada, porque eventos podem chegar fora de ordem.
 */
function tryPair(db: Db, session: string, agent: string, r: ApplyResult): void {
  const provisional = q(
    db,
    `SELECT tool_use_id, task_id FROM spawns
     WHERE session_id = ? AND subagent_type = ? AND task_id IS NOT NULL
       AND agent_ref IS NULL AND (status IS NULL OR status = 'async_launched')`,
  ).all(session, agent) as { tool_use_id: string; task_id: string }[];
  for (const p of provisional) unbind(db, p.tool_use_id, p.task_id);

  const tasks = q(
    db,
    `SELECT id, started_at FROM tasks
     WHERE session_id = ? AND agent = ? AND tool_use_id IS NULL
     ORDER BY started_at, rowid`,
  ).all(session, agent) as { id: string; started_at: number }[];
  for (const t of tasks) {
    const spawn = q(
      db,
      `SELECT * FROM spawns
       WHERE session_id = ? AND subagent_type = ? AND task_id IS NULL
         AND (agent_ref IS NULL OR agent_ref = ?)
         AND ts BETWEEN ? AND ?
         AND (ended_at IS NULL OR ended_at >= ?)  -- chamada que já terminou antes da tarefa começar não a gerou
       ORDER BY ts, rowid LIMIT 1`,
    ).get(session, agent, t.id, t.started_at - PAIR_WINDOW_MS, t.started_at + PAIR_WINDOW_MS, t.started_at) as SpawnRow | undefined;
    if (spawn) bind(db, spawn, t.id, r);
  }
}

/** Tarefas abertas sem nenhum evento há staleMs viram "interrompidas" (processo morreu). */
export function reapStaleTasks(db: Db, now: number, staleMs: number): string[] {
  return transaction(db, () => {
    const rows = q(db, `SELECT id FROM tasks WHERE status = 'running' AND last_event_at < ?`).all(now - staleMs) as { id: string }[];
    const r: ApplyResult = {
      duplicate: false,
      event: { v: 1, uid: 'reaper', ts: now, kind: 'stop', session: 'reaper' },
      sessions: new Set(),
      tasks: new Set(),
      agents: new Set(),
      skills: new Set(),
    };
    for (const row of rows) applyTaskSignal(db, row.id, 'stale', now, r);
    return rows.map((row) => row.id);
  });
}
