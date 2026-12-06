// Ícones SVG inline do HUD (traço 24x24). Só constantes do código, nunca dados externos.
import type { FeedIcon } from './format.ts';

const NS = 'http://www.w3.org/2000/svg';

/** Desenha um SVG decorativo (aria-hidden) com os caminhos dados. */
export function svgIcon(paths: readonly string[], cls: string): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', cls);
  for (const d of paths) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

const FEED_ICON_PATHS: Record<FeedIcon, readonly string[]> = {
  check: ['M5.5 12.5l4.2 4.2L18.5 7.5'],
  cross: ['M7 7l10 10', 'M17 7L7 17'],
  minus: ['M7 12h10'],
  spark: ['M12 4.5l1.9 5.6 5.6 1.9-5.6 1.9-1.9 5.6-1.9-5.6-5.6-1.9 5.6-1.9z'],
  // anel: um círculo; o CSS desenha só o contorno
  ring: ['M12 8.2a3.8 3.8 0 1 0 0 7.6a3.8 3.8 0 0 0 0-7.6z'],
};

export function feedIcon(kind: FeedIcon): SVGSVGElement {
  return svgIcon(FEED_ICON_PATHS[kind], `f-icon i-${kind}`);
}

/** Ícones das bolinhas do menu (um por assunto) e o X de fechar o painel. */
export type NavIcon = 'agentes' | 'skills' | 'sessoes' | 'historico' | 'ajustes' | 'fechar';

const NAV_ICON_PATHS: Record<NavIcon, readonly string[]> = {
  // planeta com anel
  agentes: ['M12 8.8a3.2 3.2 0 1 0 0 6.4a3.2 3.2 0 0 0 0-6.4z', 'M20.7 7.94A9.6 3.9 -25 1 0 3.3 16.06A9.6 3.9 -25 1 0 20.7 7.94z'],
  // estrela de quatro pontas com uma faísca
  skills: ['M11 6l1.7 4.8 4.8 1.7-4.8 1.7L11 19l-1.7-4.8-4.8-1.7 4.8-1.7z', 'M18.5 4.5v4', 'M16.5 6.5h4'],
  // janela de terminal
  sessoes: ['M4.5 5h15a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z', 'M7 10l3 2.5-3 2.5', 'M12.5 15h4.5'],
  // relógio
  historico: ['M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17z', 'M12 7.5V12l3 2'],
  // três controles deslizantes
  ajustes: ['M4 7h9', 'M17 7h3', 'M15 5a2 2 0 1 0 0 4a2 2 0 0 0 0-4z', 'M4 12h3', 'M11 12h9', 'M9 10a2 2 0 1 0 0 4a2 2 0 0 0 0-4z', 'M4 17h11', 'M19 17h1', 'M17 15a2 2 0 1 0 0 4a2 2 0 0 0 0-4z'],
  fechar: ['M7 7l10 10', 'M17 7L7 17'],
};

export function navIcon(kind: NavIcon, cls: string): SVGSVGElement {
  return svgIcon(NAV_ICON_PATHS[kind], cls);
}

/** Marca do menu: órbita com um planeta. */
export function brandMark(): SVGSVGElement {
  return svgIcon(['M12 3.2a8.8 8.8 0 1 0 0 17.6a8.8 8.8 0 0 0 0-17.6z', 'M12 10a2 2 0 1 0 0 4a2 2 0 0 0 0-4z', 'M18.2 5.8l.01 0'], 'sb-mark');
}
