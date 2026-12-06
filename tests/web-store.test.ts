import { describe, expect, it } from 'vitest';
import type { AgentView, FeedEvent, ServerMessage, SessionView, SkillView, Snapshot, TaskView } from '../src/shared/protocol.ts';
import { FEED_LIMIT, FINISHED_TASK_LIMIT, LIVE_SESSION_MS, Store, type StoreEvent } from '../src/web/state/store.ts';

const NOW = 2_000_000;

function agent(name: string, slot: number, extra: Partial<AgentView> = {}): AgentView {
  return {
    name, model: 'sonnet', modelSource: 'input', description: null, seed: slot * 7 + 1, orbitSlot: slot, firstSeen: NOW - 1000, lastSeen: NOW,
    lastErrorAt: null, totalTasks: 0, totalErrors: 0, running: 0, lastEventAt: NOW, ...extra,
  };
}

function task(id: string, agentName: string, extra: Partial<TaskView> = {}): TaskView {
  return {
    id, sessionId: 'S1', agent: agentName, project: 'proj', description: null, model: null, status: 'running',
    startedAt: NOW, endedAt: null, durationMs: null, toolCalls: 0, lastEventAt: NOW, lastTool: null, lastTarget: null, ...extra,
  };
}

let n = 0;
function feed(extra: Partial<FeedEvent> = {}): FeedEvent {
  n++;
  return {
    uid: `u${n}`, ts: NOW + n, receivedAt: NOW + n, sessionId: 'S1', project: 'proj', agent: null, taskId: null,
    kind: 'tool_start', tool: 'Read', skill: null, target: null, detail: null, status: null, durationMs: null, ...extra,
  };
}

function hello(extra: Partial<Snapshot> = {}): ServerMessage {
  return {
    type: 'hello',
    protocol: 4,
    snapshot: {
      serverTime: NOW, simulate: false,
      config: { idleAfterMs: 30_000, errorFlashMs: 4000, strict: false, maxMoonsPerPlanet: 8 },
      agents: [], catalog: [], skills: [], tasks: [], sessions: [], feed: [], projects: [], eventsPerMin: 0, ...extra,
    },
  };
}

function eventMsg(event: FeedEvent, rows: { agents?: AgentView[]; tasks?: TaskView[]; skills?: SkillView[] } = {}, replay = false): ServerMessage {
  return { type: 'event', event, replay, agents: rows.agents ?? [], tasks: rows.tasks ?? [], sessions: [], skills: rows.skills ?? [] };
}

function collect(store: Store): StoreEvent[] {
  const out: StoreEvent[] = [];
  store.subscribe((e) => out.push(e));
  return out;
}

describe('Store', () => {
  it('hello monta o estado, emite reset e fica ao vivo', () => {
    const s = new Store();
    const events = collect(s);
    s.apply(hello({ agents: [agent('b', 1), agent('a', 0)], tasks: [task('t1', 'a')], projects: ['proj'], simulate: true }), NOW);
    expect(s.ready).toBe(true);
    expect(s.simulate).toBe(true);
    expect(s.agentsBySlot().map((a) => a.name)).toEqual(['a', 'b']);
    expect(s.runningTasks('a').map((t) => t.id)).toEqual(['t1']);
    expect(events.map((e) => e.type)).toEqual(['reset', 'connection']);
    expect(s.connection).toBe('live');
  });

  it('reconexão (novo hello) substitui o estado em vez de somar', () => {
    const s = new Store();
    s.apply(hello({ agents: [agent('a', 0)], tasks: [task('t1', 'a')] }), NOW);
    s.setConnection('reconnecting');
    s.apply(hello({ agents: [agent('b', 0)], tasks: [] }), NOW);
    expect([...s.agents.keys()]).toEqual(['b']);
    expect(s.tasks.size).toBe(0);
    expect(s.connection).toBe('live');
  });

  it('evento: agente novo, mudança de tarefa com estado anterior e feed', () => {
    const s = new Store();
    s.apply(hello({ agents: [agent('a', 0)] }), NOW);
    const events = collect(s);

    s.apply(eventMsg(feed({ kind: 'subagent_start', agent: 'x' }), { agents: [agent('x', 1, { running: 1 })], tasks: [task('t1', 'x')] }), NOW);
    const e1 = events.at(-1)!;
    expect(e1.type).toBe('event');
    if (e1.type !== 'event') throw new Error();
    expect(e1.newAgents).toEqual(['x']);
    expect(e1.tasks[0]!.previous).toBeUndefined();
    expect(e1.replay).toBe(false);

    s.apply(eventMsg(feed({ kind: 'subagent_stop', agent: 'x' }), { agents: [agent('x', 1)], tasks: [task('t1', 'x', { status: 'completed', endedAt: NOW + 50 })] }, true), NOW);
    const e2 = events.at(-1)!;
    if (e2.type !== 'event') throw new Error();
    expect(e2.newAgents).toEqual([]);
    expect(e2.replay).toBe(true);
    expect(e2.tasks[0]!.previous?.status).toBe('running');
    expect(e2.tasks[0]!.task.status).toBe('completed');
    expect(s.runningTasks('x')).toEqual([]);
    expect(s.feed).toHaveLength(2);
  });

  it('cinturão: instalados que ainda não são planeta, por beltSlot; sai no evento que cria o planeta', () => {
    const s = new Store();
    const cat = (name: string, beltSlot: number) => ({ name, model: 'haiku' as const, description: null, seed: beltSlot + 11, beltSlot });
    s.apply(hello({ agents: [agent('usado', 0)], catalog: [cat('zeta', 2), cat('usado', 0), cat('alfa', 1)] }), NOW);
    expect(s.beltAgents().map((c) => c.name)).toEqual(['alfa', 'zeta']);
    const events = collect(s);

    s.apply({ type: 'catalog', catalog: [cat('usado', 0), cat('alfa', 1), cat('zeta', 2), cat('novo', 3)] }, NOW);
    expect(events.at(-1)).toEqual({ type: 'catalog' });
    expect(s.beltAgents().map((c) => c.name)).toEqual(['alfa', 'zeta', 'novo']);

    s.apply(eventMsg(feed({ kind: 'subagent_start', agent: 'alfa' }), { agents: [agent('alfa', 1, { running: 1 })] }), NOW);
    const e = events.at(-1)!;
    if (e.type !== 'event') throw new Error();
    expect(e.newAgents).toEqual(['alfa']);
    expect(s.beltAgents().map((c) => c.name)).toEqual(['zeta', 'novo']);

    // snapshot antigo (sem catalog) não quebra
    const old = hello();
    if (old.type === 'hello') delete (old.snapshot as Partial<Snapshot>).catalog;
    s.apply(old, NOW);
    expect(s.beltAgents()).toEqual([]);
  });

  it('liveSessions: abertas e recentes, pelo filtro de projeto, ordem de início', () => {
    const sess = (id: string, extra: Partial<SessionView> = {}): SessionView => ({
      id, project: 'proj', model: null, startedAt: NOW - 5000, endedAt: null, endReason: null, lastEventAt: NOW, ...extra,
    });
    const s = new Store();
    s.apply(hello({
      sessions: [
        sess('b', { startedAt: NOW - 1000 }),
        sess('a', { startedAt: NOW - 9000, project: 'outro' }),
        sess('fechada', { endedAt: NOW - 10 }),
        sess('parada', { lastEventAt: NOW - LIVE_SESSION_MS - 1 }),
      ],
    }), NOW);
    expect(s.liveSessions(NOW).map((x) => x.id)).toEqual(['a', 'b']);
    s.setProjectFilter('proj');
    expect(s.liveSessions(NOW).map((x) => x.id)).toEqual(['b']);
    expect(s.liveSessions(NOW + LIVE_SESSION_MS + 1)).toEqual([]);
  });

  it('skills: hello, evento com skill nova (newSkills), lista inteira e snapshot antigo', () => {
    const sk = (name: string, slot: number, extra: Partial<SkillView> = {}): SkillView => ({
      name, description: null, slot, installed: true, uses: 0, errors: 0, firstSeen: NOW - 1000, lastUsedAt: null, running: 0, ...extra,
    });
    const s = new Store();
    s.apply(hello({ skills: [sk('b', 1), sk('a', 0)] }), NOW);
    expect(s.skillsBySlot().map((k) => k.name)).toEqual(['a', 'b']);
    const events = collect(s);

    s.apply(eventMsg(feed({ tool: 'Skill', skill: 'pdf' }), { skills: [sk('pdf', 2, { installed: false, uses: 1, running: 1, lastUsedAt: NOW })] }), NOW);
    const e = events.at(-1)!;
    if (e.type !== 'event') throw new Error();
    expect(e.newSkills).toEqual(['pdf']);
    expect(e.skills.map((k) => k.name)).toEqual(['pdf']);
    expect(s.skills.get('pdf')!.running).toBe(1);

    s.apply(eventMsg(feed({ tool: 'Skill', skill: 'a' }), { skills: [sk('a', 0, { uses: 1 })] }), NOW);
    const e2 = events.at(-1)!;
    if (e2.type !== 'event') throw new Error();
    expect(e2.newSkills).toEqual([]);

    s.apply({ type: 'skills', skills: [sk('a', 0), sk('pdf', 2, { installed: false })] }, NOW);
    expect(events.at(-1)).toEqual({ type: 'skills' });
    expect(s.skillsBySlot().map((k) => k.name)).toEqual(['a', 'pdf']);

    const old = hello();
    if (old.type === 'hello') delete (old.snapshot as Partial<Snapshot>).skills;
    s.apply(old, NOW);
    expect(s.skills.size).toBe(0);
  });

  it('projeto novo entra na lista ordenada, sem repetir', () => {
    const s = new Store();
    s.apply(hello({ projects: ['b'] }), NOW);
    s.apply(eventMsg(feed({ project: 'a' })), NOW);
    s.apply(eventMsg(feed({ project: 'a' })), NOW);
    s.apply(eventMsg(feed({ project: null })), NOW);
    expect(s.projects).toEqual(['a', 'b']);
  });

  it('feed limitado aos mais recentes', () => {
    const s = new Store();
    s.apply(hello(), NOW);
    for (let i = 0; i < FEED_LIMIT + 25; i++) s.apply(eventMsg(feed()), NOW);
    expect(s.feed).toHaveLength(FEED_LIMIT);
    expect(s.feed.at(-1)!.uid).toBe(`u${n}`);
  });

  it('poda tarefas concluídas antigas, nunca as em execução', () => {
    const s = new Store();
    s.apply(hello({ tasks: [task('vivo', 'a', { startedAt: 1 })] }), NOW);
    for (let i = 0; i < FINISHED_TASK_LIMIT + 10; i++) {
      s.apply(eventMsg(feed(), { tasks: [task(`f${i}`, 'a', { status: 'completed', endedAt: NOW + i })] }), NOW);
    }
    expect(s.tasks.has('vivo')).toBe(true);
    expect(s.tasks.has('f0')).toBe(false);
    expect(s.tasks.has(`f${FINISHED_TASK_LIMIT + 9}`)).toBe(true);
    expect([...s.tasks.values()].filter((t) => t.status !== 'running')).toHaveLength(FINISHED_TASK_LIMIT);
  });

  it('update (tarefa abandonada) muda o estado sem entrar no feed', () => {
    const s = new Store();
    s.apply(hello({ agents: [agent('a', 0, { running: 1 })], tasks: [task('t1', 'a')] }), NOW);
    const events = collect(s);
    s.apply({ type: 'update', agents: [agent('a', 0)], tasks: [task('t1', 'a', { status: 'interrupted' })] }, NOW);
    expect(events.at(-1)!.type).toBe('update');
    expect(s.feed).toHaveLength(0);
    expect(s.tasks.get('t1')!.status).toBe('interrupted');
  });

  it('agentStatus usa o relógio do servidor (clockOffset)', () => {
    const s = new Store();
    // relógio local 10 s atrasado em relação ao servidor
    s.apply(hello({ serverTime: NOW, agents: [agent('a', 0, { running: 1, lastEventAt: NOW - 25_000 })] }), NOW - 10_000);
    expect(s.agentStatus('a', NOW - 10_000)).toBe('active');
    expect(s.agentStatus('a', NOW - 10_000 + 6000)).toBe('idle');
    expect(s.agentStatus('nao-existe', NOW)).toBe('idle');
  });

  it('agentStatus: erro recente tem prioridade; duas tarefas = multi', () => {
    const s = new Store();
    s.apply(hello({ agents: [agent('e', 0, { running: 1, lastErrorAt: NOW - 1000 }), agent('m', 1, { running: 2 })] }), NOW);
    expect(s.agentStatus('e', NOW)).toBe('error');
    expect(s.agentStatus('e', NOW + 5000)).toBe('active');
    expect(s.agentStatus('m', NOW)).toBe('multi');
  });

  it('atividade suaviza eventos/min (média móvel)', () => {
    const s = new Store();
    s.apply(hello({ eventsPerMin: 0 }), 1000);
    expect(s.activity(1000)).toBe(0);
    s.apply({ type: 'stats', serverTime: 1000, eventsPerMin: 120 }, 1000);
    const after5s = s.activity(6000);
    expect(after5s).toBeGreaterThan(120 * 0.6);
    expect(after5s).toBeLessThan(120 * 0.66);
    expect(s.activity(60_000)).toBeCloseTo(120, 1);
  });

  it('desinscrever para de receber eventos', () => {
    const s = new Store();
    let count = 0;
    const off = s.subscribe(() => count++);
    s.apply(hello(), NOW);
    off();
    s.apply(eventMsg(feed()), NOW);
    expect(count).toBe(2); // reset + connection
  });
});
