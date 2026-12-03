// Barra de controles embaixo no centro: afastar, aproximar, visão geral, pausar e tela cheia.
import { h } from './dom.ts';
import type { HudOptions } from './types.ts';

export type Controls = {
  el: HTMLElement;
  /** Pausa mudou (inclusive pela tecla espaço). */
  setPaused(p: boolean): void;
  dispose(): void;
};

const NS = 'http://www.w3.org/2000/svg';

/** Ícone SVG inline (24x24, traço). Só constantes do código, nunca dados externos. */
function icon(paths: string[]): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const d of paths) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

const ICONS = {
  out: ['M5 12h14'],
  in: ['M5 12h14', 'M12 5v14'],
  overview: ['M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z', 'M12 9a3 3 0 1 0 0 6a3 3 0 0 0 0-6z'],
  pause: ['M9 5v14', 'M15 5v14'],
  play: ['M8 5l11 7-11 7z'],
  full: ['M4 9V4h5', 'M20 9V4h-5', 'M4 15v5h5', 'M20 15v5h-5'],
  exitFull: ['M9 4v5H4', 'M15 4v5h5', 'M9 20v-5H4', 'M15 20v-5h5'],
};

export function createControls(opts: HudOptions): Controls {
  const btn = (name: string, label: string, ic: string[], onClick: () => void): HTMLButtonElement => {
    const b = h('button', { cls: 'ctl-btn', attrs: { type: 'button', 'data-ctl': name, 'aria-label': label, title: label } });
    b.append(icon(ic));
    b.addEventListener('click', onClick);
    return b;
  };

  const out = btn('afastar', 'Afastar a câmera', ICONS.out, () => opts.scene.zoomBy(1.25));
  const zin = btn('aproximar', 'Aproximar a câmera', ICONS.in, () => opts.scene.zoomBy(0.8));
  const over = btn('visao-geral', 'Visão geral (Esc)', ICONS.overview, () => opts.scene.overview());
  const pause = btn('pausar', 'Pausar a animação (espaço)', ICONS.pause, () => opts.setPaused(!opts.isPaused()));
  pause.setAttribute('aria-pressed', 'false');
  const full = btn('tela-cheia', 'Tela cheia', ICONS.full, () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void document.documentElement.requestFullscreen().catch(() => undefined);
  });
  full.setAttribute('aria-pressed', 'false');
  const canFull = typeof document.documentElement.requestFullscreen === 'function' && document.fullscreenEnabled !== false;
  full.hidden = !canFull;

  const el = h('div', { cls: 'hud-controls', attrs: { role: 'toolbar', 'aria-label': 'Controles da câmera' } }, out, zin, over, h('span', { cls: 'ctl-sep', attrs: { 'aria-hidden': 'true' } }), pause, full);
  const buttons = [out, zin, over, pause, full].filter((b) => !b.hidden);

  // setas movem o foco entre os botões (padrão de barra de ferramentas)
  el.addEventListener('keydown', (ev) => {
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    let n = -1;
    if (ev.key === 'ArrowRight') n = (i + 1) % buttons.length;
    else if (ev.key === 'ArrowLeft') n = (i + buttons.length - 1) % buttons.length;
    else if (ev.key === 'Home') n = 0;
    else if (ev.key === 'End') n = buttons.length - 1;
    if (n < 0) return;
    ev.preventDefault();
    buttons[n]?.focus();
  });

  function setPaused(p: boolean): void {
    const label = p ? 'Retomar a animação (espaço)' : 'Pausar a animação (espaço)';
    pause.setAttribute('aria-pressed', String(p));
    pause.setAttribute('aria-label', label);
    pause.title = label;
    pause.replaceChildren(icon(p ? ICONS.play : ICONS.pause));
  }

  function syncFull(): void {
    const on = document.fullscreenElement !== null;
    const label = on ? 'Sair da tela cheia (Esc)' : 'Tela cheia';
    full.setAttribute('aria-pressed', String(on));
    full.setAttribute('aria-label', label);
    full.title = label;
    full.replaceChildren(icon(on ? ICONS.exitFull : ICONS.full));
  }
  document.addEventListener('fullscreenchange', syncFull);

  setPaused(opts.isPaused());
  syncFull();

  return {
    el,
    setPaused,
    dispose() {
      document.removeEventListener('fullscreenchange', syncFull);
      el.remove();
    },
  };
}
