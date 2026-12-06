// Descrição de agentes e skills no HUD: clicar na linha abre o bloco logo abaixo, um aberto por vez, avisos de
// "sem descrição" e persistência quando a lista se atualiza. Regras puras e painéis com o DOM falso (sem jsdom).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentView, CatalogEntry, ServerMessage, SkillView, Snapshot } from '../src/shared/protocol.ts';
import {
  agentDescriptionView,
  NO_DESCRIPTION,
  NO_DESCRIPTION_AGENT_FILE,
  NO_DESCRIPTION_SKILL_OTHER,
  skillDescriptionView,
  tooltipDescription,
  TOOLTIP_DESCRIPTION_MAX,
} from '../src/web/hud/selectors.ts';
import { Store } from '../src/web/state/store.ts';
import { FakeElement, installFakeDom, type FakeDomHandle } from './fake-dom.ts';

const NOW = 9_000_000;

function agent(name: string, slot: number, extra: Partial<AgentView> = {}): AgentView {
  return {
    name, model: 'sonnet', modelSource: 'input', description: null, seed: slot + 1, orbitSlot: slot, firstSeen: NOW - 1000, lastSeen: NOW - 120_000,
    lastErrorAt: null, totalTasks: 3, totalErrors: 0, running: 0, lastEventAt: NOW - 120_000, ...extra,
  };
}
const cat = (name: string, beltSlot: number, description: string | null = null): CatalogEntry => ({ name, model: 'haiku', description, seed: beltSlot + 1, beltSlot });
const skill = (name: string, slot: number, extra: Partial<SkillView> = {}): SkillView => ({
  name, description: null, slot, installed: true, uses: 2, errors: 0, firstSeen: NOW - 9000, lastUsedAt: NOW - 60_000, running: 0, ...extra,
});

function storeWith(s: Partial<Snapshot> = {}): Store {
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
const send = (st: Store, msg: unknown): void => st.apply(msg as ServerMessage, NOW);

describe('regras puras da descrição', () => {
  it('agente: o texto do planeta vale; sem ele, o do catálogo; vazio ou só espaços não conta', () => {
    const st = storeWith({
      agents: [agent('revisor', 0, { description: 'Revisa mudanças.' }), agent('vazio', 1, { description: '   ' }), agent('so-catalogo', 2)],
      catalog: [cat('revisor', 0, 'Texto do catálogo'), cat('vazio', 1), cat('so-catalogo', 2, 'Vem do catálogo')],
    });
    expect(agentDescriptionView(st, 'revisor')).toEqual({ text: 'Revisa mudanças.', empty: false });
    expect(agentDescriptionView(st, 'so-catalogo')).toEqual({ text: 'Vem do catálogo', empty: false });
    expect(agentDescriptionView(st, 'vazio')).toEqual({ text: NO_DESCRIPTION_AGENT_FILE, empty: true });
  });

  it('agente sem descrição: o conselho do arquivo só vale para quem está em ~/.claude/agents', () => {
    const st = storeWith({ agents: [agent('embutido', 0), agent('instalado', 1)], catalog: [cat('instalado', 0), cat('nunca-rodou', 1)] });
    expect(agentDescriptionView(st, 'embutido')).toEqual({ text: 'Sem descrição.', empty: true });
    expect(agentDescriptionView(st, 'instalado').text).toBe('Sem descrição. Adicione `description:` no arquivo do agente.');
    expect(agentDescriptionView(st, 'nunca-rodou').text).toBe(NO_DESCRIPTION_AGENT_FILE);
    expect(agentDescriptionView(st, 'sumiu')).toEqual({ text: NO_DESCRIPTION, empty: true });
  });

  it('skill sem descrição: instalada diz só "Sem descrição."; de plugin ou projeto explica a origem', () => {
    expect(skillDescriptionView(skill('a', 0, { description: 'Lê PDFs.' }))).toEqual({ text: 'Lê PDFs.', empty: false });
    expect(skillDescriptionView(skill('b', 1))).toEqual({ text: 'Sem descrição.', empty: true });
    expect(skillDescriptionView(skill('c', 2, { installed: false }))).toEqual({ text: 'Sem descrição (skill de plugin ou de projeto).', empty: true });
    expect(NO_DESCRIPTION_SKILL_OTHER).toBe('Sem descrição (skill de plugin ou de projeto).');
  });

  it('dica da cena: corta em ~120 caracteres numa palavra inteira e some quando não há texto', () => {
    expect(tooltipDescription({ text: 'Sem descrição.', empty: true })).toBeNull();
    expect(tooltipDescription({ text: 'Curta e boa.', empty: false })).toBe('Curta e boa.');
    const longa = 'palavra '.repeat(60).trim(); // 479 caracteres
    const t = tooltipDescription({ text: longa, empty: false }) as string;
    expect(t.length).toBeLessThanOrEqual(TOOLTIP_DESCRIPTION_MAX);
    expect(t.endsWith('…')).toBe(true);
    expect(t.slice(0, -1).split(' ').every((w) => w === 'palavra')).toBe(true); // nenhuma palavra cortada ao meio
    const exata = 'x'.repeat(TOOLTIP_DESCRIPTION_MAX);
    expect(tooltipDescription({ text: exata, empty: false })).toBe(exata);
    // sem espaços: corta seco e não deixa meio emoji (par substituto) na ponta
    const emoji = `${'a'.repeat(TOOLTIP_DESCRIPTION_MAX - 2)}😀😀😀`;
    const e = tooltipDescription({ text: emoji, empty: false }) as string;
    expect(e.length).toBeLessThanOrEqual(TOOLTIP_DESCRIPTION_MAX);
    expect(e).toBe(`${'a'.repeat(TOOLTIP_DESCRIPTION_MAX - 2)}…`);
  });
});

type PanelApi = { el: FakeElement; render(now: number): void };
type PanelsModule = {
  createAgentsPanel(store: Store, scene: unknown): PanelApi;
  createSkillsPanel(store: Store, scene: unknown): PanelApi;
};
type TooltipApi = { el: FakeElement; hover(target: unknown, x: number, y: number): void; dispose(): void };

describe('painéis com descrição (DOM falso)', () => {
  let dom: FakeDomHandle;
  let mod: PanelsModule;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    dom = installFakeDom();
    // caminho em variável: o tsc dos testes não segue o import para dentro de src/web (precisa da lib dom)
    const path = '../src/web/hud/panels.ts';
    mod = (await import(/* @vite-ignore */ path)) as PanelsModule;
  });
  afterEach(() => {
    dom.restore();
    vi.useRealTimers();
  });

  function scene(): { focusAgent: ReturnType<typeof vi.fn>; focusSkill: ReturnType<typeof vi.fn> } {
    return { focusAgent: vi.fn(), focusSkill: vi.fn() };
  }
  const rowOf = (p: PanelApi, name: string): FakeElement => {
    const r = p.el.querySelectorAll('.hud-row').find((b) => b.getAttribute('data-key') === name);
    if (!r) throw new Error(`sem linha para ${name}`);
    return r;
  };
  const blocks = (p: PanelApi): FakeElement[] => p.el.querySelectorAll('.desc-block');
  /** Nomes das linhas com a descrição aberta. */
  const openNames = (p: PanelApi): string[] => p.el.querySelectorAll('.hud-row').filter((b) => b.getAttribute('aria-expanded') === 'true').map((b) => b.getAttribute('data-key') as string);

  function agentsPanel(s: Partial<Snapshot>, st: Store = storeWith(s)): { p: PanelApi; st: Store; sc: ReturnType<typeof scene> } {
    const sc = scene();
    const p = mod.createAgentsPanel(st, sc);
    p.render(NOW);
    return { p, st, sc };
  }

  describe('painel Agentes', () => {
    const base = (): Partial<Snapshot> => ({
      agents: [agent('coder', 0, { description: 'Escreve e altera código.' }), agent('tester', 1, { description: 'Roda os testes.' })],
      catalog: [cat('coder', 0, 'Escreve e altera código.'), cat('tester', 1, 'Roda os testes.'), cat('docs', 2, 'Escreve a documentação.')],
    });

    it('começa tudo fechado: aria-expanded false, aria-controls na linha e nenhum bloco no DOM', () => {
      const { p } = agentsPanel(base());
      expect(blocks(p)).toHaveLength(0);
      for (const name of ['coder', 'tester', 'docs']) {
        expect(rowOf(p, name).tagName).toBe('BUTTON');
        expect(rowOf(p, name).getAttribute('aria-expanded')).toBe('false');
        expect(rowOf(p, name).getAttribute('aria-controls')).toBeTruthy();
        expect(rowOf(p, name).classList.contains('is-open')).toBe(false);
      }
    });

    it('clicar abre o bloco logo abaixo da linha, voa até o planeta e clicar de novo fecha', () => {
      const { p, sc } = agentsPanel(base());
      rowOf(p, 'coder').click();
      expect(sc.focusAgent).toHaveBeenCalledWith('coder');
      const row = rowOf(p, 'coder'); // a lista se refaz: pega a linha nova
      expect(row.getAttribute('aria-expanded')).toBe('true');
      expect(row.classList.contains('is-open')).toBe(true);
      const [block] = blocks(p);
      expect(blocks(p)).toHaveLength(1);
      // o bloco é o irmão seguinte da linha, e o aria-controls aponta para ele
      const item = row.parent as FakeElement;
      expect(item.children[0]).toBe(row);
      expect(item.children[1]).toBe(block);
      expect(block!.getAttribute('id')).toBe(row.getAttribute('aria-controls'));
      expect(block!.textContent).toBe('Escreve e altera código.');
      expect(block!.querySelector('.desc-text')?.classList.contains('is-empty')).toBe(false);
      rowOf(p, 'coder').click();
      expect(sc.focusAgent).toHaveBeenCalledTimes(2); // o voo continua em todo clique
      expect(blocks(p)).toHaveLength(0);
      expect(rowOf(p, 'coder').getAttribute('aria-expanded')).toBe('false');
    });

    it('um aberto por vez, também entre os planetas e os "Disponíveis — nunca usados"', () => {
      const { p, sc } = agentsPanel(base());
      rowOf(p, 'coder').click();
      rowOf(p, 'tester').click();
      expect(openNames(p)).toEqual(['tester']);
      expect(blocks(p)).toHaveLength(1);
      expect(blocks(p)[0]!.textContent).toBe('Roda os testes.');
      // agora o do cinturão: fecha o planeta
      rowOf(p, 'docs').click();
      expect(sc.focusAgent).toHaveBeenLastCalledWith('docs');
      expect(openNames(p)).toEqual(['docs']);
      expect(blocks(p)).toHaveLength(1);
      expect(blocks(p)[0]!.textContent).toBe('Escreve a documentação.');
      const belt = p.el.querySelector('#belt-list') as FakeElement;
      expect(belt.querySelectorAll('.desc-block')).toHaveLength(1);
      // clicar no aberto do cinturão fecha
      rowOf(p, 'docs').click();
      expect(openNames(p)).toEqual([]);
      expect(blocks(p)).toHaveLength(0);
    });

    it('os ids dos blocos nunca se repetem entre as listas e as linhas apontam cada uma para o seu', () => {
      const { p } = agentsPanel(base());
      const ctrl = ['coder', 'tester', 'docs'].map((n) => rowOf(p, n).getAttribute('aria-controls'));
      expect(new Set(ctrl).size).toBe(3);
    });

    it('sem descrição: aviso fraco, com o conselho do arquivo só para agente instalado em ~/.claude/agents', () => {
      const { p } = agentsPanel({
        agents: [agent('instalado', 0), agent('embutido', 1)],
        catalog: [cat('instalado', 0), cat('nunca-rodou', 1)],
      });
      rowOf(p, 'instalado').click();
      let t = blocks(p)[0]!.querySelector('.desc-text') as FakeElement;
      expect(t.textContent).toBe('Sem descrição. Adicione description: no arquivo do agente.');
      expect(t.classList.contains('is-empty')).toBe(true);
      expect(t.querySelector('code')?.textContent).toBe('description:'); // o trecho entre crases vira <code>
      rowOf(p, 'embutido').click();
      t = blocks(p)[0]!.querySelector('.desc-text') as FakeElement;
      expect(t.textContent).toBe('Sem descrição.');
      expect(t.classList.contains('is-empty')).toBe(true);
      expect(t.querySelectorAll('code')).toHaveLength(0);
      rowOf(p, 'nunca-rodou').click();
      expect(blocks(p)[0]!.textContent).toBe('Sem descrição. Adicione description: no arquivo do agente.');
    });

    it('o texto do servidor entra como texto puro, nunca como HTML', () => {
      const evil = '<img src=x onerror=alert(1)> `crase` & <b>negrito</b>';
      const { p } = agentsPanel({ agents: [agent('x', 0, { description: evil })] });
      rowOf(p, 'x').click();
      const t = blocks(p)[0]!.querySelector('.desc-text') as FakeElement;
      expect(t.textContent).toBe(evil);
      expect(t.querySelectorAll('img')).toHaveLength(0);
      expect(t.querySelectorAll('b')).toHaveLength(0);
      expect(t.querySelectorAll('code')).toHaveLength(0); // as crases do servidor não viram <code>
    });

    it('a descrição inteira aparece, sem corte (até os 400 caracteres do protocolo)', () => {
      const longa = `${'palavra '.repeat(60).slice(0, 399)}x`;
      const { p } = agentsPanel({ agents: [agent('x', 0, { description: longa })] });
      rowOf(p, 'x').click();
      expect(blocks(p)[0]!.textContent).toBe(longa);
      expect(blocks(p)[0]!.textContent.length).toBe(400);
    });

    it('o aberto continua aberto, por nome, quando a lista se atualiza ou se reordena', () => {
      const { p, st } = agentsPanel(base());
      rowOf(p, 'tester').click();
      expect(openNames(p)).toEqual(['tester']);
      // 1) o tester passa a trabalhar: sobe para o topo da lista (quem trabalha vem primeiro)
      send(st, { type: 'update', agents: [agent('tester', 1, { description: 'Roda os testes.', running: 1, lastEventAt: NOW })], tasks: [] });
      p.render(NOW);
      const names = p.el.querySelectorAll('.hud-row').map((b) => b.getAttribute('data-key'));
      expect(names.indexOf('tester')).toBeLessThan(names.indexOf('coder'));
      expect(openNames(p)).toEqual(['tester']);
      expect(blocks(p)).toHaveLength(1);
      // 2) a descrição muda no servidor: o texto novo aparece sem fechar
      send(st, { type: 'update', agents: [agent('tester', 1, { description: 'Roda os testes e conta as falhas.', running: 1, lastEventAt: NOW })], tasks: [] });
      p.render(NOW);
      expect(openNames(p)).toEqual(['tester']);
      expect(blocks(p)[0]!.textContent).toBe('Roda os testes e conta as falhas.');
      // 3) chega um planeta novo: continua aberto
      send(st, { type: 'event', replay: false, event: { uid: 'e1' }, agents: [agent('novo', 2)], sessions: [], tasks: [] });
      p.render(NOW);
      expect(openNames(p)).toEqual(['tester']);
    });

    it('o aberto do cinturão sobrevive à mensagem de catálogo e depois à promoção a planeta', () => {
      const { p, st } = agentsPanel(base());
      rowOf(p, 'docs').click();
      send(st, { type: 'catalog', catalog: [cat('coder', 0), cat('tester', 1), cat('docs', 2, 'Documenta tudo, agora em duas frases.')] });
      p.render(NOW);
      expect(openNames(p)).toEqual(['docs']);
      expect(blocks(p)[0]!.textContent).toBe('Documenta tudo, agora em duas frases.');
      // o agente roda pela primeira vez: sai do cinturão, vira planeta e a descrição segue aberta
      send(st, { type: 'event', replay: false, event: { uid: 'e2' }, agents: [agent('docs', 2, { description: 'Documenta tudo, agora em duas frases.' })], sessions: [], tasks: [] });
      p.render(NOW);
      expect(openNames(p)).toEqual(['docs']);
      expect(blocks(p)).toHaveLength(1);
      expect((p.el.querySelector('#belt-list') as FakeElement).querySelectorAll('.hud-row')).toHaveLength(0);
    });

    it('só o bloco recém-aberto anima; as atualizações seguintes não o piscam nem o animam de novo', () => {
      const { p, st } = agentsPanel(base());
      rowOf(p, 'coder').click();
      expect(blocks(p)[0]!.classList.contains('is-opening')).toBe(true);
      send(st, { type: 'update', agents: [agent('coder', 0, { description: 'Escreve e altera código.', totalTasks: 4 })], tasks: [] });
      p.render(NOW);
      expect(blocks(p)).toHaveLength(1);
      expect(blocks(p)[0]!.classList.contains('is-opening')).toBe(false);
    });

    it('o foco do teclado fica na linha depois de abrir e de fechar', () => {
      const { p } = agentsPanel(base());
      rowOf(p, 'coder').focus();
      rowOf(p, 'coder').click();
      expect(dom.doc.activeElement).toBe(rowOf(p, 'coder'));
      rowOf(p, 'coder').click();
      expect(dom.doc.activeElement).toBe(rowOf(p, 'coder'));
      rowOf(p, 'docs').focus();
      rowOf(p, 'docs').click();
      expect(dom.doc.activeElement).toBe(rowOf(p, 'docs'));
    });

    it('com o cinturão recolhido o aberto fica guardado e volta aberto ao expandir', () => {
      const { p } = agentsPanel(base());
      rowOf(p, 'docs').click();
      const toggle = p.el.querySelector('.belt-toggle') as FakeElement;
      toggle.click();
      expect(p.el.querySelectorAll('.desc-block')).toHaveLength(0);
      toggle.click();
      expect(openNames(p)).toEqual(['docs']);
    });

    it('sem agentes e sem catálogo o painel continua honesto, sem linhas nem blocos', () => {
      const { p } = agentsPanel({});
      expect(p.el.querySelectorAll('.hud-row')).toHaveLength(0);
      expect(blocks(p)).toHaveLength(0);
      expect(p.el.textContent).toContain('Nenhum subagente ainda');
    });
  });

  describe('painel Skills', () => {
    function skillsPanel(skills: SkillView[]): { p: PanelApi; st: Store; sc: ReturnType<typeof scene> } {
      const st = storeWith({ skills });
      const sc = scene();
      const p = mod.createSkillsPanel(st, sc);
      p.render(NOW);
      return { p, st, sc };
    }
    const ks = (): SkillView[] => [
      skill('pdf', 0, { description: 'Lê, junta e cria arquivos PDF.', lastUsedAt: NOW - 1000 }),
      skill('docx', 1, { lastUsedAt: NOW - 5000 }),
      skill('plug:lint', 2, { installed: false, lastUsedAt: NOW - 9000 }),
    ];

    it('clicar abre a descrição logo abaixo, mantém o voo até a skill e clicar de novo fecha', () => {
      const { p, sc } = skillsPanel(ks());
      expect(blocks(p)).toHaveLength(0);
      rowOf(p, 'pdf').click();
      expect(sc.focusSkill).toHaveBeenCalledWith('pdf');
      const row = rowOf(p, 'pdf');
      expect(row.getAttribute('aria-expanded')).toBe('true');
      const item = row.parent as FakeElement;
      expect(item.children[1]).toBe(blocks(p)[0]);
      expect(blocks(p)[0]!.getAttribute('id')).toBe(row.getAttribute('aria-controls'));
      expect(blocks(p)[0]!.textContent).toBe('Lê, junta e cria arquivos PDF.');
      rowOf(p, 'pdf').click();
      expect(sc.focusSkill).toHaveBeenCalledTimes(2);
      expect(blocks(p)).toHaveLength(0);
      expect(rowOf(p, 'pdf').getAttribute('aria-expanded')).toBe('false');
    });

    it('um aberto por vez', () => {
      const { p } = skillsPanel(ks());
      rowOf(p, 'pdf').click();
      rowOf(p, 'docx').click();
      expect(openNames(p)).toEqual(['docx']);
      expect(blocks(p)).toHaveLength(1);
      rowOf(p, 'plug:lint').click();
      expect(openNames(p)).toEqual(['plug:lint']);
      expect(blocks(p)).toHaveLength(1);
    });

    it('sem descrição: instalada diz "Sem descrição."; de plugin ou projeto explica', () => {
      const { p } = skillsPanel(ks());
      rowOf(p, 'docx').click();
      let t = blocks(p)[0]!.querySelector('.desc-text') as FakeElement;
      expect(t.textContent).toBe('Sem descrição.');
      expect(t.classList.contains('is-empty')).toBe(true);
      rowOf(p, 'plug:lint').click();
      t = blocks(p)[0]!.querySelector('.desc-text') as FakeElement;
      expect(t.textContent).toBe('Sem descrição (skill de plugin ou de projeto).');
      expect(t.classList.contains('is-empty')).toBe(true);
    });

    it('o aberto continua aberto, por nome, quando a lista muda de ordem ou de texto', () => {
      const { p, st } = skillsPanel(ks());
      rowOf(p, 'docx').click();
      expect(openNames(p)).toEqual(['docx']);
      // o docx passa a ser o mais recente (sobe na lista) e ganha uma descrição
      send(st, {
        type: 'skills',
        skills: [
          skill('pdf', 0, { description: 'Lê, junta e cria arquivos PDF.', lastUsedAt: NOW - 1000 }),
          skill('docx', 1, { description: 'Cria e edita documentos do Word.', lastUsedAt: NOW }),
          skill('plug:lint', 2, { installed: false, lastUsedAt: NOW - 9000 }),
        ],
      });
      p.render(NOW);
      const names = p.el.querySelectorAll('.hud-row').map((b) => b.getAttribute('data-key'));
      expect(names[0]).toBe('docx');
      expect(openNames(p)).toEqual(['docx']);
      expect(blocks(p)).toHaveLength(1);
      expect(blocks(p)[0]!.textContent).toBe('Cria e edita documentos do Word.');
      expect(blocks(p)[0]!.classList.contains('is-opening')).toBe(false); // sem animar de novo
    });

    it('texto do servidor sempre como texto puro, e o foco fica na linha', () => {
      const evil = '<script>alert(1)</script> **nada de markdown**';
      const { p } = skillsPanel([skill('x', 0, { description: evil })]);
      rowOf(p, 'x').focus();
      rowOf(p, 'x').click();
      expect(blocks(p)[0]!.textContent).toBe(evil);
      expect(blocks(p)[0]!.querySelectorAll('script')).toHaveLength(0);
      expect(dom.doc.activeElement).toBe(rowOf(p, 'x'));
    });

    it('lista vazia: só a frase de estado vazio, sem blocos', () => {
      const { p } = skillsPanel([]);
      expect(blocks(p)).toHaveLength(0);
      expect(p.el.querySelector('.hud-empty')?.textContent).toContain('Nenhuma skill instalada ou usada ainda');
    });
  });
});

describe('dica da cena com a linha "Função" (DOM falso)', () => {
  let dom: FakeDomHandle;
  let createTooltip: (store: Store) => TooltipApi;
  const styles = new WeakMap<object, Record<string, string>>();

  beforeEach(async () => {
    dom = installFakeDom();
    // a dica usa style, innerWidth e window.setInterval, que o DOM falso não traz
    Object.defineProperty(FakeElement.prototype, 'style', {
      configurable: true,
      get(this: object) {
        if (!styles.has(this)) styles.set(this, {});
        return styles.get(this);
      },
    });
    vi.stubGlobal('innerWidth', 1280);
    vi.stubGlobal('innerHeight', 800);
    (dom.win as unknown as { setInterval: () => number }).setInterval = () => 1;
    const path = '../src/web/hud/tooltip.ts';
    createTooltip = ((await import(/* @vite-ignore */ path)) as { createTooltip: (store: Store) => TooltipApi }).createTooltip;
  });
  afterEach(() => {
    delete (FakeElement.prototype as unknown as Record<string, unknown>).style;
    dom.restore();
  });

  const func = (t: TooltipApi): string | undefined => t.el.querySelector('.tt-func')?.textContent;

  it('planeta: mostra "Função" com a descrição cortada em ~120 caracteres', () => {
    const longa = 'Revisa cada mudança do código com atenção, aponta erros, riscos e falta de testes, e sugere correções claras. '.repeat(3).trim();
    const st = storeWith({ agents: [agent('revisor', 0, { description: longa })] });
    const t = createTooltip(st);
    t.hover({ kind: 'planet', agent: 'revisor' }, 100, 100);
    expect(t.el.hidden).toBe(false);
    const text = func(t) as string;
    expect(text.startsWith('Função ')).toBe(true);
    const body = text.slice('Função '.length);
    expect(body.length).toBeLessThanOrEqual(TOOLTIP_DESCRIPTION_MAX);
    expect(body.endsWith('…')).toBe(true);
    expect(longa.startsWith(body.slice(0, -1))).toBe(true);
    // a grade de sempre continua lá
    expect(t.el.querySelector('.tt-title')?.textContent).toBe('revisor');
    expect(t.el.querySelectorAll('.tt-k').map((k) => k.textContent)).toContain('Modelo');
    t.dispose();
  });

  it('descrição curta aparece inteira; sem descrição não há linha "Função" (nada de aviso na dica)', () => {
    const st = storeWith({ agents: [agent('curto', 0, { description: 'Roda os testes.' }), agent('sem', 1)], catalog: [cat('sem', 0)] });
    const t = createTooltip(st);
    t.hover({ kind: 'planet', agent: 'curto' }, 10, 10);
    expect(func(t)).toBe('Função Roda os testes.');
    t.hover({ kind: 'planet', agent: 'sem' }, 10, 10);
    expect(t.el.querySelector('.tt-func')).toBeNull();
    expect(t.el.textContent).not.toContain('Sem descrição');
    t.dispose();
  });

  it('agente do cinturão e skill também mostram a função quando existe', () => {
    const st = storeWith({
      catalog: [cat('docs', 0, 'Escreve a documentação.'), cat('mudo', 1)],
      skills: [skill('pdf', 0, { description: 'Lê, junta e cria arquivos PDF.' }), skill('docx', 1)],
    });
    const t = createTooltip(st);
    t.hover({ kind: 'belt', agent: 'docs' }, 10, 10);
    expect(func(t)).toBe('Função Escreve a documentação.');
    expect(t.el.querySelector('.tt-note')?.textContent).toContain('~/.claude/agents'); // a nota de sempre continua
    t.hover({ kind: 'belt', agent: 'mudo' }, 10, 10);
    expect(t.el.querySelector('.tt-func')).toBeNull();
    t.hover({ kind: 'skill', name: 'pdf' }, 10, 10);
    expect(func(t)).toBe('Função Lê, junta e cria arquivos PDF.');
    t.hover({ kind: 'skill', name: 'docx' }, 10, 10);
    expect(t.el.querySelector('.tt-func')).toBeNull();
    t.dispose();
  });
});
