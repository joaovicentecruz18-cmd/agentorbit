// Tooltip do hover na cena (planeta, lua, cometa, buraco negro).
import type { HoverTarget } from '../scene/types.ts';
import type { Store } from '../state/store.ts';
import { h } from './dom.ts';
import { currentAction, formatDuration, modelLabel, STATUS_LABEL, TASK_STATUS_LABEL } from './format.ts';
import { agentDescriptionView, beltTooltip, openSessions, sessionTooltip, skillDescriptionView, skillTooltip, tooltipDescription } from './selectors.ts';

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

  /** Grade de duas colunas: rótulos alinhados à esquerda, valores logo ao lado, na mesma fonte. */
  const grid = (...lines: ReadonlyArray<readonly [label: string, value: string]>): HTMLElement =>
    h('dl', { cls: 'tt-grid' }, ...lines.flatMap(([label, value]) => [h('dt', { cls: 'tt-k', text: label }), h('dd', { cls: 'tt-v', text: value })]));
  const title = (text: string): HTMLElement => h('div', { cls: 'tt-title', text });
  /** Linha "Função" (descrição cortada em ~120 caracteres, o texto inteiro fica no painel); some quando não há descrição. */
  const func = (text: string | null): HTMLElement | null => (text === null ? null : h('div', { cls: 'tt-func' }, h('span', { cls: 'tt-k', text: 'Função' }), ' ', h('span', { text })));
  const out = (...parts: Array<HTMLElement | null>): HTMLElement[] => parts.filter((p): p is HTMLElement => p !== null);

  function content(): HTMLElement[] | null {
    if (!target) return null;
    const now = Date.now();
    if (target.kind === 'planet') {
      const a = store.agents.get(target.agent);
      if (!a) return null;
      return out(
        title(a.name),
        grid(
          ['Modelo', modelLabel(a.model)],
          ['Situação', STATUS_LABEL[store.agentStatus(a.name, now)]],
          ['Tarefas', `${a.running} em execução · ${a.totalTasks} no total`],
          ['Erros', String(a.totalErrors)],
        ),
        func(tooltipDescription(agentDescriptionView(store, a.name))),
      );
    }
    if (target.kind === 'belt') {
      const b = beltTooltip(store, target.agent);
      if (!b) return null;
      return out(
        title(b.title),
        grid(['Modelo', modelLabel(b.model)], ['Situação', b.status]),
        func(tooltipDescription(agentDescriptionView(store, target.agent))),
        h('div', { cls: 'tt-note', text: b.note }),
      );
    }
    if (target.kind === 'moon') {
      const t = store.tasks.get(target.taskId);
      if (!t) return null;
      const agentModel = store.agents.get(t.agent)?.model ?? null;
      const dur = t.status === 'running' ? now + store.clockOffset - t.startedAt : t.durationMs;
      return [
        title(`Tarefa de ${t.agent}`),
        grid(
          ['Modelo', modelLabel(t.model ?? agentModel)],
          ['Projeto', t.project ?? 'desconhecido'],
          ['Descrição', t.description ?? 'sem descrição'],
          ['Situação', t.status === 'running' ? currentAction(t) : TASK_STATUS_LABEL[t.status]],
          ['Duração', formatDuration(dur)],
        ),
      ];
    }
    if (target.kind === 'skill') {
      const t = skillTooltip(store, target.name, now);
      if (!t) return null;
      const skill = store.skills.get(target.name);
      return out(
        title(t.title),
        h('div', { cls: 'tt-note', text: t.origin }),
        grid(['Usos', t.uses], ['Erros', t.errors], ['Último uso', t.lastUse]),
        skill ? func(tooltipDescription(skillDescriptionView(skill))) : null,
        t.running ? h('div', { cls: 'tt-note tt-live', text: 'rodando agora' }) : null,
      );
    }
    if (target.kind === 'session') {
      const t = sessionTooltip(store, target.sessionId, now);
      if (!t) return null;
      return [title(t.title), grid(['Projeto', t.project], ['Começou', t.started], ['Último evento', t.lastEvent], ['Situação', t.state])];
    }
    return [title('Agente principal'), grid(['Sessões ativas', String(openSessions(store, now))], ['Eventos por minuto', store.eventsPerMin.toFixed(0)])];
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
