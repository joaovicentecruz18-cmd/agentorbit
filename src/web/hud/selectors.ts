// Dados prontos para o HUD a partir do Store (respeitando o filtro de projeto).
// Puro (sem DOM): testado em tests/hud.test.ts.
import type { AgentStatus } from '../../core/state-machine.ts';
import type { AgentView, FeedEvent, SessionView, SkillView, TaskView } from '../../shared/protocol.ts';
import type { Store } from '../state/store.ts';
import { formatAgo } from './format.ts';
import { summaryText } from './friendly.ts';

export const HISTORY_LIMIT = 50;
export const FEED_VIEW_LIMIT = 60;

export type AgentRow = {
  name: string;
  model: AgentView['model'];
  status: AgentStatus;
  /** Tarefas em execução (do projeto filtrado, se houver filtro). */
  running: number;
  totalTasks: number;
  totalErrors: number;
  /** Tecla de atalho (1–9) ou null. */
  key: number | null;
  lastEventAt: number;
};

/** Agentes na ordem das órbitas, com o estado visual e o atalho 1–9. */
export function agentRows(store: Store, localNow: number): AgentRow[] {
  return store.agentsBySlot().map((a, i) => ({
    name: a.name,
    model: a.model,
    status: store.agentStatus(a.name, localNow),
    running: store.projectFilter === null ? a.running : store.runningTasks(a.name).length,
    totalTasks: a.totalTasks,
    totalErrors: a.totalErrors,
    key: i < 9 ? i + 1 : null,
    lastEventAt: a.lastEventAt,
  }));
}

/** Trabalhando agora (ativo, várias tarefas ou erro recente)? */
export const isWorking = (status: AgentStatus): boolean => status !== 'idle';

/**
 * Ordem da lista: quem está trabalhando primeiro, depois os ociosos. Dentro de cada grupo
 * vale a ordem das órbitas, para a lista não pular de lugar a cada evento.
 */
export function orderAgentRows<T extends { status: AgentStatus }>(rows: readonly T[]): T[] {
  return [...rows.filter((r) => isWorking(r.status)), ...rows.filter((r) => !isWorking(r.status))];
}

export type BeltRow = { name: string; model: AgentView['model'] };

/** Instalados que nunca rodaram (cinturão), em ordem alfabética. */
export function beltRows(store: Store): BeltRow[] {
  return store
    .beltAgents()
    .map((c) => ({ name: c.name, model: c.model }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

/** Texto do tooltip de um agente do cinturão; null se ele não está mais lá (virou planeta). */
export function beltTooltip(store: Store, name: string): { title: string; model: AgentView['model']; status: string; note: string } | null {
  const c = store.catalog.get(name);
  if (!c || store.agents.has(name)) return null;
  return {
    title: c.name,
    model: c.model,
    status: 'Nunca usado',
    note: 'Instalado em ~/.claude/agents. Vira planeta na primeira vez que rodar.',
  };
}

export type SkillRow = { name: string; installed: boolean; uses: number; errors: number; running: number; sub: string };

/** Texto "3 usos · último há 2 min" ou "instalada · nunca usada". */
function skillSub(k: SkillView, now: number): string {
  if (k.uses === 0 && k.lastUsedAt === null) return k.installed ? 'instalada · nunca usada' : 'nunca usada';
  const usos = `${k.uses} ${k.uses === 1 ? 'uso' : 'usos'}`;
  return k.lastUsedAt === null ? usos : `${usos} · último ${formatAgo(k.lastUsedAt, now)}`;
}

/** Skills da lista: usadas por último uso (mais recente primeiro), depois as nunca usadas em ordem alfabética. */
export function skillRows(store: Store, localNow: number): SkillRow[] {
  const now = localNow + store.clockOffset;
  const all = [...store.skills.values()];
  const used = all.filter((k) => k.lastUsedAt !== null).sort((a, b) => (b.lastUsedAt as number) - (a.lastUsedAt as number) || a.name.localeCompare(b.name, 'pt-BR'));
  const unused = all.filter((k) => k.lastUsedAt === null).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  return [...used, ...unused].map((k) => ({ name: k.name, installed: k.installed, uses: k.uses, errors: k.errors, running: k.running, sub: skillSub(k, now) }));
}

export type SkillTooltip = { title: string; origin: string; uses: string; errors: string; lastUse: string; running: boolean };

/** Texto do tooltip de uma skill; null se ela sumiu da lista. */
export function skillTooltip(store: Store, name: string, localNow: number): SkillTooltip | null {
  const k = store.skills.get(name);
  if (!k) return null;
  const now = localNow + store.clockOffset;
  return {
    title: k.name,
    origin: k.installed ? 'Instalada em ~/.claude/skills' : 'Não instalada (skill de plugin ou de projeto)',
    uses: String(k.uses),
    errors: String(k.errors),
    lastUse: k.lastUsedAt === null ? 'nunca usada' : formatAgo(k.lastUsedAt, now),
    running: k.running > 0,
  };
}

export type SessionState = 'ativa' | 'ociosa' | 'encerrada';

export type SessionRow = SessionView & { state: SessionState; runningTasks: number };

/** Sessões do filtro: ativas primeiro, depois as mais recentes. */
export function sessionRows(store: Store, localNow: number): SessionRow[] {
  const now = localNow + store.clockOffset;
  const running = new Map<string, number>();
  for (const t of store.tasks.values()) if (t.status === 'running') running.set(t.sessionId, (running.get(t.sessionId) ?? 0) + 1);
  const rows: SessionRow[] = [];
  for (const s of store.sessions.values()) {
    if (store.projectFilter !== null && s.project !== store.projectFilter) continue;
    const state: SessionState = s.endedAt !== null ? 'encerrada' : now - s.lastEventAt < store.config.idleAfterMs ? 'ativa' : 'ociosa';
    rows.push({ ...s, state, runningTasks: running.get(s.id) ?? 0 });
  }
  const rank: Record<SessionState, number> = { ativa: 0, ociosa: 1, encerrada: 2 };
  return rows.sort((a, b) => rank[a.state] - rank[b.state] || b.lastEventAt - a.lastEventAt);
}

export type ProjectOption = { value: string | null; label: string; running: number };

/** Opções do filtro: "Todos" + cada projeto conhecido, com tarefas em execução. */
export function projectOptions(store: Store): ProjectOption[] {
  const running = new Map<string, number>();
  let total = 0;
  for (const t of store.tasks.values()) {
    if (t.status !== 'running') continue;
    total++;
    if (t.project) running.set(t.project, (running.get(t.project) ?? 0) + 1);
  }
  return [
    { value: null, label: 'Todos os projetos', running: total },
    ...store.projects.map((p) => ({ value: p, label: p, running: running.get(p) ?? 0 })),
  ];
}

/** Últimas tarefas terminadas (concluídas, com erro ou interrompidas), mais recentes primeiro. */
export function historyRows(store: Store, limit = HISTORY_LIMIT): TaskView[] {
  const out: TaskView[] = [];
  for (const t of store.tasks.values()) {
    if (t.status === 'running') continue;
    if (store.projectFilter !== null && t.project !== store.projectFilter) continue;
    out.push(t);
  }
  return out.sort((a, b) => (b.endedAt ?? b.lastEventAt) - (a.endedAt ?? a.lastEventAt) || b.id.localeCompare(a.id)).slice(0, limit);
}

/** O evento passa no filtro de projeto? */
export function feedVisible(store: Store, ev: FeedEvent): boolean {
  return store.projectFilter === null || ev.project === store.projectFilter;
}

/** Linhas do feed (mais novas primeiro), já filtradas. */
export function feedRows(store: Store, limit = FEED_VIEW_LIMIT): FeedEvent[] {
  const out: FeedEvent[] = [];
  for (let i = store.feed.length - 1; i >= 0 && out.length < limit; i--) {
    const ev = store.feed[i] as FeedEvent;
    if (feedVisible(store, ev)) out.push(ev);
  }
  return out;
}

/** Sessões abertas agora (para o tooltip do buraco negro). */
export function openSessions(store: Store, localNow: number): number {
  return sessionRows(store, localNow).filter((s) => s.state === 'ativa').length;
}

export type SessionTooltip = { title: string; project: string; started: string; lastEvent: string; state: 'ativa' | 'ociosa' };

function sinceText(ts: number, now: number, verb: string): string {
  const ago = formatAgo(ts, now);
  return ago === 'agora' ? `${verb} agora` : `${verb} ${ago}`;
}

/** Texto do tooltip de um cometa (sessão aberta); null se a sessão sumiu ou foi encerrada. */
export function sessionTooltip(store: Store, id: string, localNow: number): SessionTooltip | null {
  const s = store.sessions.get(id);
  if (!s || s.endedAt !== null) return null;
  const now = localNow + store.clockOffset;
  return {
    title: 'Sessão do Claude Code',
    project: s.project ?? 'projeto desconhecido',
    started: sinceText(s.startedAt, now, 'começou'),
    lastEvent: sinceText(s.lastEventAt, now, 'último evento'),
    state: now - s.lastEventAt < store.config.idleAfterMs ? 'ativa' : 'ociosa',
  };
}

/**
 * Resumo em linguagem natural do topo da barra lateral ("2 agentes trabalhando · 3 sessões abertas",
 * "Tudo calmo"). Só dados reais, respeitando o filtro de projeto.
 */
export function hudSummary(store: Store, localNow: number): string {
  if (!store.ready || store.connection === 'connecting') return 'Conectando…';
  if (store.connection === 'reconnecting') return 'Reconectando…';
  const working = agentRows(store, localNow).filter((r) => r.status === 'active' || r.status === 'multi').length;
  return summaryText({ working, mainActive: openSessions(store, localNow) > 0, open: store.liveSessions(localNow).length });
}

/** Dica do resumo: conexão e eventos/min (dado técnico, fora da vista principal). */
export function headerStatus(store: Store): string {
  if (store.connection === 'connecting') return 'conectando…';
  if (store.connection === 'reconnecting') return 'reconectando…';
  const n = Math.round(store.eventsPerMin);
  return `ao vivo · ${n} ${n === 1 ? 'evento' : 'eventos'}/min`;
}
