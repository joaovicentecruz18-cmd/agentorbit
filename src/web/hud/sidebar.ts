// Menu lateral. Fechado, só a marca "AgentOrbit" aparece no canto. Clicar nela faz descer cinco bolinhas
// (Agentes, Skills, Sessões, Histórico, Ajustes); cada bolinha abre ao lado um painel de vidro com o conteúdo.
// As regras de abrir e fechar ficam em nav-model.ts (sem DOM).
import { h } from './dom.ts';
import { brandMark, navIcon } from './icons.ts';
import { closePanel, shownPanel, toggleNav, togglePanel, type NavState } from './nav-model.ts';
import { createAgentsPanel, createHistoryPanel, createSessionsPanel, createSkillsPanel, type Panel } from './panels.ts';
import { SIDEBAR_TABS, type Prefs, type SidebarTab } from './prefs.ts';
import { headerStatus, hudSummary } from './selectors.ts';
import { createSettingsPanel, type SettingsPanel } from './settings.ts';
import type { HudOptions } from './types.ts';

/** Nome de cada assunto: rótulo da bolinha e título do painel. */
export const SECTION_LABEL: Record<SidebarTab, string> = {
  agentes: 'Agentes',
  skills: 'Skills',
  sessoes: 'Sessões',
  historico: 'Histórico',
  ajustes: 'Ajustes',
};

export type Sidebar = {
  el: HTMLElement;
  /** Re-renderiza o painel visível e o resumo da marca. */
  render(now: number): void;
  /** Painel Ajustes: reflete store.config. */
  syncConfig(persisted?: boolean): void;
  /** Atualização de 1 Hz do nível/FPS (só com Ajustes visível). */
  tickLive(): void;
  /** Esconde o painel só na tela (não mexe nas preferências): em tela estreita o feed aberto ocupa o lugar. */
  setSuppressed(v: boolean): void;
  dispose(): void;
};

export function createSidebar(
  opts: HudOptions,
  getPrefs: () => Prefs,
  setPrefs: (patch: Partial<Prefs>) => void,
  /** Avisado quando o usuário abre (true) ou fecha (false) o painel. */
  onPanelChange?: (open: boolean) => void,
): Sidebar {
  const { store } = opts;
  const narrowQuery = matchMedia('(max-width: 899px)');
  /** Em tela estreita o painel salvo só abre depois do primeiro clique do usuário. */
  let userTouched = false;
  let suppressed = false;
  let summary = '';
  let tip = '';

  const panels: Record<SidebarTab, Panel> = {
    agentes: createAgentsPanel(store, opts.scene),
    skills: createSkillsPanel(store, opts.scene),
    sessoes: createSessionsPanel(store, (project) => setPrefs({ project })),
    historico: createHistoryPanel(store),
    ajustes: createSettingsPanel(opts, store, getPrefs, setPrefs),
  };
  const settings = panels.ajustes as SettingsPanel;

  // Marca: o resumo em linguagem natural fica na dica e na descrição, para o estado fechado ficar limpo
  const status = h('span', { cls: 'sr-only', attrs: { id: 'ao-sb-status' } });
  const brand = h(
    'button',
    { cls: 'sb-brand', attrs: { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'ao-sb-nav', 'aria-describedby': 'ao-sb-status' } },
    brandMark(),
    h('span', { cls: 'sb-name', text: 'AgentOrbit' }),
  );

  // Bolinhas
  const nav = h('nav', { cls: 'sb-orbs', attrs: { id: 'ao-sb-nav', 'aria-label': 'Seções do AgentOrbit' } });
  const orbs = new Map<SidebarTab, HTMLButtonElement>();
  for (const t of SIDEBAR_TABS) {
    const orb = h(
      'button',
      { cls: 'sb-orb', attrs: { type: 'button', 'data-section': t, 'aria-pressed': 'false', 'aria-controls': 'ao-sb-panel' } },
      navIcon(t, 'sb-orb-icon'),
      h('span', { cls: 'sb-orb-label', text: SECTION_LABEL[t] }),
    );
    orb.addEventListener('click', () => {
      // o que se vê agora, antes de marcar o toque: em tela estreita o painel salvo ainda não aparecia
      const next = togglePanel(shown(), t);
      userTouched = true;
      suppressed = false;
      commit(next);
      onPanelChange?.(next.panel !== null);
    });
    orbs.set(t, orb);
    nav.append(orb);
  }

  // Painel ao lado das bolinhas: título, botão de fechar e um só corpo com rolagem
  const title = h('h2', { cls: 'sb-panel-title', attrs: { id: 'ao-sb-title' } });
  const close = h('button', { cls: 'sb-panel-close', title: 'Fechar o painel (Esc)', attrs: { type: 'button', 'aria-label': 'Fechar o painel' } }, navIcon('fechar', 'sb-close-icon'));
  close.addEventListener('click', () => dismissPanel());
  const panes = new Map<SidebarTab, HTMLElement>();
  const body = h('div', { cls: 'sb-panel-body', attrs: { tabindex: '0' } });
  for (const t of SIDEBAR_TABS) {
    const pane = h('div', { cls: 'sb-pane', attrs: { 'data-section': t } }, panels[t].el);
    pane.hidden = true;
    panes.set(t, pane);
    body.append(pane);
  }
  const panelEl = h('section', { cls: 'sb-panel', attrs: { id: 'ao-sb-panel', role: 'region', 'aria-labelledby': 'ao-sb-title' } }, h('header', { cls: 'sb-panel-head' }, title, close), body);
  panelEl.hidden = true;

  const el = h('aside', { cls: 'hud-sidebar', attrs: { 'aria-label': 'Menu do AgentOrbit' } }, h('div', { cls: 'sb-rail' }, brand, status, nav), panelEl);

  const state = (): NavState => {
    const p = getPrefs();
    return { navOpen: p.navOpen, panel: p.panel };
  };

  /** Painel que o usuário está vendo agora. */
  function shown(): SidebarTab | null {
    return shownPanel(state(), { suppressed, narrowUntouched: narrowQuery.matches && !userTouched });
  }

  function refreshBrandTitle(): void {
    const hint = getPrefs().navOpen ? 'Recolher o menu' : 'Abrir o menu';
    const lines = [hint, summary];
    // quando a conexão ainda não existe o resumo já diz o mesmo
    if (tip && tip.replace('…', '').toLowerCase() !== summary.replace('…', '').toLowerCase()) lines.push(tip);
    brand.title = lines.filter(Boolean).join('\n');
  }

  function apply(): void {
    const { navOpen } = getPrefs();
    const t = shown();
    el.setAttribute('data-nav', navOpen ? 'open' : 'closed');
    el.setAttribute('data-panel', t ?? 'none');
    el.classList.toggle('has-panel', t !== null);
    brand.setAttribute('aria-expanded', String(navOpen));
    nav.classList.toggle('is-open', navOpen);
    // fechado, as bolinhas saem da ordem de tab e da leitura de tela (a saída animada ainda as deixa na tela)
    if (navOpen) nav.removeAttribute('inert');
    else nav.setAttribute('inert', '');
    for (const [k, orb] of orbs) orb.setAttribute('aria-pressed', String(k === t));
    panelEl.hidden = t === null;
    for (const [k, pane] of panes) pane.hidden = k !== t;
    if (t !== null) title.textContent = SECTION_LABEL[t];
    refreshBrandTitle();
  }

  /** Grava o novo estado do menu, mostra e atualiza o conteúdo. */
  function commit(next: NavState): void {
    setPrefs({ navOpen: next.navOpen, panel: next.panel });
    apply();
    api.render(Date.now());
  }

  /** Fecha só o painel (botão de fechar e Esc). Quem estava com o foco dentro volta para a bolinha. */
  function dismissPanel(): void {
    const t = shown();
    if (t === null) return;
    const focusInside = panelEl.contains(document.activeElement);
    commit(closePanel(state()));
    if (focusInside) orbs.get(t)?.focus();
    onPanelChange?.(false);
  }

  brand.addEventListener('click', () => {
    const hadPanel = shown() !== null;
    userTouched = true;
    suppressed = false;
    commit(toggleNav(state()));
    if (hadPanel) onPanelChange?.(false);
  });

  // Esc fecha o painel antes de a cena voltar à visão geral: a captura na janela roda primeiro e
  // interrompe o evento só quando há um painel para fechar (main.ts continua tratando o resto).
  const onKeydown = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape' || ev.ctrlKey || ev.metaKey || ev.altKey || ev.defaultPrevented) return;
    const t = ev.target as HTMLElement | null;
    // listas abertas de <select> e campos de texto usam o Esc para si (main.ts também os ignora)
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    // HUD escondido pela tecla H: o Esc é da cena
    if (document.body.classList.contains('hud-hidden')) return;
    if (shown() === null) return;
    ev.preventDefault();
    ev.stopPropagation();
    dismissPanel();
  };
  window.addEventListener('keydown', onKeydown, true);

  const onNarrow = (): void => {
    apply();
    api.render(Date.now());
  };
  narrowQuery.addEventListener('change', onNarrow);

  const api: Sidebar = {
    el,
    render(now) {
      // resumo em linguagem natural; a conexão e os eventos/min ficam na dica da marca
      const text = hudSummary(store, now);
      const info = headerStatus(store);
      if (text !== summary || info !== tip) {
        summary = text;
        tip = info;
        status.textContent = text;
        refreshBrandTitle();
      }
      const t = shown();
      if (t !== null) panels[t].render(now);
    },
    setSuppressed(v) {
      suppressed = v;
      apply();
      api.render(Date.now());
    },
    syncConfig: (p) => settings.syncConfig(p),
    tickLive() {
      if (shown() === 'ajustes') settings.refreshLive();
    },
    dispose() {
      narrowQuery.removeEventListener('change', onNarrow);
      window.removeEventListener('keydown', onKeydown, true);
      el.remove();
    },
  };
  apply();
  return api;
}
