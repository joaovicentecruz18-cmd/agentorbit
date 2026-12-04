// Barra lateral esquerda: botão de recolher + abas (tablist) + painéis.
import { h } from './dom.ts';
import { brandMark, chevron } from './icons.ts';
import { headerStatus, hudSummary } from './selectors.ts';
import { createAgentsPanel, createHistoryPanel, createSessionsPanel, type Panel } from './panels.ts';
import { SIDEBAR_TABS, type Prefs, type SidebarTab } from './prefs.ts';
import { createSettingsPanel, type SettingsPanel } from './settings.ts';
import type { HudOptions } from './types.ts';

const TAB_LABEL: Record<SidebarTab, string> = {
  agentes: 'Agentes',
  sessoes: 'Sessões',
  historico: 'Histórico',
  ajustes: 'Ajustes',
};

export type Sidebar = {
  el: HTMLElement;
  /** Re-renderiza a aba visível. */
  render(now: number): void;
  /** Aba Ajustes: reflete store.config. */
  syncConfig(persisted?: boolean): void;
  /** Mudança de prefs vinda de fora (filtro de projeto etc.). */
  syncPrefs(prefs: Prefs): void;
  /** Atualização de 1 Hz do nível/FPS (só com Ajustes visível). */
  tickLive(): void;
  /** Força recolher (false) ou libera (null) visualmente, sem mexer nas preferências. */
  setForced(v: boolean | null): void;
  dispose(): void;
};

export function createSidebar(
  opts: HudOptions,
  getPrefs: () => Prefs,
  setPrefs: (patch: Partial<Prefs>) => void,
  onUserToggle?: (open: boolean) => void,
): Sidebar {
  const { store } = opts;
  const narrowQuery = matchMedia('(max-width: 899px)');
  let userToggled = false;
  /** Recolhimento visual imposto pelo layout estreito (não altera as preferências). */
  let forced: boolean | null = null;

  const panels: Record<SidebarTab, Panel> = {
    agentes: createAgentsPanel(store, opts.scene),
    sessoes: createSessionsPanel(store, (project) => setPrefs({ project })),
    historico: createHistoryPanel(store),
    ajustes: createSettingsPanel(opts, store, getPrefs, setPrefs),
  };
  const settings = panels.ajustes as SettingsPanel;

  const toggle = h('button', { cls: 'sb-toggle', attrs: { type: 'button', 'aria-controls': 'ao-sb-body' } });
  const tablist = h('div', { cls: 'sb-tabs', attrs: { role: 'tablist', 'aria-label': 'Seções do painel' } });
  const tabs = new Map<SidebarTab, HTMLButtonElement>();
  const tabPanels = new Map<SidebarTab, HTMLElement>();
  const status = h('span', { cls: 'sb-status' });
  const brand = h('div', { cls: 'sb-brand' }, brandMark(), h('span', { cls: 'sb-name', text: 'AgentOrbit' }));
  // o resumo fica logo abaixo da marca, em largura total (a frase não é cortada)
  const body = h('div', { cls: 'sb-body', attrs: { id: 'ao-sb-body' } }, status, tablist);

  for (const t of SIDEBAR_TABS) {
    const tab = h('button', { cls: 'sb-tab', text: TAB_LABEL[t], attrs: { type: 'button', role: 'tab', id: `ao-tab-${t}`, 'aria-controls': `ao-panel-${t}` } });
    tab.addEventListener('click', () => select(t, false));
    tabs.set(t, tab);
    tablist.append(tab);
    const pane = h('div', { cls: 'sb-panel', attrs: { role: 'tabpanel', id: `ao-panel-${t}`, 'aria-labelledby': `ao-tab-${t}`, tabindex: '0' } }, panels[t].el);
    tabPanels.set(t, pane);
    body.append(pane);
  }

  tablist.addEventListener('keydown', (ev) => {
    const cur = SIDEBAR_TABS.indexOf(getPrefs().tab);
    let next = -1;
    if (ev.key === 'ArrowRight') next = (cur + 1) % SIDEBAR_TABS.length;
    else if (ev.key === 'ArrowLeft') next = (cur + SIDEBAR_TABS.length - 1) % SIDEBAR_TABS.length;
    else if (ev.key === 'Home') next = 0;
    else if (ev.key === 'End') next = SIDEBAR_TABS.length - 1;
    if (next < 0) return;
    ev.preventDefault();
    select(SIDEBAR_TABS[next] as SidebarTab, true);
  });

  const el = h('aside', { cls: 'hud-sidebar', attrs: { 'aria-label': 'Painel do AgentOrbit' } }, h('div', { cls: 'sb-head' }, brand, toggle), body);

  function isOpen(): boolean {
    if (forced !== null) return forced;
    return userToggled ? getPrefs().sidebarOpen : narrowQuery.matches ? false : getPrefs().sidebarOpen;
  }

  function applyOpen(): void {
    const open = isOpen();
    el.classList.toggle('collapsed', !open);
    body.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.replaceChildren(chevron(open ? 'left' : 'right'));
    toggle.setAttribute('aria-label', open ? 'Recolher o painel lateral' : 'Abrir o painel lateral');
    toggle.title = toggle.getAttribute('aria-label') ?? '';
    brand.hidden = !open;
  }

  function applyTab(): void {
    const active = getPrefs().tab;
    for (const t of SIDEBAR_TABS) {
      const on = t === active;
      const tab = tabs.get(t) as HTMLButtonElement;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      (tabPanels.get(t) as HTMLElement).hidden = !on;
    }
  }

  function select(t: SidebarTab, focus: boolean): void {
    if (t !== getPrefs().tab) setPrefs({ tab: t });
    applyTab();
    api.render(Date.now());
    if (focus) tabs.get(t)?.focus();
  }

  toggle.addEventListener('click', () => {
    const next = !isOpen();
    userToggled = true;
    forced = null;
    setPrefs({ sidebarOpen: next });
    applyOpen();
    if (next) api.render(Date.now());
    onUserToggle?.(next);
  });
  const onNarrow = (): void => {
    applyOpen();
    if (isOpen()) api.render(Date.now());
  };
  narrowQuery.addEventListener('change', onNarrow);

  const api: Sidebar = {
    el,
    render(now) {
      // resumo em linguagem natural; a conexão e os eventos/min ficam na dica
      const text = hudSummary(store, now);
      if (status.textContent !== text) status.textContent = text;
      const tip = headerStatus(store);
      if (status.title !== tip) status.title = tip;
      if (!isOpen()) return;
      panels[getPrefs().tab].render(now);
    },
    setForced(v) {
      forced = v;
      applyOpen();
      if (isOpen()) api.render(Date.now());
    },
    syncConfig: (p) => settings.syncConfig(p),
    syncPrefs(p) {
      applyOpen();
      applyTab();
      settings.syncPrefs(p);
    },
    tickLive() {
      if (isOpen() && getPrefs().tab === 'ajustes') settings.refreshLive();
    },
    dispose() {
      narrowQuery.removeEventListener('change', onNarrow);
      el.remove();
    },
  };
  applyOpen();
  applyTab();
  return api;
}
