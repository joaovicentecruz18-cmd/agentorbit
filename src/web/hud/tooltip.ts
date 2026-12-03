// Tooltip do hover na cena (planeta, lua, cometa, buraco negro).
import type { HoverTarget } from '../scene/types.ts';
import type { Store } from '../state/store.ts';
import { h } from './dom.ts';
import { currentAction, formatDuration, modelLabel, STATUS_LABEL, TASK_STATUS_LABEL } from './format.ts';
import { beltTooltip, openSessions, sessionTooltip, skillTooltip } from './selectors.ts';

export type Tooltip = {
  el: HTMLElement;
  /** Passe ao scene.onHover. */
  hover(target: HoverTarget | null, x: number, y: number): void;
  dispose(): void;
};

const MARGIN = 14;

export function createTooltip(store: Store): Tooltip {
  const el = h('div', { cls: 'hud-tooltip', attrs: { role: 'tooltip' } });
  el.hidden = true;
  let target: HoverTarget | null = null;
  let x = 0;
  let y = 0;
  let timer: number | null = null;

  const line = (label: string, value: string): HTMLElement => h('div', { cls: 'tt-line' }, h('span', { cls: 'tt-k', text: label }), h('span', { cls: 'tt-v', text: value }));

  function content(): HTMLElement[] | null {
    if (!target) return null;
    const now = Date.now();
    if (target.kind === 'planet') {
      const a = store.agents.get(target.agent);
      if (!a) return null;
      return [
        h('div', { cls: 'tt-title', text: a.name }),
        line('Modelo', modelLabel(a.model)),
        line('Status', STATUS_LABEL[store.agentStatus(a.name, now)]),
        line('Em execução', `${a.running} · total ${a.totalTasks}`),
        line('Erros', String(a.totalErrors)),
      ];
    }
    if (target.kind === 'belt') {
      const b = beltTooltip(store, target.agent);
      if (!b) return null;
      return [
        h('div', { cls: 'tt-title', text: b.title }),
        line('Modelo', modelLabel(b.model)),
        line('Status', b.status),
        h('div', { cls: 'tt-note', text: b.note }),
      ];
    }
    if (target.kind === 'moon') {
      const t = store.tasks.get(target.taskId);
      if (!t) return null;
      const agentModel = store.agents.get(t.agent)?.model ?? null;
      const dur = t.status === 'running' ? now + store.clockOffset - t.startedAt : t.durationMs;
      return [
        h('div', { cls: 'tt-title', text: t.agent }),
        line('Modelo', modelLabel(t.model ?? agentModel)),
        line('Projeto', t.project ?? 'desconhecido'),
        line('Descrição', t.description ?? 'sem descrição'),
        line('Situação', t.status === 'running' ? currentAction(t) : TASK_STATUS_LABEL[t.status]),
        line('Duração', formatDuration(dur)),
      ];
    }
    if (target.kind === 'skill') {
      const t = skillTooltip(store, target.name, now);
      if (!t) return null;
      const out: HTMLElement[] = [
        h('div', { cls: 'tt-title', text: t.title }),
        h('div', { cls: 'tt-note', text: t.origin }),
        line('Usos', t.uses),
        line('Erros', t.errors),
        line('Último uso', t.lastUse),
      ];
      if (t.running) out.push(h('div', { cls: 'tt-note tt-live', text: 'rodando agora' }));
      return out;
    }
    if (target.kind === 'session') {
      const t = sessionTooltip(store, target.sessionId, now);
      if (!t) return null;
      return [
        h('div', { cls: 'tt-title', text: t.title }),
        line('Projeto', t.project),
        h('div', { cls: 'tt-note', text: t.started }),
        h('div', { cls: 'tt-note', text: t.lastEvent }),
        line('Situação', t.state),
      ];
    }
    return [
      h('div', { cls: 'tt-title', text: 'Agente principal' }),
      line('Sessões ativas', String(openSessions(store, now))),
      line('Eventos/min', store.eventsPerMin.toFixed(0)),
    ];
  }

  function refresh(): void {
    const c = content();
    if (!c) {
      el.hidden = true;
      return;
    }
    el.replaceChildren(...c);
    el.hidden = false;
    place();
  }

  function place(): void {
    const w = el.offsetWidth;
    const hh = el.offsetHeight;
    let left = x + MARGIN;
    let top = y + MARGIN;
    if (left + w > innerWidth - 4) left = Math.max(4, x - MARGIN - w);
    if (top + hh > innerHeight - 4) top = Math.max(4, y - MARGIN - hh);
    // nunca sai da tela, nem em janelas muito pequenas
    left = Math.min(Math.max(4, left), Math.max(4, innerWidth - w - 4));
    top = Math.min(Math.max(4, top), Math.max(4, innerHeight - hh - 4));
    el.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }

  function stop(): void {
    if (timer !== null) clearInterval(timer);
    timer = null;
  }

  return {
    el,
    hover(t, cx, cy) {
      x = cx;
      y = cy;
      const same = t !== null && target !== null && JSON.stringify(t) === JSON.stringify(target);
      target = t;
      if (!t) {
        el.hidden = true;
        stop();
        return;
      }
      if (same && !el.hidden) place();
      else refresh();
      // duração ao vivo e demais números: ~4×/s enquanto visível
      if (timer === null) timer = window.setInterval(() => (document.hidden ? undefined : refresh()), 250);
    },
    dispose() {
      stop();
      el.remove();
    },
  };
}
