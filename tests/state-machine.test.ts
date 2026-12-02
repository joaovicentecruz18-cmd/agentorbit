import { describe, expect, it } from 'vitest';
import { agentStatus, errorDelta, isTerminal, nextTaskStatus, type TaskSignal, type TaskStatus } from '../src/core/state-machine.ts';

describe('nextTaskStatus', () => {
  const cases: Array<[TaskStatus | undefined, TaskSignal, TaskStatus]> = [
    [undefined, 'start', 'running'],
    [undefined, 'activity', 'running'],
    [undefined, 'stop', 'completed'],
    [undefined, 'fail', 'error'],
    [undefined, 'interrupt', 'interrupted'],
    [undefined, 'session_end', 'interrupted'],
    ['running', 'activity', 'running'],
    ['running', 'start', 'running'],
    ['running', 'stop', 'completed'],
    ['running', 'fail', 'error'],
    ['running', 'interrupt', 'interrupted'],
    ['running', 'session_end', 'interrupted'],
    ['running', 'stale', 'interrupted'],
    ['completed', 'fail', 'error'],
    ['completed', 'activity', 'completed'],
    ['completed', 'session_end', 'completed'],
    ['completed', 'interrupt', 'completed'],
    ['interrupted', 'stop', 'completed'],
    ['interrupted', 'fail', 'error'],
    ['interrupted', 'activity', 'interrupted'],
    ['error', 'stop', 'error'],
    ['error', 'start', 'error'],
  ];
  it.each(cases)('%s + %s → %s', (from, signal, to) => {
    expect(nextTaskStatus(from, signal)).toBe(to);
  });

  it('terminal = tudo menos running', () => {
    expect(isTerminal('running')).toBe(false);
    expect(isTerminal('completed')).toBe(true);
    expect(isTerminal('error')).toBe(true);
    expect(isTerminal('interrupted')).toBe(true);
  });

  it('errorDelta conta entrada e saída de erro', () => {
    expect(errorDelta('running', 'error')).toBe(1);
    expect(errorDelta('completed', 'error')).toBe(1);
    expect(errorDelta(undefined, 'interrupted')).toBe(1);
    expect(errorDelta('interrupted', 'completed')).toBe(-1);
    expect(errorDelta('interrupted', 'error')).toBe(0);
    expect(errorDelta('running', 'completed')).toBe(0);
  });
});

describe('reabertura por start posterior', () => {
  it.each<TaskStatus>(['completed', 'error', 'interrupted'])('%s + start depois do fim → running', (from) => {
    expect(nextTaskStatus(from, 'start', { ts: 2000, endedAt: 1000 })).toBe('running');
  });
  it.each<TaskStatus>(['completed', 'error', 'interrupted'])('%s + start atrasado (ts <= fim) não reabre', (from) => {
    expect(nextTaskStatus(from, 'start', { ts: 1000, endedAt: 1000 })).toBe(from);
    expect(nextTaskStatus(from, 'start', { ts: 500, endedAt: 1000 })).toBe(from);
  });
  it('sem contexto ou sem ended_at, não reabre', () => {
    expect(nextTaskStatus('completed', 'start')).toBe('completed');
    expect(nextTaskStatus('completed', 'start', { ts: 2000, endedAt: null })).toBe('completed');
  });
  it('outros sinais não reabrem', () => {
    expect(nextTaskStatus('completed', 'activity', { ts: 2000, endedAt: 1000 })).toBe('completed');
  });
  it('running + start segue running', () => {
    expect(nextTaskStatus('running', 'start', { ts: 2000, endedAt: null })).toBe('running');
  });
});

describe('agentStatus', () => {
  const base = { running: 1, lastEventAt: 1000, lastErrorAt: null, now: 2000, idleAfterMs: 30_000, errorFlashMs: 5000 };

  it('ativo com uma tarefa recente', () => expect(agentStatus(base)).toBe('active'));
  it('múltiplas tarefas', () => expect(agentStatus({ ...base, running: 3 })).toBe('multi'));
  it('ocioso sem tarefas', () => expect(agentStatus({ ...base, running: 0 })).toBe('idle'));
  it('ocioso após N s sem eventos', () => expect(agentStatus({ ...base, now: 1000 + 30_000 })).toBe('idle'));
  it('erro recente tem prioridade', () => expect(agentStatus({ ...base, running: 2, lastErrorAt: 1500 })).toBe('error'));
  it('erro antigo não pisca', () => expect(agentStatus({ ...base, lastErrorAt: 1500, now: 1500 + 5000 })).toBe('active'));
});
