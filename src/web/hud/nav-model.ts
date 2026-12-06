// Regras do menu lateral, sem DOM: a marca abre e fecha as bolinhas; cada bolinha abre ou fecha o seu painel.
import type { SidebarTab } from './prefs.ts';

export type NavState = { navOpen: boolean; panel: SidebarTab | null };

/** Clique na marca: abre as bolinhas (sem painel) ou recolhe tudo, painel inclusive. */
export function toggleNav(s: NavState): NavState {
  return { navOpen: !s.navOpen, panel: null };
}

/**
 * Clique numa bolinha. `shown` é o painel que o usuário está vendo agora (e não o que ficou salvo):
 * clicar na bolinha do painel visível fecha, em qualquer outra troca o conteúdo.
 */
export function togglePanel(shown: SidebarTab | null, tab: SidebarTab): NavState {
  return { navOpen: true, panel: shown === tab ? null : tab };
}

/** Fecha só o painel; as bolinhas ficam. */
export function closePanel(s: NavState): NavState {
  return { navOpen: s.navOpen, panel: null };
}

/**
 * Painel que aparece na tela. `suppressed`: em tela estreita o feed ocupou o lugar.
 * `narrowUntouched`: em tela estreita o painel salvo não abre sozinho antes do primeiro clique.
 */
export function shownPanel(s: NavState, ctx: { suppressed: boolean; narrowUntouched: boolean }): SidebarTab | null {
  if (!s.navOpen || s.panel === null || ctx.suppressed || ctx.narrowUntouched) return null;
  return s.panel;
}
