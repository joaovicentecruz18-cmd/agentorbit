// Hub do WebSocket: clientes, difusão e medição de latência ponta a ponta.
import type { ApplyResult } from '../core/ingest.ts';
import { skillViews } from '../core/catalog.ts';
import type { Db } from '../core/db.ts';
import type { LatencyStats, ServerMessage } from '../shared/protocol.ts';
import { agentViews, feedEvent, sessionViews, taskViews } from './state.ts';

/** Parte mínima do WebSocket que o hub usa (evita depender de tipos externos). */
export type HubClient = {
  send(data: string): void;
  close(): void;
  bufferedAmount: number;
  readyState: number;
};

export const MAX_BUFFERED = 4 * 1024 * 1024;
export const MAX_CLIENT_MESSAGE = 1024;
export const LATENCY_WINDOW = 2000;
const OPEN = 1;

type Sample = { hookToServer: number; serverToRender: number; total: number };

export type Hub = ReturnType<typeof createHub>;

function percentile(sorted: number[], p: number): number {
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] as number;
}

function summarize(values: number[]): { p50: number; p95: number } | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return { p50: percentile(sorted, 0.5), p95: percentile(sorted, 0.95) };
}

export function createHub(db: Db) {
  const clients = new Set<HubClient>();
  /** uid → tempos dos últimos eventos ao vivo (só ao vivo; replay do spool não mede latência). */
  const pending = new Map<string, { ts: number; receivedAt: number }>();
  const samples: Sample[] = [];
  let cursor = 0;

  function addSample(s: Sample): void {
    if (samples.length < LATENCY_WINDOW) samples.push(s);
    else {
      samples[cursor] = s;
      cursor = (cursor + 1) % LATENCY_WINDOW;
    }
  }

  function broadcast(msg: ServerMessage): void {
    if (clients.size === 0) return;
    const json = JSON.stringify(msg);
    for (const c of [...clients]) {
      if (c.bufferedAmount > MAX_BUFFERED) {
        clients.delete(c);
        try {
          c.close();
        } catch {
          // já fechado
        }
        continue;
      }
      if (c.readyState !== OPEN) continue;
      try {
        c.send(json);
      } catch {
        clients.delete(c);
      }
    }
  }

  function onApplied(result: ApplyResult, replay: boolean): void {
    if (result.duplicate) return;
    const event = feedEvent(db, result.event.uid);
    if (!event) return;
    if (!replay) {
      pending.set(event.uid, { ts: event.ts, receivedAt: event.receivedAt });
      if (pending.size > LATENCY_WINDOW) pending.delete(pending.keys().next().value as string);
    }
    broadcast({
      type: 'event',
      event,
      replay,
      agents: agentViews(db, [...result.agents]),
      tasks: taskViews(db, [...result.tasks]),
      sessions: sessionViews(db, [...result.sessions]),
      skills: skillViews(db, [...result.skills]),
    });
  }

  /** Mensagem do cliente: só `ack` gera amostra; inválidas ou grandes são ignoradas. */
  function handleMessage(raw: unknown): void {
    let text: string;
    if (typeof raw === 'string') text = raw;
    else if (raw instanceof Uint8Array) text = Buffer.from(raw).toString('utf8');
    else return;
    if (text.length > MAX_CLIENT_MESSAGE || Buffer.byteLength(text) > MAX_CLIENT_MESSAGE) return;
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof msg !== 'object' || msg === null) return;
    const m = msg as Record<string, unknown>;
    if (m.type !== 'ack' || typeof m.uid !== 'string' || typeof m.renderedAt !== 'number' || !Number.isFinite(m.renderedAt)) return;
    const t = pending.get(m.uid);
    if (!t) return;
    pending.delete(m.uid);
    addSample({ hookToServer: t.receivedAt - t.ts, serverToRender: m.renderedAt - t.receivedAt, total: m.renderedAt - t.ts });
  }

  function latencyStats(): LatencyStats {
    return {
      count: samples.length,
      hookToServer: summarize(samples.map((s) => s.hookToServer)),
      serverToRender: summarize(samples.map((s) => s.serverToRender)),
      total: summarize(samples.map((s) => s.total)),
    };
  }

  function closeAll(): void {
    for (const c of clients) {
      try {
        c.close();
      } catch {
        // ignora
      }
    }
    clients.clear();
  }

  return {
    add: (c: HubClient) => void clients.add(c),
    remove: (c: HubClient) => void clients.delete(c),
    get size() {
      return clients.size;
    },
    broadcast,
    onApplied,
    handleMessage,
    latencyStats,
    closeAll,
  };
}
