// Formatação de textos do HUD (pt-BR). Puro: testado em tests/hud.test.ts.
import type { AgentStatus } from '../../core/state-machine.ts';
import type { AgentView, FeedEvent, TaskView } from '../../shared/protocol.ts';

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

export type FeedLine = {
  /** Quem: nome do subagente ou "principal" (buraco negro). */
  who: string;
  /** O quê: ferramenta ou acontecimento. */
  what: string;
  /** Alvo/descrição (caminho relativo, host, tipo de subagente); null em modo estrito. */
  detail: string | null;
  tone: FeedTone;
};

/** Texto de uma linha do feed. Só usa campos já sanitizados pelo hook. */
export function describeEvent(ev: FeedEvent): FeedLine {
  const who = ev.agent ?? 'principal';
  const tool = ev.tool === 'Skill' && ev.skill ? `Skill ${ev.skill}` : (ev.tool ?? 'ferramenta');
  switch (ev.kind) {
    case 'session_start':
      return { who: 'principal', what: 'sessão iniciada', detail: ev.project, tone: 'accent' };
    case 'session_end':
      return { who: 'principal', what: 'sessão encerrada', detail: ev.project, tone: 'muted' };
    case 'prompt':
      return { who: 'principal', what: 'novo prompt', detail: null, tone: 'info' };
    case 'stop':
      return { who, what: 'resposta concluída', detail: null, tone: 'muted' };
    case 'notification':
      return { who, what: 'notificação', detail: null, tone: 'muted' };
    case 'subagent_start':
      return { who, what: 'tarefa iniciada', detail: ev.detail, tone: 'accent' };
    case 'subagent_stop':
      return { who, what: 'tarefa concluída', detail: ev.detail, tone: 'ok' };
    case 'tool_start':
      return { who, what: tool, detail: ev.target, tone: 'info' };
    case 'tool_end':
      return { who, what: `${tool} ok`, detail: ev.target, tone: 'ok' };
    case 'tool_error':
      return {
        who,
        what: ev.status === 'interrupted' ? `${tool} interrompida` : `${tool} falhou`,
        detail: ev.target,
        tone: 'error',
      };
    default:
      return { who, what: ev.kind, detail: null, tone: 'muted' };
  }
}

/** Ação atual de uma tarefa para o tooltip: "Read src/app.ts". */
export function currentAction(task: Pick<TaskView, 'lastTool' | 'lastTarget' | 'status'>): string {
  if (task.status !== 'running') return TASK_STATUS_LABEL[task.status];
  if (!task.lastTool) return 'iniciando';
  return task.lastTarget ? `${task.lastTool} ${task.lastTarget}` : task.lastTool;
}
