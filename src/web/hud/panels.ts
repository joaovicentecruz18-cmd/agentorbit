// Abas Agentes, Sessões e Histórico da barra lateral.
import type { Store } from '../state/store.ts';
import { h, replaceKeepFocus } from './dom.ts';
import { formatAgo, formatClock, formatDuration, modelLabel, STATUS_LABEL, TASK_STATUS_LABEL } from './format.ts';
import { agentRows, beltRows, historyRows, projectOptions, sessionRows, skillRows } from './selectors.ts';
import type { SceneControls } from './types.ts';

export type Panel = {
  el: HTMLElement;
  /** now = Date.now() local. */
  render(now: number): void;
};

function emptyMsg(text: string): HTMLElement {
  return h('p', { cls: 'hud-empty', text });
}

export function createAgentsPanel(store: Store, scene: SceneControls): Panel {
  const list = h('div', { cls: 'hud-list' });
  const beltList = h('div', { cls: 'hud-list belt-list', attrs: { id: 'belt-list' } });
  const toggle = h('button', { cls: 'belt-toggle', attrs: { type: 'button', 'aria-controls': 'belt-list', 'aria-expanded': 'true' } });
  const beltSection = h('section', { cls: 'belt-section' }, toggle, beltList);
  beltSection.hidden = true;
  const skillList = h('div', { cls: 'hud-list belt-list', attrs: { id: 'skill-list' } });
  const skillToggle = h('button', { cls: 'belt-toggle', attrs: { type: 'button', 'aria-controls': 'skill-list', 'aria-expanded': 'true' } });
  const skillSection = h('section', { cls: 'belt-section skill-section' }, skillToggle, skillList);
  const el = h('div', { cls: 'hud-panel-inner' }, list, skillSection, beltSection);
  let skillOpen = true;
  let skillSig = '';
  let beltOpen = true;
  let beltDirty = true;
  let lastSig = '';

  // a lista do cinturão só se refaz quando o catálogo ou o conjunto de planetas muda
  store.subscribe((e) => {
    if (e.type === 'reset' || e.type === 'catalog' || (e.type === 'event' && e.newAgents.length > 0)) beltDirty = true;
  });
  toggle.addEventListener('click', () => {
    beltOpen = !beltOpen;
    beltDirty = true;
    panel.render(Date.now());
  });

  skillToggle.addEventListener('click', () => {
    skillOpen = !skillOpen;
    skillSig = '';
    panel.render(Date.now());
  });

  function renderSkills(now: number): void {
    const rows = skillRows(store, now);
    const sig = JSON.stringify([skillOpen, rows]);
    if (sig === skillSig) return;
    skillSig = sig;
    skillToggle.setAttribute('aria-expanded', String(skillOpen));
    skillToggle.replaceChildren(h('span', { cls: 'chev', text: '▾', attrs: { 'aria-hidden': 'true' } }), h('span', { text: `Skills (${rows.length})` }));
    skillList.hidden = !skillOpen;
    if (!skillOpen) return;
    if (rows.length === 0) {
      replaceKeepFocus(skillList, [emptyMsg('Nenhuma skill instalada ou usada ainda. As skills ficam em ~/.claude/skills.')]);
      return;
    }
    replaceKeepFocus(
      skillList,
      rows.map((r) => {
        const errs = r.errors > 0 ? `${r.errors} ${r.errors === 1 ? 'erro' : 'erros'}` : '';
        const label = `Focar a skill ${r.name}, ${r.sub}${r.installed ? '' : ', plugin ou projeto'}${errs ? `, ${errs}` : ''}`;
        const btn = h(
          'button',
          { cls: 'hud-row belt-row skill-row', attrs: { type: 'button', 'data-key': r.name, 'aria-label': label } },
          h(
            'span',
            { cls: 'row-head' },
            r.running > 0 ? h('span', { cls: 'status-dot s-active', attrs: { 'aria-hidden': 'true' } }) : null,
            h('span', { cls: 'row-title', text: r.name }),
            r.installed ? null : h('span', { cls: 'skill-tag', text: 'plugin ou projeto', title: 'Não está em ~/.claude/skills' }),
          ),
          h('span', { cls: 'row-sub', text: r.sub }),
          errs ? h('span', { cls: 'row-sub err', text: errs }) : null,
        );
        btn.addEventListener('click', () => scene.focusSkill(r.name));
        return btn;
      }),
    );
  }

  function renderBelt(): void {
    if (!beltDirty) return;
    beltDirty = false;
    const rows = beltRows(store);
    beltSection.hidden = rows.length === 0;
    if (rows.length === 0) return;
    toggle.setAttribute('aria-expanded', String(beltOpen));
    toggle.replaceChildren(h('span', { cls: 'chev', text: '▾', attrs: { 'aria-hidden': 'true' } }), h('span', { text: `Disponíveis — nunca usados (${rows.length})` }));
    beltList.hidden = !beltOpen;
    if (!beltOpen) return;
    replaceKeepFocus(
      beltList,
      rows.map((r) => {
        const btn = h(
          'button',
          { cls: 'hud-row belt-row', attrs: { type: 'button', 'data-key': r.name, 'aria-label': `Focar o agente ${r.name}, nunca usado` } },
          h('span', { cls: 'row-head' }, h('span', { cls: 'row-title', text: r.name })),
          h('span', { cls: 'row-sub', text: `${modelLabel(r.model)} · nunca usado` }),
        );
        btn.addEventListener('click', () => scene.focusAgent(r.name));
        return btn;
      }),
    );
  }

  const panel: Panel = {
    el,
    render(now) {
      renderBelt();
      renderSkills(now);
      const rows = agentRows(store, now);
      const sig = JSON.stringify(rows);
      if (sig === lastSig) return;
      lastSig = sig;
      if (rows.length === 0) {
        replaceKeepFocus(list, [emptyMsg('Nenhum subagente ainda. Os planetas aparecem quando o Claude Code usar um subagente.')]);
        return;
      }
      replaceKeepFocus(
        list,
        rows.map((r) => {
          const btn = h(
            'button',
            { cls: 'hud-row agent-row', attrs: { type: 'button', 'data-key': r.name, 'aria-label': `Focar o planeta ${r.name}` } },
            h(
              'span',
              { cls: 'row-head' },
              h('span', { cls: `status-dot s-${r.status}`, attrs: { 'aria-hidden': 'true' } }),
              h('span', { cls: 'row-title', text: r.name }),
              r.key !== null ? h('kbd', { text: String(r.key), title: `Atalho: tecla ${r.key}` }) : null,
            ),
            h('span', { cls: 'row-sub', text: `${STATUS_LABEL[r.status]} · ${modelLabel(r.model)}` }),
            h('span', { cls: 'row-sub', text: `${r.running} em execução · total ${r.totalTasks}` }),
            r.totalErrors > 0 ? h('span', { cls: 'row-sub err', text: `${r.totalErrors} ${r.totalErrors === 1 ? 'erro' : 'erros'}` }) : null,
          );
          btn.addEventListener('click', () => scene.focusAgent(r.name));
          return btn;
        }),
      );
    },
  };
  return panel;
}

export function createSessionsPanel(store: Store, onProject: (project: string | null) => void): Panel {
  const select = h('select', { cls: 'hud-select', attrs: { 'aria-label': 'Filtrar por projeto' } });
  select.addEventListener('change', () => onProject(select.value === '' ? null : select.value));
  const list = h('div', { cls: 'hud-list' });
  const el = h('div', { cls: 'hud-panel-inner' }, h('label', { cls: 'hud-field' }, h('span', { text: 'Projeto' }), select), list);
  let lastSig = '';
  let lastOptSig = '';

  function syncOptions(): void {
    const opts = projectOptions(store);
    // o projeto filtrado pode ainda não constar na lista (antes do snapshot)
    const f = store.projectFilter;
    if (f !== null && !opts.some((o) => o.value === f)) opts.push({ value: f, label: f, running: 0 });
    const sig = JSON.stringify([opts, f]);
    if (sig === lastOptSig) return;
    lastOptSig = sig;
    select.replaceChildren(
      ...opts.map((o) => {
        const opt = h('option', { text: `${o.label} (${o.running} em execução)` });
        opt.value = o.value ?? '';
        return opt;
      }),
    );
    select.value = f ?? '';
  }

  return {
    el,
    render(now) {
      syncOptions();
      const rows = sessionRows(store, now);
      const srv = now + store.clockOffset;
      const sig = JSON.stringify([rows, rows.map((r) => formatAgo(r.startedAt, srv))]);
      if (sig === lastSig) return;
      lastSig = sig;
      if (rows.length === 0) {
        replaceKeepFocus(list, [emptyMsg('Aguardando atividade do Claude Code')]);
        return;
      }
      replaceKeepFocus(
        list,
        rows.map((r) =>
          h(
            'div',
            { cls: 'hud-row static', attrs: { 'data-key': r.id } },
            h(
              'span',
              { cls: 'row-head' },
              h('span', { cls: `status-dot sess-${r.state}`, attrs: { 'aria-hidden': 'true' } }),
              h('span', { cls: 'row-title', text: r.project ?? 'projeto desconhecido' }),
              h('span', { cls: 'row-tag', text: r.state }),
            ),
            h('span', { cls: 'row-sub', text: `início ${formatAgo(r.startedAt, srv)} · ${modelLabel(r.model)}` }),
            h('span', { cls: 'row-sub', text: `${r.runningTasks} ${r.runningTasks === 1 ? 'tarefa em execução' : 'tarefas em execução'}` }),
          ),
        ),
      );
    },
  };
}

export function createHistoryPanel(store: Store): Panel {
  const list = h('div', { cls: 'hud-list' });
  const expanded = new Set<string>();
  let lastSig = '';
  const panel: Panel = {
    el: list,
    render(now) {
      const rows = historyRows(store);
      const srv = now + store.clockOffset;
      const sig = JSON.stringify([rows, [...expanded], rows.map((r) => formatAgo(r.endedAt ?? r.lastEventAt, srv))]);
      if (sig === lastSig) return;
      lastSig = sig;
      if (rows.length === 0) {
        replaceKeepFocus(list, [emptyMsg('Nenhuma tarefa concluída ainda.')]);
        return;
      }
      replaceKeepFocus(
        list,
        rows.map((t) => {
          const open = expanded.has(t.id);
          const btn = h(
            'button',
            { cls: 'hud-row history-row', attrs: { type: 'button', 'data-key': t.id, 'aria-expanded': String(open) } },
            h(
              'span',
              { cls: 'row-head' },
              h('span', { cls: 'row-title', text: t.agent }),
              h('span', { cls: `row-tag${t.status === 'error' ? ' err' : ''}`, text: TASK_STATUS_LABEL[t.status] }),
            ),
            h('span', { cls: 'row-sub', text: `${t.project ?? 'projeto desconhecido'} · ${formatDuration(t.durationMs)} · ${formatAgo(t.endedAt ?? t.lastEventAt, srv)}` }),
          );
          btn.addEventListener('click', () => {
            if (expanded.has(t.id)) expanded.delete(t.id);
            else expanded.add(t.id);
            lastSig = '';
            panel.render(Date.now());
          });
          const wrap = h('div', { cls: 'history-item' }, btn);
          if (open) {
            wrap.append(
              h(
                'dl',
                { cls: 'hud-details' },
                ...detail('Descrição', t.description ?? 'sem descrição'),
                ...detail('Modelo', modelLabel(t.model)),
                ...detail('Chamadas de ferramenta', String(t.toolCalls)),
                ...detail('Início', formatClock(t.startedAt)),
                ...detail('Fim', t.endedAt !== null ? formatClock(t.endedAt) : '—'),
                ...detail('Sessão', t.sessionId.slice(0, 8)),
              ),
            );
          }
          return wrap;
        }),
      );
    },
  };
  return panel;
}

function detail(label: string, value: string): HTMLElement[] {
  return [h('dt', { text: label }), h('dd', { text: value })];
}
