// Formatação de textos do HUD (pt-BR). Puro: testado em tests/hud.test.ts.
import type { AgentStatus } from '../../core/state-machine.ts';
import type { AgentView, FeedEvent, TaskView } from '../../shared/protocol.ts';
import { pluralize, toolLabel } from './friendly.ts';

/** "850 ms", "12 s", "3 min 04 s", "1 h 02 min". */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, '0')} s`;
  const h = Math.floor(m / 60);
  return `${h} h ${String(m % 60).padStart(2, '0')} min`;
}

/** Hora local "14:03:22". */
export function formatClock(ts: number): string {
  const d = new Date(ts);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

/** Hora local sem segundos, "14:03" (discreta no feed). */
export function formatClockShort(ts: number): string {
  const d = new Date(ts);
  return [d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':');
}

/** "agora", "há 12 s", "há 3 min", "há 2 h", "há 4 d". */
export function formatAgo(ts: number, now: number): string {
  const s = Math.max(0, Math.floor((now - ts) / 1000));
  if (s < 5) return 'agora';
  if (s < 60) return `há ${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `há ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `há ${h} h`;
  return `há ${Math.floor(h / 24)} d`;
}

const MODEL_LABEL: Record<string, string> = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus', fable: 'Fable' };

/** Família do modelo para exibir; nunca chuta: sem dado = "desconhecido". */
export function modelLabel(model: AgentView['model'] | string | null | undefined): string {
  if (!model) return 'desconhecido';
  const key = model.toLowerCase();
  for (const fam of Object.keys(MODEL_LABEL)) if (key.includes(fam)) return MODEL_LABEL[fam] as string;
  return model;
}

export const STATUS_LABEL: Record<AgentStatus, string> = {
  active: 'ativo',
  multi: 'várias tarefas',
  idle: 'ocioso',
  error: 'erro',
};

export const TASK_STATUS_LABEL: Record<TaskView['status'], string> = {
  running: 'em execução',
  completed: 'concluída',
  error: 'erro',
  interrupted: 'interrompida',
};

export type FeedTone = 'info' | 'ok' | 'error' | 'muted' | 'accent';

/** Ícone da linha do feed (desenhado em feed.ts; o estado nunca depende só da cor). */
export type FeedIcon = 'check' | 'cross' | 'minus' | 'spark' | 'ring';

/** Quem age quando o evento não vem de um subagente (buraco negro). */
export const MAIN_ACTOR = 'Agente principal';
/** Nome curto do agente principal na linha compacta do feed. */
export const MAIN_ACTOR_SHORT = 'Principal';

export type FeedActor = {
  /** Nome completo (dica e leitores de tela). */
  name: string;
  /** Nome curto exibido na linha. */
  short: string;
  /** Agente principal (buraco negro), não um subagente. */
  main: boolean;
};

/** Quem fez a ação de uma linha do feed (a linha mostra o nome curto, sem cabeçalho de ator). */
export function feedActor(ev: Pick<FeedEvent, 'agent'>): FeedActor {
  return ev.agent ? { name: ev.agent, short: ev.agent, main: false } : { name: MAIN_ACTOR, short: MAIN_ACTOR_SHORT, main: true };
}

export type FeedLine = {
  /** Quem: nome do subagente ou "Agente principal" (buraco negro). */
  who: string;
  /** O quê: ferramenta ou acontecimento, em português ("Leitura", "Navegador · computer"). */
  what: string;
  /** Alvo/descrição (caminho relativo, host, tipo de subagente); null em modo estrito. */
  detail: string | null;
  tone: FeedTone;
  icon: FeedIcon;
  /** Aviso em texto, visível, para o que deu errado ("falhou", "interrompida"); null se deu certo. */
  flag: string | null;
  /** Estado só para leitores de tela quando o ícone é o único sinal ("concluída"); null se não há. */
  state: string | null;
};

/** Texto de uma linha do feed. Só usa campos já sanitizados pelo hook. */
export function describeEvent(ev: FeedEvent): FeedLine {
  const who = ev.agent ?? MAIN_ACTOR;
  const tool = toolLabel(ev.tool, ev.skill);
  const line = (what: string, detail: string | null, tone: FeedTone, icon: FeedIcon, extra: Partial<Pick<FeedLine, 'flag' | 'state' | 'who'>> = {}): FeedLine => ({
    who,
    what,
    detail,
    tone,
    icon,
    flag: null,
    state: null,
    ...extra,
  });
  switch (ev.kind) {
    case 'session_start':
      return line('Sessão iniciada', ev.project, 'accent', 'spark', { who: MAIN_ACTOR });
    case 'session_end':
      return line('Sessão encerrada', ev.project, 'muted', 'ring', { who: MAIN_ACTOR });
    case 'prompt':
      return line('Novo prompt', null, 'info', 'ring', { who: MAIN_ACTOR });
    case 'stop':
      return line('Resposta concluída', null, 'muted', 'check', { state: 'concluída' });
    case 'notification':
      return line('Notificação', null, 'muted', 'ring');
    case 'subagent_start':
      return line('Tarefa iniciada', ev.detail, 'accent', 'spark');
    case 'subagent_stop':
      return line('Tarefa concluída', ev.detail, 'ok', 'check', { state: 'concluída' });
    case 'tool_start':
      return line(tool, ev.target, 'info', 'ring');
    case 'tool_end':
      return line(tool, ev.target, 'ok', 'check', { state: 'concluída' });
    case 'tool_error':
      return ev.status === 'interrupted'
        ? line(tool, ev.target, 'error', 'minus', { flag: 'interrompida' })
        : line(tool, ev.target, 'error', 'cross', { flag: 'falhou' });
    default:
      return line(ev.kind, null, 'muted', 'ring');
  }
}

/** Frase do agente para dica (title) e leitores de tela; as contagens ficam aqui em vez de poluir a lista. */
export function agentSummary(a: { name: string; status: AgentStatus; model: AgentView['model'] | string | null | undefined; running: number; totalTasks: number; totalErrors: number }): string {
  const parts = [STATUS_LABEL[a.status], a.model ? modelLabel(a.model) : 'modelo desconhecido', `${a.running} em execução`, `${pluralize(a.totalTasks, 'tarefa', 'tarefas')} no total`];
  if (a.totalErrors > 0) parts.push(pluralize(a.totalErrors, 'erro', 'erros'));
  return `${a.name}: ${parts.join(' · ')}`;
}

export type HistoryLabels = {
  /** Título da linha: a descrição da tarefa ou, sem ela, o nome do agente. */
  title: string;
  /** Segunda linha: "agente · projeto · levou 15 s · há 15 s" (sem repetir o agente quando ele já é o título). */
  sub: string;
  /** Frase completa para leitores de tela, com a situação (o texto "concluída" não aparece na tela). */
  aria: string;
};

/** Textos de uma linha do Histórico. Só usa campos da tarefa; sem duração, não inventa "levou". */
export function historyLabels(t: Pick<TaskView, 'agent' | 'project' | 'description' | 'status' | 'durationMs' | 'endedAt' | 'lastEventAt'>, srvNow: number): HistoryLabels {
  const desc = t.description?.trim() ?? '';
  const title = desc || t.agent;
  const dur = t.durationMs !== null && Number.isFinite(t.durationMs) && t.durationMs >= 0 ? `levou ${formatDuration(t.durationMs)}` : null;
  // tempo primeiro: com reticências, o que some é o fim (projeto), não o "há 1 min"
  const when = [formatAgo(t.endedAt ?? t.lastEventAt, srvNow), dur].filter(Boolean) as string[];
  const parts = [...when, ...(desc ? [t.agent] : []), t.project ?? 'projeto desconhecido'];
  return { title, sub: parts.join(' · '), aria: `${title}. ${TASK_STATUS_LABEL[t.status]}. ${parts.join(', ')}` };
}

/** Ação atual de uma tarefa para o tooltip: "Leitura · src/app.ts". */
export function currentAction(task: Pick<TaskView, 'lastTool' | 'lastTarget' | 'status'>): string {
  if (task.status !== 'running') return TASK_STATUS_LABEL[task.status];
  if (!task.lastTool) return 'iniciando';
  const tool = toolLabel(task.lastTool);
  return task.lastTarget ? `${tool} · ${task.lastTarget}` : tool;
}
