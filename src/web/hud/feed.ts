// Feed de atividades (direita). Atualização em lote e reaproveitamento dos nós.
// Uma linha por ação, com o ator discreto na própria linha; a hora só aparece quando o minuto muda,
// e o começo e o fim da mesma chamada viram uma linha só (ver feed-model.ts).
import type { FeedEvent } from '../../shared/protocol.ts';
import { feedMarks, hiddenStarts } from './feed-model.ts';
import { h, truncate } from './dom.ts';
import { describeEvent, feedActor, formatClock, formatClockShort, formatDuration } from './format.ts';
import { feedIcon } from './icons.ts';
import { FEED_VIEW_LIMIT, feedRows } from './selectors.ts';
import type { HudOptions } from './types.ts';

const BATCH_MS = 200; // no máximo ~5 atualizações por segundo
const DETAIL_MAX = 160; // limite do DOM; o corte visual é por reticências no CSS
const SLOW_MS = 2000; // só mostra a duração de chamadas que demoraram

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
  // "Aguardando atividade do Claude Code" já aparece no centro da tela (#empty): aqui, outra frase
  const empty = h('p', { cls: 'hud-empty', text: 'As ações vão aparecer aqui.' });
  const toggle = h('button', { cls: 'feed-toggle', attrs: { type: 'button', 'aria-controls': 'ao-feed-body' } });
  const body = h('div', { cls: 'feed-body', attrs: { id: 'ao-feed-body', tabindex: '0', role: 'region', 'aria-label': 'Atividades recentes' } }, empty, list);
  const el = h('section', { cls: 'hud-feed', attrs: { 'aria-label': 'Feed de atividades' } }, h('div', { cls: 'feed-head' }, h('span', { cls: 'feed-title', text: 'Atividade' }), toggle), body);

  const nodes = new Map<string, HTMLElement>();
  let timer: number | null = null;
  let open = opts.prefs.feedOpen;
  /** Só anima linhas que chegam depois da primeira desenhada (a carga inicial não pisca). */
  let primed = false;

  function build(ev: FeedEvent, animate: boolean): HTMLElement {
    const d = describeEvent(ev);
    const actor = feedActor(ev);
    const detail = d.detail ? truncate(d.detail, DETAIL_MAX) : '';
    const slow = ev.kind === 'tool_end' && ev.durationMs !== null && ev.durationMs >= SLOW_MS ? formatDuration(ev.durationMs) : '';
    const full = [actor.name, d.what, d.flag, d.detail, slow, formatClock(ev.ts)].filter(Boolean).join(' · ');
    const inner: Node[] = [h('span', { cls: 'f-time', text: formatClockShort(ev.ts) }), feedIcon(d.icon), h('span', { cls: 'f-what', text: d.what })];
    if (d.flag) inner.push(h('span', { cls: 'f-flag', text: d.flag }));
    if (detail) inner.push(h('span', { cls: 'f-detail', text: detail }));
    if (slow) inner.push(h('span', { cls: 'f-took', text: slow }));
    // quem fez, discreto e na própria linha; o nome curto fica oculto de leitores de tela, que leem o completo
    inner.push(
      h(
        'span',
        { cls: `f-actor${actor.main ? ' main' : ''}` },
        h('span', { cls: 'f-actor-name', text: actor.short, attrs: { 'aria-hidden': 'true' } }),
        h('span', { cls: 'sr-only', text: actor.name }),
      ),
    );
    if (d.state) inner.push(h('span', { cls: 'sr-only', text: d.state }));
    let row: HTMLElement;
    if (ev.agent) {
      const agent = ev.agent;
      row = h('button', { cls: `feed-row tone-${d.tone}`, title: full, attrs: { type: 'button' } }, ...inner);
      row.addEventListener('click', () => scene.focusAgent(agent));
    } else {
      row = h('div', { cls: `feed-row static tone-${d.tone}`, title: full }, ...inner);
    }
    const li = h('li', { cls: `feed-item${animate ? ' fresh' : ''}` }, row);
    if (animate) li.addEventListener('animationend', () => li.classList.remove('fresh'), { once: true });
    return li;
  }

  function render(): void {
    timer = null;
    if (!open || document.hidden) return;
    const all = feedRows(store, FEED_VIEW_LIMIT);
    const hidden = hiddenStarts(all);
    const rows = all.filter((r) => !hidden.has(r.uid));
    const marks = feedMarks(rows);
    empty.hidden = rows.length > 0;
    const keep = new Set(rows.map((r) => r.uid));
    for (const [uid, n] of nodes) {
      if (!keep.has(uid)) {
        n.remove();
        nodes.delete(uid);
      }
    }
    // linhas novas de uma só vez (ex.: volta da aba oculta) entram sem animação
    const fresh = rows.reduce((c, r) => c + (nodes.has(r.uid) ? 0 : 1), 0);
    const animate = primed && fresh > 0 && fresh <= 6;
    // percorre da mais nova para a mais antiga: só insere o que falta, sem mexer no resto
    let ref: ChildNode | null = list.firstChild;
    for (let i = 0; i < rows.length; i++) {
      const ev = rows[i] as FeedEvent;
      let n = nodes.get(ev.uid);
      if (!n) {
        n = build(ev, animate);
        nodes.set(ev.uid, n);
      }
      if (n === ref) ref = ref.nextSibling;
      else list.insertBefore(n, ref);
      const m = marks[i];
      n.classList.toggle('show-time', m?.showTime ?? true);
    }
    if (rows.length > 0) primed = true;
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
      primed = false;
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
