import { describe, expect, it, vi } from 'vitest';
import type { AgentView, FeedEvent, ServerMessage, SessionView, SkillView, Snapshot, TaskView } from '../src/shared/protocol.ts';
import { currentAction, describeEvent, formatAgo, formatClock, formatDuration, modelLabel } from '../src/web/hud/format.ts';
import { DEFAULT_PREFS, loadPrefs, parsePrefs, savePrefs } from '../src/web/hud/prefs.ts';
import { agentRows, beltRows, beltTooltip, feedRows, headerStatus, historyRows, openSessions, projectOptions, sessionRows, sessionTooltip, skillRows, skillTooltip } from '../src/web/hud/selectors.ts';
import { Store, type StoreEvent } from '../src/web/state/store.ts';

const NOW = 5_000_000;

function agent(name: string, slot: number, extra: Partial<AgentView> = {}): AgentView {
  return {
    name, model: 'sonnet', modelSource: 'input', description: null, seed: slot + 1, orbitSlot: slot, firstSeen: NOW - 1000, lastSeen: NOW,
    lastErrorAt: null, totalTasks: 3, totalErrors: 0, running: 0, lastEventAt: NOW, ...extra,
  };
}

function task(id: string, agentName: string, extra: Partial<TaskView> = {}): TaskView {
  return {
    id, sessionId: 'S1', agent: agentName, project: 'alfa', description: 'desc', model: null, status: 'running',
    startedAt: NOW - 5000, endedAt: null, durationMs: null, toolCalls: 2, lastEventAt: NOW, lastTool: 'Read', lastTarget: 'src/a.ts', ...extra,
  };
}

function session(id: string, extra: Partial<SessionView> = {}): SessionView {
  return { id, project: 'alfa', model: null, startedAt: NOW - 60_000, endedAt: null, endReason: null, lastEventAt: NOW, ...extra };
}

let n = 0;
function feed(extra: Partial<FeedEvent> = {}): FeedEvent {
  n++;
  return {
    uid: `f${n}`, ts: NOW + n, receivedAt: NOW + n, sessionId: 'S1', project: 'alfa', agent: null, taskId: null,
    kind: 'tool_start', tool: 'Read', skill: null, target: 'src/a.ts', detail: null, status: null, durationMs: null, ...extra,
  };
}

function storeWith(s: Partial<Snapshot>): Store {
  const st = new Store();
  const msg: ServerMessage = {
    type: 'hello', protocol: 4,
    snapshot: {
      serverTime: NOW, simulate: false, config: { idleAfterMs: 30_000, errorFlashMs: 4000, strict: false, maxMoonsPerPlanet: 8 },
      agents: [], catalog: [], skills: [], tasks: [], sessions: [], feed: [], projects: [], eventsPerMin: 0, ...s,
    },
  };
  st.apply(msg, NOW);
  return st;
}

describe('format', () => {
  it('formatDuration', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(-1)).toBe('—');
    expect(formatDuration(850)).toBe('850 ms');
    expect(formatDuration(12_400)).toBe('12 s');
    expect(formatDuration(184_000)).toBe('3 min 04 s');
    expect(formatDuration(3_720_000)).toBe('1 h 02 min');
  });

  it('formatAgo e formatClock', () => {
    expect(formatAgo(NOW - 2000, NOW)).toBe('agora');
    expect(formatAgo(NOW - 12_000, NOW)).toBe('há 12 s');
    expect(formatAgo(NOW - 3 * 60_000, NOW)).toBe('há 3 min');
    expect(formatAgo(NOW - 5 * 3_600_000, NOW)).toBe('há 5 h');
    expect(formatAgo(NOW - 4 * 86_400_000, NOW)).toBe('há 4 d');
    expect(formatClock(new Date(2026, 11, 2, 9, 5, 7).getTime())).toBe('09:05:07');
  });

  it('modelLabel nunca chuta', () => {
    expect(modelLabel(null)).toBe('desconhecido');
    expect(modelLabel('haiku')).toBe('Haiku');
    expect(modelLabel('claude-opus-5-5')).toBe('Opus');
    expect(modelLabel('modelo-x')).toBe('modelo-x');
  });

  it('describeEvent cobre os tipos e usa "Agente principal" sem agente', () => {
    expect(describeEvent(feed({ kind: 'session_start' }))).toMatchObject({ who: 'Agente principal', what: 'Sessão iniciada', detail: 'alfa' });
    expect(describeEvent(feed({ kind: 'prompt' }))).toMatchObject({ what: 'Novo prompt', detail: null });
    expect(describeEvent(feed({ kind: 'tool_start', agent: 'Explore' }))).toMatchObject({ who: 'Explore', what: 'Leitura', detail: 'src/a.ts', tone: 'info', icon: 'ring', flag: null });
    expect(describeEvent(feed({ kind: 'tool_end' }))).toMatchObject({ what: 'Leitura', tone: 'ok', icon: 'check', flag: null, state: 'concluída' });
    expect(describeEvent(feed({ kind: 'tool_error', status: 'error' }))).toMatchObject({ what: 'Leitura', flag: 'falhou', tone: 'error', icon: 'cross' });
    expect(describeEvent(feed({ kind: 'tool_error', status: 'interrupted' }))).toMatchObject({ what: 'Leitura', flag: 'interrompida', icon: 'minus' });
    expect(describeEvent(feed({ kind: 'subagent_start', agent: 'hud', detail: 'Faz o HUD' }))).toMatchObject({ who: 'hud', detail: 'Faz o HUD', tone: 'accent' });
    expect(describeEvent(feed({ kind: 'tool_end', tool: 'Skill', skill: 'pdf' }))).toMatchObject({ who: 'Agente principal', what: 'Skill · pdf', tone: 'ok' });
    expect(describeEvent(feed({ kind: 'tool_start', tool: 'Skill', skill: null })).what).toBe('Skill');
    expect(describeEvent(feed({ kind: 'tool_start', tool: 'mcp__Claude_Browser__computer', target: null })).what).toBe('Navegador · computer');
    expect(describeEvent(feed({ kind: 'desconhecido' })).tone).toBe('muted');
  });

  it('currentAction', () => {
    expect(currentAction({ status: 'running', lastTool: null, lastTarget: null })).toBe('iniciando');
    expect(currentAction({ status: 'running', lastTool: 'Edit', lastTarget: 'a.ts' })).toBe('Edição · a.ts');
    expect(currentAction({ status: 'running', lastTool: 'Bash', lastTarget: null })).toBe('Terminal');
    expect(currentAction({ status: 'running', lastTool: 'mcp__ccd_turn__update_plan', lastTarget: null })).toBe('Ccd turn · update plan');
    expect(currentAction({ status: 'error', lastTool: 'Edit', lastTarget: 'a.ts' })).toBe('erro');
  });
});

describe('selectors', () => {
  it('agentRows: ordem das órbitas, atalhos 1–9 e contagem com filtro', () => {
    const agents = Array.from({ length: 11 }, (_, i) => agent(`a${i}`, i, { running: i === 0 ? 2 : 0 }));
    const st = storeWith({
      agents,
      tasks: [task('t1', 'a0', { project: 'alfa' }), task('t2', 'a0', { project: 'beta' })],
      projects: ['alfa', 'beta'],
    });
    const rows = agentRows(st, NOW);
    expect(rows.map((r) => r.name).slice(0, 3)).toEqual(['a0', 'a1', 'a2']);
    expect(rows[0]!.key).toBe(1);
    expect(rows[8]!.key).toBe(9);
    expect(rows[9]!.key).toBeNull();
    expect(rows[0]!.running).toBe(2);
    expect(rows[0]!.status).toBe('multi');
    st.setProjectFilter('beta');
    expect(agentRows(st, NOW)[0]!.running).toBe(1);
  });

  it('beltRows e beltTooltip: alfabética, contagem e some quando vira planeta', () => {
    const cat = (name: string, slot: number, model: AgentView['model'] = 'haiku') => ({ name, model, description: null, seed: slot, beltSlot: slot });
    const st = storeWith({ catalog: [cat('zeta', 0), cat('alfa', 1, 'opus'), cat('meio', 2)], agents: [agent('meio', 0)] });
    expect(beltRows(st).map((r) => r.name)).toEqual(['alfa', 'zeta']);
    expect(beltRows(st)[0]!.model).toBe('opus');
    const tip = beltTooltip(st, 'zeta')!;
    expect(tip.title).toBe('zeta');
    expect(tip.status).toBe('Nunca usado');
    expect(tip.note).toContain('~/.claude/agents');
    expect(beltTooltip(st, 'meio')).toBeNull();
    expect(beltTooltip(st, 'inexistente')).toBeNull();
    st.apply({ type: 'event', replay: false, event: feed(), agents: [agent('zeta', 1)], sessions: [], tasks: [] } as unknown as ServerMessage, NOW);
    expect(beltRows(st).map((r) => r.name)).toEqual(['alfa']);
    expect(beltTooltip(st, 'zeta')).toBeNull();
    expect(beltRows(storeWith({}))).toEqual([]);
  });

  it('skillRows e skillTooltip: ordem, textos e tooltip', () => {
    const sk = (name: string, slot: number, extra: Partial<SkillView> = {}): SkillView => ({
      name, description: null, slot, installed: true, uses: 0, errors: 0, firstSeen: NOW - 9000, lastUsedAt: null, running: 0, ...extra,
    });
    const st = storeWith({
      skills: [
        sk('zebra', 0),
        sk('ágil', 1),
        sk('pdf', 2, { uses: 3, lastUsedAt: NOW - 2 * 60_000 }),
        sk('plug', 3, { installed: false, uses: 1, errors: 1, lastUsedAt: NOW - 10_000, running: 1 }),
      ],
    });
    const rows = skillRows(st, NOW);
    expect(rows.map((r) => r.name)).toEqual(['plug', 'pdf', 'ágil', 'zebra']);
    expect(rows[0]!.sub).toBe('1 uso · último há 10 s');
    expect(rows[1]!.sub).toBe('3 usos · último há 2 min');
    expect(rows[2]!.sub).toBe('instalada · nunca usada');
    expect(rows[0]!.installed).toBe(false);
    expect(rows[0]!.errors).toBe(1);
    expect(skillRows(storeWith({}), NOW)).toEqual([]);
    expect(skillTooltip(st, 'pdf', NOW)).toMatchObject({ origin: 'Instalada em ~/.claude/skills', uses: '3', lastUse: 'há 2 min', running: false });
    expect(skillTooltip(st, 'plug', NOW)).toMatchObject({ origin: 'Não instalada (skill de plugin ou de projeto)', errors: '1', running: true });
    expect(skillTooltip(st, 'zebra', NOW)!.lastUse).toBe('nunca usada');
    expect(skillTooltip(st, 'sumiu', NOW)).toBeNull();
  });

  it('sessionRows: ativas primeiro, ociosa pelo limite, encerrada; filtro de projeto', () => {
    const st = storeWith({
      sessions: [
        session('fim', { endedAt: NOW - 1000, lastEventAt: NOW - 1000 }),
        session('velha', { lastEventAt: NOW - 60_000 }),
        session('viva', { lastEventAt: NOW - 1000 }),
        session('outra', { project: 'beta', lastEventAt: NOW }),
      ],
      tasks: [task('t1', 'x', { sessionId: 'viva' })],
    });
    const rows = sessionRows(st, NOW);
    expect(rows.map((r) => [r.id, r.state])).toEqual([
      ['outra', 'ativa'],
      ['viva', 'ativa'],
      ['velha', 'ociosa'],
      ['fim', 'encerrada'],
    ]);
    expect(rows.find((r) => r.id === 'viva')!.runningTasks).toBe(1);
    expect(openSessions(st, NOW)).toBe(2);
    st.setProjectFilter('alfa');
    expect(sessionRows(st, NOW).map((r) => r.id)).toEqual(['viva', 'velha', 'fim']);
  });

  it('projectOptions: "Todos" primeiro, com tarefas em execução por projeto', () => {
    const st = storeWith({
      projects: ['alfa', 'beta'],
      tasks: [task('t1', 'x'), task('t2', 'x'), task('t3', 'x', { project: 'beta', status: 'completed' })],
    });
    expect(projectOptions(st)).toEqual([
      { value: null, label: 'Todos os projetos', running: 2 },
      { value: 'alfa', label: 'alfa', running: 2 },
      { value: 'beta', label: 'beta', running: 0 },
    ]);
  });

  it('historyRows: só terminadas, mais recentes primeiro, com filtro e limite', () => {
    const st = storeWith({
      tasks: [
        task('rodando', 'x'),
        task('h1', 'x', { status: 'completed', endedAt: NOW - 3000 }),
        task('h2', 'x', { status: 'error', endedAt: NOW - 1000 }),
        task('h3', 'x', { status: 'interrupted', endedAt: NOW - 2000, project: 'beta' }),
      ],
    });
    expect(historyRows(st).map((t) => t.id)).toEqual(['h2', 'h3', 'h1']);
    expect(historyRows(st, 1).map((t) => t.id)).toEqual(['h2']);
    st.setProjectFilter('beta');
    expect(historyRows(st).map((t) => t.id)).toEqual(['h3']);
  });

  it('feedRows: mais novos primeiro, filtrados, limitados', () => {
    const evs = [feed({ project: 'alfa' }), feed({ project: 'beta' }), feed({ project: 'alfa' })];
    const st = storeWith({ feed: evs });
    expect(feedRows(st).map((e) => e.uid)).toEqual([evs[2]!.uid, evs[1]!.uid, evs[0]!.uid]);
    expect(feedRows(st, 1)).toHaveLength(1);
    st.setProjectFilter('beta');
    expect(feedRows(st).map((e) => e.uid)).toEqual([evs[1]!.uid]);
  });
});

describe('Store: filtro e config', () => {
  it('filtro de projeto emite evento e filtra runningTasks', () => {
    const st = storeWith({ tasks: [task('a', 'x', { project: 'alfa' }), task('b', 'x', { project: 'beta' })] });
    const events: StoreEvent[] = [];
    st.subscribe((e) => events.push(e));
    expect(st.runningTasks('x').map((t) => t.id)).toEqual(['a', 'b']);
    st.setProjectFilter('beta');
    st.setProjectFilter('beta'); // repetido não emite
    expect(events).toEqual([{ type: 'filter', project: 'beta' }]);
    expect(st.runningTasks('x').map((t) => t.id)).toEqual(['b']);
    expect(st.runningTasks('x', null).map((t) => t.id)).toEqual(['a', 'b']);
  });

  it('mensagem config troca os ajustes e avisa se não foi persistida', () => {
    const st = storeWith({});
    const events: StoreEvent[] = [];
    st.subscribe((e) => events.push(e));
    st.apply({ type: 'config', persisted: false, config: { idleAfterMs: 120_000, errorFlashMs: 4000, strict: true, maxMoonsPerPlanet: 8 } }, NOW);
    expect(st.config.strict).toBe(true);
    expect(st.config.idleAfterMs).toBe(120_000);
    expect(events).toEqual([{ type: 'config', persisted: false }]);
  });
});

describe('prefs', () => {
  it('valida campo a campo e cai no padrão com lixo', () => {
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(parsePrefs('x')).toEqual(DEFAULT_PREFS);
    expect(parsePrefs({ quality: 'ultra', labels: 'sim', panel: 'outro', navOpen: 'sim', project: '' })).toEqual(DEFAULT_PREFS);
    expect(parsePrefs({ quality: 'baixa', labels: false, panel: 'skills', project: 'alfa', navOpen: true, feedOpen: false })).toEqual({
      quality: 'baixa', labels: false, panel: 'skills', project: 'alfa', navOpen: true, feedOpen: false,
    });
  });

  it('o menu começa fechado; preferências da barra lateral antiga não abrem nada', () => {
    expect(DEFAULT_PREFS).toMatchObject({ navOpen: false, panel: null });
    // quem salvou com a barra antiga (sidebarOpen e tab) mantém qualidade, nomes e projeto, mas o menu abre fechado
    expect(parsePrefs({ quality: 'media', sidebarOpen: true, tab: 'ajustes', project: 'alfa' })).toEqual({ ...DEFAULT_PREFS, quality: 'media', project: 'alfa' });
    // painel sem menu aberto não existe
    expect(parsePrefs({ navOpen: false, panel: 'agentes' }).panel).toBeNull();
    expect(parsePrefs({ navOpen: true, panel: 'agentes' })).toMatchObject({ navOpen: true, panel: 'agentes' });
  });

  it('salva e carrega; JSON corrompido ou storage quebrado não lançam', () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    savePrefs({ ...DEFAULT_PREFS, quality: 'media', project: 'beta' }, storage);
    expect(loadPrefs(storage)).toMatchObject({ quality: 'media', project: 'beta' });
    mem.set([...mem.keys()][0]!, '{quebrado');
    expect(loadPrefs(storage)).toEqual(DEFAULT_PREFS);
    const broken = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
    expect(loadPrefs(broken)).toEqual(DEFAULT_PREFS);
    expect(() => savePrefs(DEFAULT_PREFS, broken)).not.toThrow();
    expect(loadPrefs(null)).toEqual(DEFAULT_PREFS);
  });
});

describe('sessionTooltip e headerStatus', () => {
  it('sessão ativa, ociosa e sumida', () => {
    const st = storeWith({ sessions: [session('A', { lastEventAt: NOW - 5000 }), session('B', { lastEventAt: NOW - 120_000 })] });
    const a = sessionTooltip(st, 'A', NOW);
    // só o tempo: os rótulos "Começou" e "Último evento" são do tooltip (grade de duas colunas)
    expect(a).toMatchObject({ title: 'Sessão do Claude Code', project: 'alfa', state: 'ativa', started: 'há 1 min', lastEvent: 'há 5 s' });
    expect(sessionTooltip(storeWith({ sessions: [session('N', { lastEventAt: NOW - 1000 })] }), 'N', NOW)?.lastEvent).toBe('agora');
    expect(sessionTooltip(st, 'B', NOW)?.state).toBe('ociosa');
    expect(sessionTooltip(st, 'X', NOW)).toBeNull();
    const enc = storeWith({ sessions: [session('E', { endedAt: NOW - 1000 })] });
    expect(sessionTooltip(enc, 'E', NOW)).toBeNull();
  });

  it('headerStatus só mostra dados reais', () => {
    const st = storeWith({ eventsPerMin: 12 });
    st.setConnection('live');
    expect(headerStatus(st)).toBe('ao vivo · 12 eventos/min');
    st.setConnection('reconnecting');
    expect(headerStatus(st)).toBe('reconectando…');
  });
});

describe('barra de controles', () => {
  it('botões chamam a cena e a pausa; pausedChanged atualiza o botão', async () => {
    // caminho em variável: o tsc do Node (sem lib dom) não segue o import; o Vitest resolve em tempo de execução
    const controlsPath = '../src/web/hud/controls.ts';
    const { createControls } = (await import(/* @vite-ignore */ controlsPath)) as { createControls: (o: never) => { el: unknown; setPaused(p: boolean): void } };
    // DOM mínimo (o ambiente de teste é node): só o que a barra usa
    class FakeEl {
      attrs = new Map<string, string>();
      kids: FakeEl[] = [];
      listeners = new Map<string, Array<(e: unknown) => void>>();
      className = '';
      title = '';
      hidden = false;
      tag: string;
      constructor(tag: string) { this.tag = tag; }
      setAttribute(k: string, v: string) { this.attrs.set(k, v); }
      getAttribute(k: string) { return this.attrs.get(k) ?? null; }
      append(...n: FakeEl[]) { this.kids.push(...n); }
      replaceChildren(...n: FakeEl[]) { this.kids = n; }
      addEventListener(t: string, f: (e: unknown) => void) { this.listeners.set(t, [...(this.listeners.get(t) ?? []), f]); }
      click() { for (const f of this.listeners.get('click') ?? []) f({}); }
      focus() {}
      remove() {}
      set textContent(_v: string) { this.kids = []; }
      querySelector(sel: string): FakeEl | null {
        const m = /\[(\S+)="(.+)"\]/.exec(sel);
        const walk = (e: FakeEl): FakeEl | null => {
          if (m && e.attrs.get(m[1] as string) === m[2]) return e;
          for (const k of e.kids) { const r = walk(k); if (r) return r; }
          return null;
        };
        for (const k of this.kids) { const r = walk(k); if (r) return r; }
        return null;
      }
    }
    const doc = {
      createElement: (t: string) => new FakeEl(t),
      createElementNS: (_n: string, t: string) => new FakeEl(t),
      documentElement: new FakeEl('html'),
      fullscreenElement: null,
      fullscreenEnabled: true,
      addEventListener() {},
      removeEventListener() {},
      activeElement: null,
    };
    (doc.documentElement as unknown as { requestFullscreen: () => Promise<void> }).requestFullscreen = async () => {};
    vi.stubGlobal('document', doc);
    let paused = false;
    const calls: string[] = [];
    const opts = {
      scene: { overview: () => calls.push('overview'), zoomBy: (f: number) => calls.push(`zoom ${f}`) },
      setPaused: (p: boolean) => { paused = p; calls.push(`pause ${p}`); },
      isPaused: () => paused,
    } as never;
    const c = createControls(opts);
    const btn = (n: string) => (c.el as unknown as FakeEl).querySelector(`[data-ctl="${n}"]`) as FakeEl;
    btn('afastar').click();
    btn('aproximar').click();
    btn('visao-geral').click();
    btn('pausar').click();
    expect(calls).toEqual(['zoom 1.25', 'zoom 0.8', 'overview', 'pause true']);
    expect(btn('pausar').getAttribute('aria-pressed')).toBe('false'); // só muda quando main avisa
    c.setPaused(true);
    expect(btn('pausar').getAttribute('aria-pressed')).toBe('true');
    expect(btn('pausar').getAttribute('aria-label')).toContain('Retomar');
    c.setPaused(false);
    expect(btn('pausar').getAttribute('aria-label')).toContain('Pausar');
    vi.unstubAllGlobals();
  });
});
