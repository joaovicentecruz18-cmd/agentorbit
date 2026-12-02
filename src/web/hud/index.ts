// HUD 2D do AgentOrbit: barra lateral, feed de atividades e tooltip. DOM puro.
import { createFeed } from './feed.ts';
import type { Prefs } from './prefs.ts';
import { createSidebar } from './sidebar.ts';
import { createTooltip } from './tooltip.ts';
import type { Hud, HudOptions } from './types.ts';

const THROTTLE_MS = 250; // listas: no máximo ~4×/s
const TICK_MS = 1000; // estados dependem do relógio

export function createHud(opts: HudOptions): Hud {
  const { root, store } = opts;
  let prefs: Prefs = { ...opts.prefs };

  const setPrefs = (patch: Partial<Prefs>): void => {
    prefs = { ...prefs, ...patch };
    opts.onPrefsChange({ ...prefs });
  };

  const sidebar = createSidebar(opts, () => prefs, setPrefs);
  const feed = createFeed(opts, (feedOpen) => setPrefs({ feedOpen }));
  const tooltip = createTooltip(store);
  root.append(sidebar.el, feed.el, tooltip.el);

  let throttle: number | null = null;
  const renderNow = (): void => {
    throttle = null;
    if (document.hidden) return;
    sidebar.render(Date.now());
  };
  const requestRender = (): void => {
    if (throttle === null) throttle = window.setTimeout(renderNow, THROTTLE_MS);
  };

  const unsubStore = store.subscribe((e) => {
    switch (e.type) {
      case 'reset':
        feed.reset();
        requestRender();
        break;
      case 'filter':
        // o filtro pode ter mudado fora do HUD (ex.: pelo store); mantém prefs coerentes
        if (prefs.project !== e.project) prefs = { ...prefs, project: e.project };
        feed.reset();
        sidebar.render(Date.now());
        break;
      case 'config':
        sidebar.syncConfig(e.persisted);
        break;
      case 'event':
        feed.schedule();
        requestRender();
        break;
      case 'update':
      case 'stats':
        requestRender();
        break;
      default:
        break;
    }
  });

  const unsubHover = opts.scene.onHover((t, x, y) => tooltip.hover(t, x, y));

  const interval = window.setInterval(() => {
    if (document.hidden) return;
    sidebar.render(Date.now());
    sidebar.tickLive();
  }, TICK_MS);

  feed.reset();
  sidebar.render(Date.now());

  return {
    dispose() {
      unsubStore();
      unsubHover();
      clearInterval(interval);
      if (throttle !== null) clearTimeout(throttle);
      sidebar.dispose();
      feed.dispose();
      tooltip.dispose();
    },
  };
}
