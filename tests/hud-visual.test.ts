// HUD 3: nomes amigáveis, resumo em linguagem natural, ordem da lista, modelo do feed e textos do Histórico (puro, sem DOM).
import { describe, expect, it } from 'vitest';
import type { AgentView, FeedEvent, ServerMessage, SessionView, Snapshot } from '../src/shared/protocol.ts';
import { feedMarks, hiddenStarts } from '../src/web/hud/feed-model.ts';
import { agentSummary, describeEvent, feedActor, formatClockShort, historyLabels } from '../src/web/hud/format.ts';
import { mcpServerLabel, parseMcpTool, pluralize, summaryText, toolLabel } from '../src/web/hud/friendly.ts';
import { agentRows, hudSummary, isWorking, orderAgentRows } from '../src/web/hud/selectors.ts';
import { Store } from '../src/web/state/store.ts';

const NOW = 9_000_000;

function agent(name: string, slot: number, extra: Partial<AgentView> = {}): AgentView {
  return {
    name, model: 'sonnet', modelSource: 'input', description: null, seed: slot + 1, orbitSlot: slot, firstSeen: NOW - 1000, lastSeen: NOW,
    lastErrorAt: null, totalTasks: 6, totalErrors: 0, running: 0, lastEventAt: NOW - 600_000, ...extra,
  };
}

function session(id: string, extra: Partial<SessionView> = {}): SessionView {
  return { id, project: 'alfa', model: null, startedAt: NOW - 600_000, endedAt: null, endReason: null, lastEventAt: NOW - 120_000, ...extra };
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

let n = 0;
function ev(extra: Partial<FeedEvent> = {}): FeedEvent {
  n++;
  return {
    uid: `v${n}`, ts: NOW + n * 1000, receivedAt: NOW + n * 1000, sessionId: 'S1', project: 'alfa', agent: null, taskId: null,
    kind: 'tool_start', tool: 'Read', skill: null, target: 'src/a.ts', detail: null, status: null, durationMs: null, ...extra,
  };
}

describe('toolLabel', () => {
  it('ferramentas nativas em português curto', () => {
    expect(toolLabel('Read')).toBe('Leitura');
    expect(toolLabel('Edit')).toBe('Edição');
    expect(toolLabel('MultiEdit')).toBe('Edição');
    expect(toolLabel('Write')).toBe('Escrita');
    expect(toolLabel('Bash')).toBe('Terminal');
    expect(toolLabel('Grep')).toBe('Busca no código');
    expect(toolLabel('Glob')).toBe('Busca de arquivos');
    expect(toolLabel('WebFetch')).toBe('Página web');
    expect(toolLabel('Task')).toBe('Subagente');
  });

  it('MCP vira "Servidor · ferramenta" legível', () => {
    expect(toolLabel('mcp__Claude_Browser__computer')).toBe('Navegador · computer');
    expect(toolLabel('mcp__ccd_turn__update_plan')).toBe('Ccd turn · update plan');
    expect(toolLabel('mcp__X__y')).toBe('X · y');
    expect(toolLabel('mcp__claude-in-chrome__navigate')).toBe('Chrome · navigate');
    expect(toolLabel('mcp__computer-use__left_click')).toBe('Computador · left click');
    expect(toolLabel('mcp__Blender__execute_blender_code')).toBe('Blender · execute blender code');
    expect(toolLabel('mcp__srv__getPageText')).toBe('Srv · get page text');
  });

  it('servidor de plugin perde o prefixo e a repetição', () => {
    expect(mcpServerLabel('plugin_github_github')).toBe('Github');
    expect(mcpServerLabel('plugin_figma_desktop')).toBe('Figma desktop');
    expect(mcpServerLabel('claude_artifacts')).toBe('Artifacts');
  });

  it('parseMcpTool: só nomes mcp__a__b; o resto de "__" fica na ferramenta', () => {
    expect(parseMcpTool('mcp__a__b__c')).toEqual({ server: 'a', name: 'b__c' });
    expect(parseMcpTool('Read')).toBeNull();
    expect(parseMcpTool('mcp__so_servidor')).toBeNull();
  });

  it('skill, nulo e nome desconhecido (nunca inventa)', () => {
    expect(toolLabel('Skill', 'pdf')).toBe('Skill · pdf');
    expect(toolLabel('Skill', null)).toBe('Skill');
    expect(toolLabel(null)).toBe('Ferramenta');
    expect(toolLabel(undefined)).toBe('Ferramenta');
    expect(toolLabel('FerramentaNova')).toBe('FerramentaNova');
  });
});

describe('summaryText e hudSummary', () => {
  it('frases e plural', () => {
    expect(pluralize(1, 'sessão', 'sessões')).toBe('1 sessão');
    expect(summaryText({ working: 0, mainActive: false, open: 0 })).toBe('Tudo calmo');
    expect(summaryText({ working: 0, mainActive: false, open: 1 })).toBe('Tudo calmo · 1 sessão aberta');
    expect(summaryText({ working: 1, mainActive: false, open: 0 })).toBe('1 agente trabalhando');
    expect(summaryText({ working: 2, mainActive: true, open: 3 })).toBe('2 agentes trabalhando · 3 sessões abertas');
    expect(summaryText({ working: 0, mainActive: true, open: 2 })).toBe('Claude trabalhando · 2 sessões abertas');
  });

  it('sem dados, sem conexão e sem inventar nada', () => {
    const empty = storeWith({});
    expect(hudSummary(empty, NOW)).toBe('Tudo calmo');
    expect(hudSummary(new Store(), NOW)).toBe('Conectando…');
    const re = storeWith({});
    re.setConnection('reconnecting');
    expect(hudSummary(re, NOW)).toBe('Reconectando…');
  });

  it('conta agentes com tarefa em execução e sessões abertas (dados reais)', () => {
    const st = storeWith({
      agents: [agent('a', 0, { running: 1, lastEventAt: NOW - 1000 }), agent('b', 1, { running: 2, lastEventAt: NOW - 500 }), agent('c', 2)],
      sessions: [session('s1', { lastEventAt: NOW - 1000 }), session('s2'), session('s3', { endedAt: NOW - 10 })],
    });
    expect(hudSummary(st, NOW)).toBe('2 agentes trabalhando · 2 sessões abertas');
    st.setProjectFilter('beta'); // outro projeto: as sessões somem, os planetas continuam
    expect(hudSummary(st, NOW)).toBe('2 agentes trabalhando');
  });

  it('só o agente principal em atividade', () => {
    const st = storeWith({ sessions: [session('s1', { lastEventAt: NOW - 1000 })] });
    expect(hudSummary(st, NOW)).toBe('Claude trabalhando · 1 sessão aberta');
  });

  it('sessão aberta há mais de 30 min sem evento não conta', () => {
    const st = storeWith({ sessions: [session('velha', { lastEventAt: NOW - 31 * 60_000 })] });
    expect(hudSummary(st, NOW)).toBe('Tudo calmo');
  });
});

describe('orderAgentRows e agentSummary', () => {
  it('quem trabalha vem primeiro, e a ordem das órbitas se mantém em cada grupo', () => {
    const st = storeWith({
      agents: [
        agent('ocioso1', 0),
        agent('ativo1', 1, { running: 1, lastEventAt: NOW - 100 }),
        agent('ocioso2', 2),
        agent('ativo2', 3, { running: 3, lastEventAt: NOW - 100 }),
        agent('erro', 4, { lastErrorAt: NOW - 500, lastEventAt: NOW - 500 }),
      ],
    });
    const rows = orderAgentRows(agentRows(st, NOW));
    expect(rows.map((r) => r.name)).toEqual(['ativo1', 'ativo2', 'erro', 'ocioso1', 'ocioso2']);
    // o atalho continua sendo a posição da órbita, não a da lista
    expect(rows.find((r) => r.name === 'ativo2')!.key).toBe(4);
    expect(isWorking('idle')).toBe(false);
    expect(isWorking('multi')).toBe(true);
  });

  it('lista vazia fica vazia e não altera a entrada', () => {
    expect(orderAgentRows([])).toEqual([]);
    const input = [{ status: 'idle' as const }, { status: 'active' as const }];
    orderAgentRows(input);
    expect(input[0]!.status).toBe('idle');
  });

  it('agentSummary: contagens e erros só como texto da dica', () => {
    expect(agentSummary({ name: 'hud', status: 'idle', model: 'sonnet', running: 0, totalTasks: 6, totalErrors: 0 })).toBe('hud: ocioso · Sonnet · 0 em execução · 6 tarefas no total');
    expect(agentSummary({ name: 'hud', status: 'active', model: null, running: 2, totalTasks: 1, totalErrors: 1 })).toBe('hud: ativo · modelo desconhecido · 2 em execução · 1 tarefa no total · 1 erro');
  });
});

describe('feed: início e fim da mesma chamada', () => {
  it('esconde o começo quando o fim chega (mesmo ator, ferramenta e alvo)', () => {
    const s = ev({ kind: 'tool_start' });
    const e = ev({ kind: 'tool_end' });
    expect([...hiddenStarts([e, s])]).toEqual([s.uid]);
  });

  it('começo sem fim continua visível; fim sem começo também', () => {
    const s = ev({ kind: 'tool_start' });
    expect(hiddenStarts([s]).size).toBe(0);
    expect(hiddenStarts([ev({ kind: 'tool_end' })]).size).toBe(0);
  });

  it('o fim pode trazer menos campos (sem alvo): ainda pareia', () => {
    const s = ev({ kind: 'tool_start', target: 'src/a.ts', taskId: 'T1' });
    const e = ev({ kind: 'tool_end', target: null, taskId: null });
    expect(hiddenStarts([e, s]).has(s.uid)).toBe(true);
  });

  it('erro também fecha a chamada', () => {
    const s = ev({ kind: 'tool_start', tool: 'Bash', target: null });
    const e = ev({ kind: 'tool_error', tool: 'Bash', target: null, status: 'error' });
    expect(hiddenStarts([e, s]).has(s.uid)).toBe(true);
  });

  it('não mistura atores, ferramentas, sessões nem alvos diferentes', () => {
    const base = ev({ kind: 'tool_start' });
    for (const other of [{ agent: 'Explore' }, { tool: 'Edit' }, { sessionId: 'S2' }, { target: 'src/b.ts' }]) {
      const e = ev({ kind: 'tool_end', ...other });
      expect(hiddenStarts([e, base]).size).toBe(0);
    }
  });

  it('chamadas paralelas do mesmo tipo: cada fim fecha um começo, na ordem', () => {
    const a1 = ev({ kind: 'tool_start' });
    const a2 = ev({ kind: 'tool_start' });
    const e1 = ev({ kind: 'tool_end' });
    const e2 = ev({ kind: 'tool_end' });
    const hidden = hiddenStarts([e2, e1, a2, a1]);
    expect(hidden.size).toBe(2);
    // uma chamada repetida depois da primeira: o segundo fim não fecha o começo antigo já fechado
    const b1 = ev({ kind: 'tool_start' });
    const b2 = ev({ kind: 'tool_end' });
    const c1 = ev({ kind: 'tool_start' });
    expect([...hiddenStarts([c1, b2, b1])]).toEqual([b1.uid]);
  });

  it('subagent_start e subagent_stop nunca somem', () => {
    const s = ev({ kind: 'subagent_start', agent: 'hud' });
    const e = ev({ kind: 'subagent_stop', agent: 'hud' });
    expect(hiddenStarts([e, s]).size).toBe(0);
  });
});

describe('feed: uma linha por ação, hora só quando o minuto muda', () => {
  it('não há marca de cabeçalho de ator: trocar de ator não muda nada na marcação', () => {
    const list = [ev({ agent: null }), ev({ agent: null }), ev({ agent: 'hud' }), ev({ agent: 'hud' }), ev({ agent: null })];
    for (const m of feedMarks(list)) expect(Object.keys(m)).toEqual(['showTime']);
  });

  it('a hora aparece na primeira linha e quando o minuto muda (trocar de ator não repete a hora)', () => {
    const t0 = new Date(2026, 11, 4, 10, 0, 5).getTime();
    const mk = (offsetSec: number, agentName: string | null) => ev({ ts: t0 + offsetSec * 1000, agent: agentName });
    // mais novo primeiro: 10:01:10, 10:01:05, 10:00:50 (mesmo ator), depois outro ator às 10:00:40
    const list = [mk(65, null), mk(60, null), mk(45, null), mk(35, 'hud')];
    expect(feedMarks(list).map((m) => m.showTime)).toEqual([true, false, true, false]);
  });

  it('lista vazia e uma linha só', () => {
    expect(feedMarks([])).toEqual([]);
    expect(feedMarks([ev()])).toEqual([{ showTime: true }]);
  });

  it('feedActor: subagente com o próprio nome; sem agente, o principal com nome curto e completo', () => {
    expect(feedActor(ev({ agent: 'sim-coder' }))).toEqual({ name: 'sim-coder', short: 'sim-coder', main: false });
    expect(feedActor(ev({ agent: null }))).toEqual({ name: 'Agente principal', short: 'Principal', main: true });
  });

  it('formatClockShort: HH:MM com zero à esquerda', () => {
    expect(formatClockShort(new Date(2026, 11, 4, 9, 5, 59).getTime())).toBe('09:05');
  });
});

describe('historyLabels: linha do Histórico', () => {
  const task = (extra: Partial<Parameters<typeof historyLabels>[0]> = {}): Parameters<typeof historyLabels>[0] => ({
    agent: 'sim-coder', project: 'alfa', description: 'Escrever os testes', status: 'completed', durationMs: 15_000, endedAt: NOW - 15_000, lastEventAt: NOW - 15_000, ...extra,
  });

  it('título é a descrição; embaixo, há Y · levou X · agente · projeto', () => {
    const l = historyLabels(task(), NOW);
    expect(l.title).toBe('Escrever os testes');
    expect(l.sub).toBe('há 15 s · levou 15 s · sim-coder · alfa');
  });

  it('sem descrição, o título cai para o agente e ele não se repete embaixo', () => {
    for (const description of [null, '', '   ']) {
      const l = historyLabels(task({ description }), NOW);
      expect(l.title).toBe('sim-coder');
      expect(l.sub).toBe('há 15 s · levou 15 s · alfa');
    }
  });

  it('nada é inventado: sem duração não há "levou" e sem projeto diz "projeto desconhecido"', () => {
    expect(historyLabels(task({ durationMs: null, project: null }), NOW).sub).toBe('há 15 s · sim-coder · projeto desconhecido');
    expect(historyLabels(task({ endedAt: null, lastEventAt: NOW - 120_000 }), NOW).sub).toContain('há 2 min');
  });

  it('a situação ("concluída", "erro", "interrompida") fica no texto para leitores de tela', () => {
    expect(historyLabels(task(), NOW).aria).toBe('Escrever os testes. concluída. há 15 s, levou 15 s, sim-coder, alfa');
    expect(historyLabels(task({ status: 'error' }), NOW).aria).toContain('. erro. ');
    expect(historyLabels(task({ status: 'interrupted', description: null }), NOW).aria).toBe('sim-coder. interrompida. há 15 s, levou 15 s, alfa');
  });
});

describe('describeEvent: privacidade e estado em texto', () => {
  it('só mostra alvo e descrição que o evento já traz; modo estrito (nulos) não vira texto', () => {
    expect(describeEvent(ev({ kind: 'tool_start', target: null })).detail).toBeNull();
    expect(describeEvent(ev({ kind: 'tool_start', detail: 'texto livre do Claude' })).detail).toBe('src/a.ts');
    expect(describeEvent(ev({ kind: 'subagent_stop', agent: 'hud', detail: null })).detail).toBeNull();
  });

  it('erro nunca depende só da cor: tem aviso em texto; sucesso tem estado para leitor de tela', () => {
    expect(describeEvent(ev({ kind: 'tool_error', status: 'error' })).flag).toBe('falhou');
    expect(describeEvent(ev({ kind: 'tool_error', status: 'interrupted' })).flag).toBe('interrompida');
    expect(describeEvent(ev({ kind: 'tool_end' })).state).toBe('concluída');
    expect(describeEvent(ev({ kind: 'tool_start' })).state).toBeNull();
  });
});
