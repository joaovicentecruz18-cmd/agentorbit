// Consultas puras sobre o banco, devolvendo os tipos do protocolo (snake_case → camelCase).
import { agentDescription, catalogViews, skillViews } from '../core/catalog.ts';
import type { Db } from '../core/db.ts';
import type { TaskStatus } from '../core/state-machine.ts';
import type { AgentView, ClientConfig, FeedEvent, SessionView, Snapshot, TaskView } from '../shared/protocol.ts';
import type { Config } from './config.ts';

type Row = Record<string, string | number | null>;

const FEED_LIMIT = 100;
const TASK_HISTORY = 50;
const SESSION_LIMIT = 50;

function placeholders(n: number): string {
  return Array.from({ length: n }, () => '?').join(',');
}

const AGENT_SELECT = `
  SELECT a.name, a.model, a.model_source, a.seed, a.orbit_slot, a.first_seen, a.last_seen,
         a.last_error_at, a.total_tasks, a.total_errors,
         (SELECT COUNT(*) FROM tasks t WHERE t.agent = a.name AND t.status = 'running') AS running,
         COALESCE((SELECT MAX(t.last_event_at) FROM tasks t WHERE t.agent = a.name), a.last_seen) AS last_event_at
  FROM agents a`;

export function agentViews(db: Db, names?: readonly string[]): AgentView[] {
  if (names && names.length === 0) return [];
  const where = names ? ` WHERE a.name IN (${placeholders(names.length)})` : '';
  const rows = db.prepare(`${AGENT_SELECT}${where} ORDER BY a.orbit_slot`).all(...(names ?? [])) as Row[];
  return rows.map((r) => ({
    name: r.name as string,
    model: r.model as AgentView['model'],
    modelSource: r.model_source as string | null,
    description: agentDescription(db, r.name as string),
    seed: r.seed as number,
    orbitSlot: r.orbit_slot as number,
    firstSeen: r.first_seen as number,
    lastSeen: r.last_seen as number,
    lastErrorAt: r.last_error_at as number | null,
    totalTasks: r.total_tasks as number,
    totalErrors: r.total_errors as number,
    running: r.running as number,
    lastEventAt: r.last_event_at as number,
  }));
}

const TASK_SELECT = `
  SELECT t.id, t.session_id, t.agent, t.project, t.description, t.model, t.status, t.started_at,
         t.ended_at, t.duration_ms, t.tool_calls, t.last_event_at,
         (SELECT e.tool FROM events e WHERE e.task_id = t.id AND e.kind = 'tool_start' ORDER BY e.ts DESC, e.id DESC LIMIT 1) AS last_tool,
         (SELECT e.target FROM events e WHERE e.task_id = t.id AND e.kind = 'tool_start' ORDER BY e.ts DESC, e.id DESC LIMIT 1) AS last_target
  FROM tasks t`;

function mapTask(r: Row): TaskView {
  return {
    id: r.id as string,
    sessionId: r.session_id as string,
    agent: r.agent as string,
    project: r.project as string | null,
    description: r.description as string | null,
    model: r.model as string | null,
    status: r.status as TaskStatus,
    startedAt: r.started_at as number,
    endedAt: r.ended_at as number | null,
    durationMs: r.duration_ms as number | null,
    toolCalls: r.tool_calls as number,
    lastEventAt: r.last_event_at as number,
    lastTool: r.last_tool as string | null,
    lastTarget: r.last_target as string | null,
  };
}

export function taskViews(db: Db, ids?: readonly string[]): TaskView[] {
  if (ids && ids.length === 0) return [];
  const where = ids ? ` WHERE t.id IN (${placeholders(ids.length)})` : '';
  return (db.prepare(`${TASK_SELECT}${where} ORDER BY t.started_at`).all(...(ids ?? [])) as Row[]).map(mapTask);
}

const SESSION_SELECT = `SELECT id, project, model, started_at, ended_at, end_reason, last_event_at FROM sessions`;

function mapSession(r: Row): SessionView {
  return {
    id: r.id as string,
    project: r.project as string | null,
    model: r.model as string | null,
    startedAt: r.started_at as number,
    endedAt: r.ended_at as number | null,
    endReason: r.end_reason as string | null,
    lastEventAt: r.last_event_at as number,
  };
}

export function sessionViews(db: Db, ids?: readonly string[]): SessionView[] {
  if (ids && ids.length === 0) return [];
  const where = ids ? ` WHERE id IN (${placeholders(ids.length)})` : '';
  return (db.prepare(`${SESSION_SELECT}${where} ORDER BY started_at`).all(...(ids ?? [])) as Row[]).map(mapSession);
}

const FEED_SELECT = `
  SELECT event_uid, ts, received_at, session_id, project, agent, task_id, kind, tool, skill, target, detail, status, duration_ms
  FROM events`;

function mapFeed(r: Row): FeedEvent {
  return {
    uid: r.event_uid as string,
    ts: r.ts as number,
    receivedAt: r.received_at as number,
    sessionId: r.session_id as string,
    project: r.project as string | null,
    agent: r.agent as string | null,
    taskId: r.task_id as string | null,
    kind: r.kind as string,
    tool: r.tool as string | null,
    skill: r.skill as string | null,
    target: r.target as string | null,
    detail: r.detail as string | null,
    status: r.status as string | null,
    durationMs: r.duration_ms as number | null,
  };
}

export function feedEvent(db: Db, uid: string): FeedEvent | null {
  const row = db.prepare(`${FEED_SELECT} WHERE event_uid = ?`).get(uid) as Row | undefined;
  return row ? mapFeed(row) : null;
}

export function clientConfig(config: Config): ClientConfig {
  return {
    idleAfterMs: config.idleAfterMs,
    errorFlashMs: config.errorFlashMs,
    strict: config.strict,
    maxMoonsPerPlanet: config.maxMoonsPerPlanet,
  };
}

export function eventsPerMin(db: Db, now: number): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM events WHERE ts >= ?').get(now - 60_000) as { n: number };
  return row.n;
}

export function buildSnapshot(db: Db, opts: { simulate: boolean; config: Config; now: number }): Snapshot {
  const running = db.prepare(`${TASK_SELECT} WHERE t.status = 'running'`).all() as Row[];
  const finished = db
    .prepare(`${TASK_SELECT} WHERE t.status <> 'running' ORDER BY COALESCE(t.ended_at, t.last_event_at) DESC, t.rowid DESC LIMIT ${TASK_HISTORY}`)
    .all() as Row[];
  const tasks = [...finished, ...running].map(mapTask).sort((a, b) => a.startedAt - b.startedAt);
  const sessions = (
    db.prepare(`${SESSION_SELECT} ORDER BY last_event_at DESC LIMIT ${SESSION_LIMIT}`).all() as Row[]
  ).map(mapSession);
  const feed = (db.prepare(`${FEED_SELECT} ORDER BY id DESC LIMIT ${FEED_LIMIT}`).all() as Row[]).map(mapFeed).reverse();
  const projects = (
    db
      .prepare(
        `SELECT project FROM (SELECT project FROM sessions UNION SELECT project FROM tasks) WHERE project IS NOT NULL ORDER BY project`,
      )
      .all() as { project: string }[]
  ).map((r) => r.project);
  return {
    serverTime: opts.now,
    simulate: opts.simulate,
    config: clientConfig(opts.config),
    agents: agentViews(db),
    catalog: opts.simulate ? [] : catalogViews(db),
    skills: skillViews(db),
    tasks,
    sessions,
    feed,
    projects,
    eventsPerMin: eventsPerMin(db, opts.now),
  };
}
