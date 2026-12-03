// Contrato entre servidor e navegador (HTTP + WebSocket). Só tipos e constantes:
// importado pelo servidor e pela interface web.
import type { TaskStatus } from '../core/state-machine.ts';

export const PROTOCOL_VERSION = 2;
export const DEFAULT_PORT = 4747;

/** Planeta = tipo de subagente. */
export type AgentView = {
  name: string;
  /** Família do modelo; null = desconhecido. */
  model: 'haiku' | 'sonnet' | 'opus' | 'fable' | null;
  modelSource: string | null;
  seed: number;
  /** Ordem de chegada; define a órbita e nunca muda. */
  orbitSlot: number;
  firstSeen: number;
  lastSeen: number;
  lastErrorAt: number | null;
  totalTasks: number;
  totalErrors: number;
  /** Tarefas em execução agora. */
  running: number;
  /** Último evento de qualquer tarefa deste tipo (para "ocioso"). */
  lastEventAt: number;
};

/**
 * Agente instalado em ~/.claude/agents (só o nome e o modelo do frontmatter, nunca a descrição).
 * Os que ainda não rodaram ficam no cinturão externo da cena; ao rodar pela primeira vez viram
 * planeta (AgentView) com órbita própria. No modo simulação a lista é sempre vazia.
 */
export type CatalogEntry = {
  name: string;
  /** Família do modelo do frontmatter; null = ausente, inherit ou desconhecido. */
  model: AgentView['model'];
  /** Mesmo hash do planeta (fnv1a32 do nome): mesmo visual no cinturão e na órbita. */
  seed: number;
  /** Ordem em que o agente apareceu instalado; define o lugar no cinturão e nunca muda. */
  beltSlot: number;
};

/** Lua = uma execução de subagente. */
export type TaskView = {
  id: string;
  sessionId: string;
  agent: string;
  project: string | null;
  description: string | null;
  model: string | null;
  status: TaskStatus;
  startedAt: number;
  endedAt: number | null;
  durationMs: number | null;
  toolCalls: number;
  lastEventAt: number;
  /** Ação atual (última ferramenta iniciada), para o tooltip. */
  lastTool: string | null;
  lastTarget: string | null;
};

export type SessionView = {
  id: string;
  project: string | null;
  model: string | null;
  startedAt: number;
  endedAt: number | null;
  endReason: string | null;
  lastEventAt: number;
};

/** Linha do feed de atividades. */
export type FeedEvent = {
  uid: string;
  ts: number;
  receivedAt: number;
  sessionId: string;
  project: string | null;
  /** null = agente principal (buraco negro). */
  agent: string | null;
  taskId: string | null;
  kind: string;
  tool: string | null;
  target: string | null;
  detail: string | null;
  status: string | null;
  durationMs: number | null;
};

/** Parâmetros que a interface usa para derivar estados (ver state-machine.ts). */
export type ClientConfig = {
  idleAfterMs: number;
  errorFlashMs: number;
  strict: boolean;
  maxMoonsPerPlanet: number;
};

export type Snapshot = {
  serverTime: number;
  simulate: boolean;
  config: ClientConfig;
  agents: AgentView[];
  /** Agentes instalados agora em ~/.claude/agents (usados ou não), por beltSlot. */
  catalog: CatalogEntry[];
  /** Tarefas em execução + últimas concluídas (histórico). */
  tasks: TaskView[];
  sessions: SessionView[];
  /** Eventos mais recentes, do mais antigo ao mais novo. */
  feed: FeedEvent[];
  projects: string[];
  /** Eventos nos últimos 60 s. */
  eventsPerMin: number;
};

export type ServerMessage =
  | { type: 'hello'; protocol: typeof PROTOCOL_VERSION; snapshot: Snapshot }
  /** Um evento novo e as linhas que ele mudou. replay = veio do spool (atrasado). */
  | { type: 'event'; event: FeedEvent; replay: boolean; agents: AgentView[]; tasks: TaskView[]; sessions: SessionView[] }
  /** Mudanças sem evento novo (ex.: tarefa abandonada marcada como interrompida). */
  | { type: 'update'; agents: AgentView[]; tasks: TaskView[] }
  | { type: 'stats'; serverTime: number; eventsPerMin: number }
  /** A pasta ~/.claude/agents mudou (agente criado, removido ou com outro modelo): lista inteira. */
  | { type: 'catalog'; catalog: CatalogEntry[] }
  /** Ajustes mudaram (POST /api/config de qualquer aba). */
  | { type: 'config'; config: ClientConfig; persisted: boolean };

/** Corpo do POST /api/config (só os campos que mudam). */
export type ConfigPatch = {
  strict?: boolean;
  idleAfterMs?: number;
};

/** Resposta do POST /api/config. persisted = false no modo simulação (não grava o config.json real). */
export type ConfigResponse = { config: ClientConfig; persisted: boolean };

/** Limites aceitos para idleAfterMs (iguais aos de src/server/config.ts). */
export const IDLE_AFTER_LIMITS = { min: 1_000, max: 86_400_000 } as const;

export type ClientMessage =
  /** Evento desenhado na tela: mede a latência ponta a ponta. */
  | { type: 'ack'; uid: string; renderedAt: number }
  | { type: 'ping'; t: number };

export type LatencyStats = {
  count: number;
  /** ts do hook → servidor recebeu. */
  hookToServer: { p50: number; p95: number } | null;
  /** servidor recebeu → navegador desenhou. */
  serverToRender: { p50: number; p95: number } | null;
  /** ts do hook → navegador desenhou. */
  total: { p50: number; p95: number } | null;
};
