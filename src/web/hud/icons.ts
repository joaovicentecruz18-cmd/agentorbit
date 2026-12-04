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

/** Setas do botão de recolher a barra lateral (esquerda = recolher, direita = abrir). */
export function chevron(dir: 'left' | 'right'): SVGSVGElement {
  return svgIcon([dir === 'left' ? 'M14.5 6l-6 6 6 6' : 'M9.5 6l6 6-6 6'], 'sb-chevron');
}

/** Marca da barra lateral: órbita com um planeta. */
export function brandMark(): SVGSVGElement {
  return svgIcon(['M12 3.2a8.8 8.8 0 1 0 0 17.6a8.8 8.8 0 0 0 0-17.6z', 'M12 10a2 2 0 1 0 0 4a2 2 0 0 0 0-4z', 'M18.2 5.8l.01 0'], 'sb-mark');
}
