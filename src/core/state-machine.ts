// Máquina de estados pura (sem I/O) de tarefas (luas) e agentes (planetas).

export type TaskStatus = 'running' | 'completed' | 'error' | 'interrupted';

/**
 * Sinais que mudam uma tarefa:
 * - start: SubagentStart
 * - activity: ferramenta chamada dentro do subagente
 * - stop: SubagentStop ou chamada Agent concluída
 * - fail: chamada Agent falhou (PostToolUseFailure)
 * - interrupt: chamada Agent interrompida pelo usuário (is_interrupt)
 * - session_end: sessão encerrou com a tarefa aberta
 * - stale: sem eventos há tempo demais (processo morreu)
 */
export type TaskSignal = 'start' | 'activity' | 'stop' | 'fail' | 'interrupt' | 'session_end' | 'stale';

export const TASK_STATUSES: readonly TaskStatus[] = ['running', 'completed', 'error', 'interrupted'];

/** Sinais que cortam uma tarefa em andamento sem dizer como ela terminou. */
function isCut(signal: TaskSignal): boolean {
  return signal === 'interrupt' || signal === 'session_end' || signal === 'stale';
}

export function nextTaskStatus(current: TaskStatus | undefined, signal: TaskSignal): TaskStatus {
  switch (current) {
    case undefined:
    case 'running':
      if (signal === 'stop') return 'completed'; // (sem estado: fim chegou antes do início)
      if (signal === 'fail') return 'error';
      if (isCut(signal)) return 'interrupted';
      return 'running';
    case 'completed':
      // O resultado final da chamada Agent prevalece sobre o SubagentStop.
      return signal === 'fail' ? 'error' : 'completed';
    case 'interrupted':
      // Eventos async chegam fora de ordem: um fim real corrige a interrupção.
      if (signal === 'stop') return 'completed';
      if (signal === 'fail') return 'error';
      return 'interrupted';
    case 'error':
      return 'error';
  }
}

export function isTerminal(status: TaskStatus): boolean {
  return status !== 'running';
}

export function isErrorStatus(status: TaskStatus | undefined): boolean {
  return status === 'error' || status === 'interrupted';
}

/** +1 ao entrar em erro, -1 ao sair (correção fora de ordem), 0 caso contrário. */
export function errorDelta(prev: TaskStatus | undefined, next: TaskStatus): -1 | 0 | 1 {
  const a = isErrorStatus(prev);
  const b = isErrorStatus(next);
  return a === b ? 0 : b ? 1 : -1;
}

export type AgentStatus = 'active' | 'multi' | 'idle' | 'error';

export type AgentStatusInput = {
  running: number;
  lastEventAt: number;
  lastErrorAt: number | null;
  now: number;
  idleAfterMs: number;
  errorFlashMs: number;
};

/** Estado visual do planeta. Erro recente tem prioridade; ocioso nunca some. */
export function agentStatus(input: AgentStatusInput): AgentStatus {
  const { running, lastEventAt, lastErrorAt, now, idleAfterMs, errorFlashMs } = input;
  if (lastErrorAt !== null && now - lastErrorAt < errorFlashMs) return 'error';
  if (running <= 0 || now - lastEventAt >= idleAfterMs) return 'idle';
  return running >= 2 ? 'multi' : 'active';
}
