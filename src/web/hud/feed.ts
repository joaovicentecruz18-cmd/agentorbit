// Feed de atividades (direita). Atualização em lote e reaproveitamento dos nós.
import type { FeedEvent } from '../../shared/protocol.ts';
import { h, truncate } from './dom.ts';
import { describeEvent, formatClock } from './format.ts';
import { FEED_VIEW_LIMIT, feedRows } from './selectors.ts';
import type { HudOptions } from './types.ts';

const BATCH_MS = 200; // no máximo ~5 atualizações por segundo
const DETAIL_MAX = 80;

export type Feed = {
  el: HTMLElement;
  /** Pede atualização em lote. */
  schedule(): void;
  /** Refaz do zero (reset/filtro). */
  reset(): void;
  setOpen(open: boolean): void;
  dispose(): void;
};

export function createFeed(opts: HudOptions, onToggle: (open: boolean) => void): Feed {
  const { store, scene } = opts;
  const list = h('ul', { cls: 'feed-list', attrs: { 'aria-label': 'Atividades recentes' } });
  const empty = h('p', { cls: 'hud-empty', text: 'Aguardando atividade do Claude Code' });
  const toggle = h('button', { cls: 'feed-toggle', attrs: { type: 'button', 'aria-controls': 'ao-feed-body' } });
  const body = h('div', { cls: 'feed-body', attrs: { id: 'ao-feed-body' } }, empty, list);
  const el = h('section', { cls: 'hud-feed', attrs: { 'aria-label': 'Feed de atividades' } }, h('div', { cls: 'feed-head' }, h('span', { text: 'Atividade' }), toggle), body);

  const nodes = new Map<string, HTMLElement>();
  let timer: number | null = null;
  let open = opts.prefs.feedOpen;

  function build(ev: FeedEvent): HTMLElement {
    const d = describeEvent(ev);
    const detail = d.detail ? truncate(d.detail, DETAIL_MAX) : '';
    const full = [d.who, d.what, d.detail].filter(Boolean).join(' · ');
    const inner: Node[] = [
      h('span', { cls: 'f-time', text: formatClock(ev.ts) }),
      h('span', { cls: 'f-who', text: d.who }),
      h('span', { cls: 'f-what', text: d.what }),
    ];
    if (detail) inner.push(h('span', { cls: 'f-detail', text: detail }));
    let row: HTMLElement;
    if (ev.agent) {
      const agent = ev.agent;
      row = h('button', { cls: `feed-row tone-${d.tone}`, title: full, attrs: { type: 'button' } }, ...inner);
      row.addEventListener('click', () => scene.focusAgent(agent));
    } else {
      row = h('div', { cls: `feed-row static tone-${d.tone}`, title: full }, ...inner);
    }
    return h('li', {}, row);
  }

  function render(): void {
    timer = null;
    if (!open || document.hidden) return;
    const rows = feedRows(store, FEED_VIEW_LIMIT);
    empty.hidden = rows.length > 0;
    const keep = new Set(rows.map((r) => r.uid));
    for (const [uid, n] of nodes) {
      if (!keep.has(uid)) {
        n.remove();
        nodes.delete(uid);
      }
    }
    // percorre da mais nova para a mais antiga: só insere o que falta, sem mexer no resto
    let ref: ChildNode | null = list.firstChild;
    for (const ev of rows) {
      let n = nodes.get(ev.uid);
      if (!n) {
        n = build(ev);
        nodes.set(ev.uid, n);
      }
      if (n === ref) ref = ref.nextSibling;
      else list.insertBefore(n, ref);
    }
  }

  function applyOpen(): void {
    body.hidden = !open;
    el.classList.toggle('collapsed', !open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? 'Recolher' : 'Mostrar';
    toggle.setAttribute('aria-label', open ? 'Recolher o feed de atividades' : 'Mostrar o feed de atividades');
  }

  toggle.addEventListener('click', () => {
    open = !open;
    applyOpen();
    onToggle(open);
    if (open) render();
  });
  applyOpen();

  return {
    el,
    schedule() {
      if (timer === null) timer = window.setTimeout(render, BATCH_MS);
    },
    reset() {
      list.replaceChildren();
      nodes.clear();
      render();
    },
    setOpen(o) {
      open = o;
      applyOpen();
      if (open) render();
    },
    dispose() {
      if (timer !== null) clearTimeout(timer);
      el.remove();
    },
  };
}
