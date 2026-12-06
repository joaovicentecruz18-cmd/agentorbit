// Menu lateral do HUD: a marca abre as bolinhas, cada bolinha abre o seu painel (regras puras e DOM falso, sem jsdom).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogEntry, ServerMessage, SkillView, Snapshot } from '../src/shared/protocol.ts';
import { closePanel, shownPanel, toggleNav, togglePanel } from '../src/web/hud/nav-model.ts';
import { DEFAULT_PREFS, SIDEBAR_TABS, type Prefs, type SidebarTab } from '../src/web/hud/prefs.ts';
import { Store } from '../src/web/state/store.ts';
import { FakeElement, installFakeDom, type FakeDomHandle, type FakeEvent } from './fake-dom.ts';

const NOW = 7_000_000;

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
  st.setConnection('live');
  return st;
}

const skill = (name: string, slot: number, extra: Partial<SkillView> = {}): SkillView => ({
  name, description: null, slot, installed: true, uses: 2, errors: 0, firstSeen: NOW - 9000, lastUsedAt: NOW - 60_000, running: 0, ...extra,
});
const cat = (name: string, beltSlot: number): CatalogEntry => ({ name, model: 'sonnet', description: null, seed: beltSlot + 1, beltSlot });

describe('nav-model (regras puras)', () => {
  it('a marca abre as bolinhas sem painel e recolhe tudo, painel inclusive', () => {
    expect(toggleNav({ navOpen: false, panel: null })).toEqual({ navOpen: true, panel: null });
    expect(toggleNav({ navOpen: true, panel: 'skills' })).toEqual({ navOpen: false, panel: null });
    expect(toggleNav({ navOpen: true, panel: null })).toEqual({ navOpen: false, panel: null });
  });

  it('a bolinha abre o painel, troca o conteúdo ou fecha quando é a do painel visível', () => {
    expect(togglePanel(null, 'agentes')).toEqual({ navOpen: true, panel: 'agentes' });
    expect(togglePanel('agentes', 'skills')).toEqual({ navOpen: true, panel: 'skills' });
    expect(togglePanel('skills', 'skills')).toEqual({ navOpen: true, panel: null });
  });

  it('fechar o painel mantém as bolinhas; o painel salvo só aparece sem bloqueios', () => {
    expect(closePanel({ navOpen: true, panel: 'ajustes' })).toEqual({ navOpen: true, panel: null });
    const s = { navOpen: true, panel: 'historico' } as const;
    expect(shownPanel(s, { suppressed: false, narrowUntouched: false })).toBe('historico');
    expect(shownPanel(s, { suppressed: true, narrowUntouched: false })).toBeNull();
    expect(shownPanel(s, { suppressed: false, narrowUntouched: true })).toBeNull();
    expect(shownPanel({ navOpen: false, panel: 'historico' }, { suppressed: false, narrowUntouched: false })).toBeNull();
  });
});

// A fachada tipa só o que o teste usa; o módulo real tem tipos do DOM, que o tsc dos testes (sem a lib dom) não enxerga.
type SidebarApi = {
  el: FakeElement;
  render(now: number): void;
  tickLive(): void;
  setSuppressed(v: boolean): void;
  dispose(): void;
};
/** Faz o papel do handler de Esc do main.ts: ignora campos de seleção/texto e teclas com modificador. */
function escDaCena(overview: () => void): (ev: FakeEvent) => void {
  return (ev) => {
    if (ev.target && /^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName)) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (ev.key === 'Escape') overview();
  };
}
type CreateSidebar = (opts: never, getPrefs: () => Prefs, setPrefs: (p: Partial<Prefs>) => void, onPanelChange?: (open: boolean) => void) => SidebarApi;

describe('menu lateral (DOM falso)', () => {
  let dom: FakeDomHandle;
  let createSidebar: CreateSidebar;

  beforeEach(async () => {
    dom = installFakeDom();
    // caminho em variável: o tsc dos testes não segue o import para dentro de src/web (precisa da lib dom)
    const path = '../src/web/hud/sidebar.ts';
    createSidebar = ((await import(/* @vite-ignore */ path)) as { createSidebar: CreateSidebar }).createSidebar;
  });
  afterEach(() => dom.restore());

  type Mounted = { sb: SidebarApi; el: FakeElement; prefs: () => Prefs; panelChanges: boolean[]; scene: Record<string, ReturnType<typeof vi.fn>>; q: (sel: string) => FakeElement };

  function mount(initial: Partial<Prefs> = {}, store: Store = storeWith()): Mounted {
    let prefs: Prefs = { ...DEFAULT_PREFS, ...initial };
    const panelChanges: boolean[] = [];
    const scene = { focusAgent: vi.fn(), focusSkill: vi.fn(), overview: vi.fn(), zoomBy: vi.fn(), onHover: vi.fn() };
    const opts = {
      root: new FakeElement('div'),
      store,
      world: { quality: { level: 'alta' }, qualityMode: 'auto', fps: { current: 60, p1Low: 55 } },
      scene,
      prefs: { ...prefs },
      onPrefsChange: () => undefined,
      postConfig: async () => ({ config: store.config, persisted: true }),
      setPaused: () => undefined,
      isPaused: () => false,
    };
    const sb = createSidebar(opts as never, () => prefs, (p) => void (prefs = { ...prefs, ...p }), (open) => void panelChanges.push(open));
    sb.render(NOW);
    const q = (sel: string): FakeElement => {
      const found = sb.el.querySelector(sel);
      if (!found) throw new Error(`não achei ${sel}`);
      return found;
    };
    return { sb, el: sb.el, prefs: () => prefs, panelChanges, scene, q };
  }

  const orb = (m: Mounted, t: SidebarTab): FakeElement => m.q(`.sb-orb[data-section="${t}"]`);
  const shown = (m: Mounted): string => m.q('.sb-panel').hidden ? 'nenhum' : m.q('.sb-panel-title').textContent;

  it('começa fechado: só a marca está ao alcance; bolinhas fora do teclado e painel escondido', () => {
    const m = mount();
    const brand = m.q('.sb-brand');
    expect(brand.tagName).toBe('BUTTON');
    expect(brand.getAttribute('aria-expanded')).toBe('false');
    expect(brand.textContent).toBe('AgentOrbit');
    const nav = m.q('.sb-orbs');
    expect(nav.hasAttribute('inert')).toBe(true);
    expect(nav.classList.contains('is-open')).toBe(false);
    expect(m.q('.sb-panel').hidden).toBe(true);
    expect(m.el.getAttribute('data-nav')).toBe('closed');
    expect(m.el.getAttribute('data-panel')).toBe('none');
    expect(m.el.classList.contains('has-panel')).toBe(false);
    for (const t of SIDEBAR_TABS) expect(orb(m, t).getAttribute('aria-pressed')).toBe('false');
  });

  it('a marca abre as cinco bolinhas na ordem do pedido e recolhe com o segundo clique', () => {
    const m = mount();
    const brand = m.q('.sb-brand');
    brand.click();
    expect(brand.getAttribute('aria-expanded')).toBe('true');
    expect(m.q('.sb-orbs').hasAttribute('inert')).toBe(false);
    expect(m.q('.sb-orbs').classList.contains('is-open')).toBe(true);
    expect(m.q('.sb-panel').hidden).toBe(true); // abrir o menu não abre painel
    expect(m.prefs()).toMatchObject({ navOpen: true, panel: null });
    const labels = m.el.querySelectorAll('.sb-orb').map((b) => b.textContent);
    expect(labels).toEqual(['Agentes', 'Skills', 'Sessões', 'Histórico', 'Ajustes']);
    brand.click();
    expect(brand.getAttribute('aria-expanded')).toBe('false');
    expect(m.q('.sb-orbs').hasAttribute('inert')).toBe(true);
    expect(m.prefs()).toMatchObject({ navOpen: false, panel: null });
  });

  it('recolher o menu com um painel aberto fecha o painel junto e avisa o index', () => {
    const m = mount();
    m.q('.sb-brand').click();
    orb(m, 'sessoes').click();
    expect(shown(m)).toBe('Sessões');
    m.q('.sb-brand').click();
    expect(m.q('.sb-panel').hidden).toBe(true);
    expect(m.el.getAttribute('data-panel')).toBe('none');
    expect(m.prefs()).toMatchObject({ navOpen: false, panel: null });
    expect(m.panelChanges).toEqual([true, false]);
  });

  it('cada bolinha abre o seu painel: título, bolinha ativa e só um conteúdo visível', () => {
    const m = mount();
    m.q('.sb-brand').click();
    for (const [t, titulo] of [['agentes', 'Agentes'], ['skills', 'Skills'], ['sessoes', 'Sessões'], ['historico', 'Histórico'], ['ajustes', 'Ajustes']] as const) {
      if (m.prefs().panel !== null) orb(m, m.prefs().panel as SidebarTab).click(); // fecha o anterior para testar a abertura limpa
      orb(m, t).click();
      expect(shown(m)).toBe(titulo);
      expect(m.el.getAttribute('data-panel')).toBe(t);
      expect(m.el.classList.contains('has-panel')).toBe(true);
      expect(m.prefs().panel).toBe(t);
      for (const other of SIDEBAR_TABS) {
        expect(orb(m, other).getAttribute('aria-pressed')).toBe(String(other === t));
        expect(m.q(`.sb-pane[data-section="${other}"]`).hidden).toBe(other !== t);
      }
    }
  });

  it('clicar na mesma bolinha fecha o painel; em outra, troca o conteúdo sem fechar', () => {
    const m = mount();
    m.q('.sb-brand').click();
    orb(m, 'agentes').click();
    orb(m, 'historico').click();
    expect(shown(m)).toBe('Histórico');
    expect(orb(m, 'agentes').getAttribute('aria-pressed')).toBe('false');
    orb(m, 'historico').click();
    expect(shown(m)).toBe('nenhum');
    expect(m.prefs()).toMatchObject({ navOpen: true, panel: null }); // as bolinhas ficam
    expect(m.q('.sb-brand').getAttribute('aria-expanded')).toBe('true');
    expect(m.panelChanges).toEqual([true, true, false]);
  });

  it('Skills é assunto próprio; Agentes fica com os agentes e os "Disponíveis — nunca usados"', () => {
    const m = mount({}, storeWith({ skills: [skill('pdf', 0)], catalog: [cat('revisor', 0)] }));
    m.q('.sb-brand').click();
    orb(m, 'agentes').click();
    const agentes = m.q('.sb-pane[data-section="agentes"]');
    expect(agentes.querySelectorAll('.skill-row')).toHaveLength(0);
    expect(agentes.querySelector('.belt-toggle')?.textContent).toContain('Disponíveis — nunca usados (1)');
    orb(m, 'skills').click();
    const skills = m.q('.sb-pane[data-section="skills"]');
    expect(skills.querySelectorAll('.skill-row')).toHaveLength(1);
    expect(skills.querySelector('.hud-count')?.textContent).toBe('1 skill');
    expect(skills.querySelectorAll('.belt-toggle')).toHaveLength(0); // sem seção recolhível: o painel já é só de skills
    expect(skills.textContent).not.toContain('nunca usados');
    skills.querySelector('.skill-row')?.click();
    expect(m.scene.focusSkill).toHaveBeenCalledWith('pdf');
  });

  it('estado vazio honesto nas skills, sem dados de exemplo', () => {
    const m = mount();
    m.q('.sb-brand').click();
    orb(m, 'skills').click();
    const pane = m.q('.sb-pane[data-section="skills"]');
    expect(pane.querySelectorAll('.skill-row')).toHaveLength(0);
    expect(pane.querySelector('.hud-empty')?.textContent).toContain('Nenhuma skill instalada ou usada ainda');
    expect(pane.querySelector('.hud-count')?.hidden).toBe(true);
  });

  it('acessibilidade: nomes, aria-expanded, aria-pressed, aria-controls e ordem de tab', () => {
    const m = mount();
    const brand = m.q('.sb-brand');
    expect(m.q(`#${brand.getAttribute('aria-controls')}`)).toBe(m.q('.sb-orbs'));
    expect(m.q('.sb-orbs').getAttribute('aria-label')).toBe('Seções do AgentOrbit');
    const panel = m.q('.sb-panel');
    expect(panel.getAttribute('id')).toBe('ao-sb-panel');
    expect(panel.getAttribute('role')).toBe('region');
    expect(m.q(`#${panel.getAttribute('aria-labelledby')}`)).toBe(m.q('.sb-panel-title'));
    expect(m.q('.sb-panel-title').tagName).toBe('H2');
    for (const t of SIDEBAR_TABS) {
      expect(orb(m, t).tagName).toBe('BUTTON');
      expect(orb(m, t).getAttribute('type')).toBe('button');
      expect(orb(m, t).getAttribute('aria-controls')).toBe('ao-sb-panel');
      expect(orb(m, t).querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    }
    m.q('.sb-brand').click();
    orb(m, 'ajustes').click();
    // ordem do DOM = ordem de tab: marca, as cinco bolinhas, depois o painel (fechar e o conteúdo)
    const order = m.el.querySelectorAll('button').slice(0, 7).map((b) => b.className.split(' ')[0] + (b.getAttribute('data-section') ? `:${b.getAttribute('data-section')}` : ''));
    expect(order).toEqual(['sb-brand', 'sb-orb:agentes', 'sb-orb:skills', 'sb-orb:sessoes', 'sb-orb:historico', 'sb-orb:ajustes', 'sb-panel-close']);
    expect(m.q('.sb-panel-close').getAttribute('aria-label')).toBe('Fechar o painel');
    expect(m.q('.sb-panel-body').getAttribute('tabindex')).toBe('0');
  });

  it('o resumo em linguagem natural vai para a dica e a descrição da marca, nunca para a tela fechada', () => {
    const m = mount();
    const brand = m.q('.sb-brand');
    expect(m.q('.sb-rail').children.filter((c) => c instanceof FakeElement && c.className === 'sb-status')).toHaveLength(0);
    const status = m.q(`#${brand.getAttribute('aria-describedby')}`);
    expect(status.classList.contains('sr-only')).toBe(true);
    expect(status.textContent).toBe('Tudo calmo');
    expect(brand.title.split('\n')).toEqual(['Abrir o menu', 'Tudo calmo', 'ao vivo · 0 eventos/min']);
    brand.click();
    expect(brand.title.split('\n')[0]).toBe('Recolher o menu');
  });

  describe('Esc', () => {
    it('com painel aberto fecha só o painel e não chega ao handler da cena (visão geral)', () => {
      const m = mount();
      const overview = vi.fn();
      dom.win.addEventListener('keydown', escDaCena(overview));
      m.q('.sb-brand').click();
      orb(m, 'sessoes').click();
      const ev = dom.win.press('Escape');
      expect(shown(m)).toBe('nenhum');
      expect(m.prefs()).toMatchObject({ navOpen: true, panel: null });
      expect(ev.defaultPrevented).toBe(true);
      expect(overview).not.toHaveBeenCalled();
      expect(m.panelChanges).toEqual([true, false]);
      // segundo Esc, sem painel: segue para a cena
      dom.win.press('Escape');
      expect(overview).toHaveBeenCalledTimes(1);
    });

    it('com o menu fechado ou só com as bolinhas, o Esc é da cena', () => {
      const m = mount();
      const overview = vi.fn();
      dom.win.addEventListener('keydown', escDaCena(overview));
      dom.win.press('Escape');
      m.q('.sb-brand').click();
      dom.win.press('Escape');
      expect(overview).toHaveBeenCalledTimes(2);
      expect(m.q('.sb-brand').getAttribute('aria-expanded')).toBe('true');
    });

    it('outras teclas, modificadores, campos de seleção e HUD escondido (H) não fecham o painel', () => {
      const m = mount();
      const overview = vi.fn();
      dom.win.addEventListener('keydown', escDaCena(overview));
      m.q('.sb-brand').click();
      orb(m, 'ajustes').click();
      dom.win.press('Enter');
      dom.win.press('Escape', null, { ctrlKey: true });
      dom.win.press('Escape', new FakeElement('select'));
      expect(shown(m)).toBe('Ajustes');
      expect(overview).not.toHaveBeenCalled();
      dom.doc.body.classList.add('hud-hidden');
      dom.win.press('Escape');
      expect(shown(m)).toBe('Ajustes');
      expect(overview).toHaveBeenCalledTimes(1);
    });

    it('com o foco dentro do painel, o foco volta para a bolinha que o abriu', () => {
      const m = mount();
      m.q('.sb-brand').click();
      orb(m, 'historico').click();
      const closeBtn = m.q('.sb-panel-close');
      closeBtn.focus();
      expect(dom.doc.activeElement).toBe(closeBtn);
      dom.win.press('Escape', closeBtn);
      expect(shown(m)).toBe('nenhum');
      expect(dom.doc.activeElement).toBe(orb(m, 'historico'));
    });

    it('depois de dispose o Esc deixa de ser tratado (sem escuta sobrando)', () => {
      const m = mount();
      expect(dom.win.listeners.filter((l) => l.type === 'keydown' && l.capture)).toHaveLength(1);
      m.sb.dispose();
      expect(dom.win.listeners).toHaveLength(0);
    });
  });

  it('o botão de fechar fecha o painel e devolve o foco à bolinha', () => {
    const m = mount();
    m.q('.sb-brand').click();
    orb(m, 'agentes').click();
    const closeBtn = m.q('.sb-panel-close');
    closeBtn.focus();
    closeBtn.click();
    expect(shown(m)).toBe('nenhum');
    expect(dom.doc.activeElement).toBe(orb(m, 'agentes'));
    expect(m.q('.sb-brand').getAttribute('aria-expanded')).toBe('true');
  });

  it('lembra o que estava aberto e começa com tudo fechado sem preferência salva', () => {
    const lembrado = mount({ navOpen: true, panel: 'ajustes' });
    expect(shown(lembrado)).toBe('Ajustes');
    expect(orb(lembrado, 'ajustes').getAttribute('aria-pressed')).toBe('true');
    expect(lembrado.q('.sb-brand').getAttribute('aria-expanded')).toBe('true');
    expect(lembrado.q('.sb-orbs').hasAttribute('inert')).toBe(false);
    // o painel de Ajustes mostra o que sempre mostrou (qualidade gráfica, atalhos)
    expect(lembrado.q('.sb-pane[data-section="ajustes"]').textContent).toContain('Qualidade gráfica');
    expect(lembrado.q('.sb-pane[data-section="ajustes"]').textContent).toContain('fechar o painel aberto ou voltar à visão geral');
    lembrado.sb.dispose();
    const inicial = mount();
    expect(shown(inicial)).toBe('nenhum');
    expect(inicial.q('.sb-brand').getAttribute('aria-expanded')).toBe('false');
  });

  describe('tela estreita (< 900 px)', () => {
    beforeEach(() => {
      dom.restore();
      dom = installFakeDom({ narrow: true });
    });

    it('o painel salvo não abre sozinho; o primeiro clique na bolinha dele abre em vez de fechar', () => {
      const m = mount({ navOpen: true, panel: 'agentes' });
      expect(shown(m)).toBe('nenhum');
      expect(m.q('.sb-brand').getAttribute('aria-expanded')).toBe('true');
      orb(m, 'agentes').click();
      expect(shown(m)).toBe('Agentes');
      expect(m.panelChanges).toEqual([true]);
    });

    it('o feed aberto esconde o painel só na tela, sem mexer nas preferências', () => {
      const m = mount();
      m.q('.sb-brand').click();
      orb(m, 'skills').click();
      m.sb.setSuppressed(true);
      expect(shown(m)).toBe('nenhum');
      expect(m.prefs().panel).toBe('skills');
      m.sb.setSuppressed(false);
      expect(shown(m)).toBe('Skills');
      // com o painel escondido pelo feed, a bolinha do mesmo painel abre de novo (não fecha às cegas)
      m.sb.setSuppressed(true);
      orb(m, 'skills').click();
      expect(shown(m)).toBe('Skills');
    });

    it('ao ficar larga de novo, o painel salvo aparece', () => {
      const m = mount({ navOpen: true, panel: 'sessoes' });
      expect(shown(m)).toBe('nenhum');
      dom.setNarrow(false);
      expect(shown(m)).toBe('Sessões');
    });
  });
});
