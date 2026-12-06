// Painéis do menu lateral: Agentes, Skills, Sessões e Histórico (Ajustes fica em settings.ts).
import type { Store } from '../state/store.ts';
import { h, replaceKeepFocus } from './dom.ts';
import { agentSummary, formatAgo, formatClock, historyLabels, modelLabel, TASK_STATUS_LABEL } from './format.ts';
import { pluralize } from './friendly.ts';
import { agentRows, beltRows, historyRows, isWorking, orderAgentRows, projectOptions, sessionRows, skillRows, type AgentRow, type DescriptionView } from './selectors.ts';
import type { SceneControls } from './types.ts';

export type Panel = {
  el: HTMLElement;
  /** now = Date.now() local. */
  render(now: number): void;
};

function emptyMsg(text: string): HTMLElement {
  return h('p', { cls: 'hud-empty', text });
}

const SKILL_ORIGIN_INSTALLED = 'instalada em ~/.claude/skills';
const SKILL_ORIGIN_OTHER = 'plugin ou projeto (não está em ~/.claude/skills)';

/**
 * "Um aberto por vez" de um painel: guarda o NOME aberto (a lista se refaz a cada mudança, mas o nome continua
 * valendo) e quem acabou de abrir, que é o único a animar (as refeitas seguintes não piscam).
 */
type OpenState = { readonly open: string | null; readonly fresh: string | null; toggle(name: string): void; settle(): void };

function createOpenState(): OpenState {
  let open: string | null = null;
  let fresh: string | null = null;
  return {
    get open() {
      return open;
    },
    get fresh() {
      return fresh;
    },
    toggle(name) {
      open = open === name ? null : name;
      fresh = open;
    },
    settle() {
      fresh = null;
    },
  };
}

/** Aviso de "sem descrição": o que está entre crases vira <code>. Só para as mensagens fixas, nunca para texto do servidor. */
function noticeNodes(text: string): Array<string | HTMLElement> {
  return text.split('`').map((part, i) => (i % 2 === 1 ? h('code', { text: part }) : part));
}

/** Bloco da descrição, logo abaixo da linha. O texto do servidor entra só por textContent. */
function descBlock(id: string, d: DescriptionView, fresh: boolean): HTMLElement {
  const p = h('p', { cls: d.empty ? 'desc-text is-empty' : 'desc-text' });
  if (d.empty) p.append(...noticeNodes(d.text));
  else p.textContent = d.text;
  return h('div', { cls: fresh ? 'desc-block is-opening' : 'desc-block', attrs: { id } }, h('div', { cls: 'desc-body' }, p));
}

/**
 * Linha clicável + (se for a aberta) o bloco da descrição embaixo. A linha ganha aria-expanded e aria-controls;
 * o bloco só existe no DOM enquanto está aberto.
 */
function withDescription(btn: HTMLButtonElement, name: string, id: string, d: DescriptionView, st: OpenState): HTMLElement {
  const open = st.open === name;
  btn.setAttribute('aria-expanded', String(open));
  btn.setAttribute('aria-controls', id);
  if (open) btn.classList.add('is-open');
  const item = h('div', { cls: 'hud-item' }, btn);
  if (open) item.append(descBlock(id, d, st.fresh === name));
  return item;
}

/**
 * Linha compacta do agente: ponto de estado, nome e modelo discreto. As contagens só aparecem
 * quando há algo a dizer (tarefas em execução ou erros); o resto fica na dica (title).
 * O atalho 1–9 (ordem das órbitas, não da lista) só aparece ao passar o mouse ou focar.
 */
function agentRowEl(r: AgentRow): HTMLButtonElement {
  const summary = agentSummary(r);
  const shortcut = r.key !== null ? `Atalho: tecla ${r.key}` : '';
  const extras: Node[] = [];
  if (r.running > 0) extras.push(h('span', { cls: 'sub-live', text: `${r.running} em execução` }));
  if (r.totalErrors > 0) {
    if (extras.length > 0) extras.push(document.createTextNode(' · '));
    extras.push(h('span', { cls: 'sub-err', text: pluralize(r.totalErrors, 'erro', 'erros') }));
  }
  return h(
    'button',
    {
      cls: `hud-row agent-row ${isWorking(r.status) ? 'is-working' : 'is-idle'}`,
      title: [summary, shortcut].filter(Boolean).join(' · '),
      attrs: { type: 'button', 'data-key': r.name, 'aria-label': `Focar o planeta ${r.name} e mostrar ou esconder a descrição. ${[summary, shortcut].filter(Boolean).join('. ')}` },
    },
    h(
      'span',
      { cls: 'row-head' },
      h('span', { cls: `status-dot s-${r.status}`, attrs: { 'aria-hidden': 'true' } }),
      h('span', { cls: 'row-title', text: r.name }),
      r.model ? h('span', { cls: 'row-meta', text: modelLabel(r.model) }) : null,
      r.key !== null ? h('kbd', { cls: 'row-key', text: String(r.key), attrs: { 'aria-hidden': 'true' } }) : null,
    ),
    extras.length > 0 ? h('span', { cls: 'row-sub' }, ...extras) : null,
  );
}

export function createAgentsPanel(store: Store, scene: SceneControls): Panel {
  const list = h('div', { cls: 'hud-list' });
  const beltList = h('div', { cls: 'hud-list belt-list', attrs: { id: 'belt-list' } });
  const toggle = h('button', { cls: 'belt-toggle', attrs: { type: 'button', 'aria-controls': 'belt-list', 'aria-expanded': 'true' } });
  const beltSection = h('section', { cls: 'belt-section' }, toggle, beltList);
  beltSection.hidden = true;
  const el = h('div', { cls: 'hud-panel-inner' }, list, beltSection);
  let beltOpen = true;
  let beltDirty = true;
  let lastSig = '';
  // um só agente com a descrição aberta no painel inteiro (planetas e "Disponíveis" juntos)
  const descOpen = createOpenState();

  // a lista do cinturão só se refaz quando o catálogo ou o conjunto de planetas muda
  store.subscribe((e) => {
    if (e.type === 'reset' || e.type === 'catalog' || (e.type === 'event' && e.newAgents.length > 0)) beltDirty = true;
  });
  toggle.addEventListener('click', () => {
    beltOpen = !beltOpen;
    beltDirty = true;
    panel.render(Date.now());
  });

  /** Abre (ou fecha) a descrição do agente; as duas listas se refazem porque o aberto pode estar em qualquer uma. */
  function toggleDescription(name: string): void {
    descOpen.toggle(name);
    lastSig = '';
    beltDirty = true;
    panel.render(Date.now());
    descOpen.settle();
  }

  function renderBelt(): void {
    if (!beltDirty) return;
    beltDirty = false;
    const rows = beltRows(store);
    beltSection.hidden = rows.length === 0;
    if (rows.length === 0) {
      beltList.replaceChildren(); // sem linhas velhas escondidas (nem blocos de descrição abertos) no DOM
      return;
    }
    toggle.setAttribute('aria-expanded', String(beltOpen));
    toggle.replaceChildren(h('span', { cls: 'chev', text: '▾', attrs: { 'aria-hidden': 'true' } }), h('span', { text: `Disponíveis — nunca usados (${rows.length})` }));
    beltList.hidden = !beltOpen;
    if (!beltOpen) {
      beltList.replaceChildren();
      return;
    }
    replaceKeepFocus(
      beltList,
      rows.map((r, i) => {
        const btn = h(
          'button',
          { cls: 'hud-row belt-row', attrs: { type: 'button', 'data-key': r.name, 'aria-label': `Focar o agente ${r.name}, nunca usado, e mostrar ou esconder a descrição` } },
          h('span', { cls: 'row-head' }, h('span', { cls: 'row-title', text: r.name, title: r.name })),
          h('span', { cls: 'row-sub', text: `${modelLabel(r.model)} · nunca usado` }),
        );
        btn.addEventListener('click', () => {
          scene.focusAgent(r.name);
          toggleDescription(r.name);
        });
        return withDescription(btn, r.name, `ao-desc-belt-${i}`, r.description, descOpen);
      }),
    );
  }

  const panel: Panel = {
    el,
    render(now) {
      renderBelt();
      const rows = orderAgentRows(agentRows(store, now));
      // a assinatura ignora o horário do último evento: só refaz a lista quando algo visível muda
      const sig = JSON.stringify([descOpen.open, rows.map(({ lastEventAt: _t, ...r }) => r)]);
      if (sig === lastSig) return;
      lastSig = sig;
      if (rows.length === 0) {
        replaceKeepFocus(list, [emptyMsg('Nenhum subagente ainda. Os planetas aparecem quando o Claude Code usar um subagente.')]);
        return;
      }
      replaceKeepFocus(
        list,
        rows.map((r, i) => {
          const btn = agentRowEl(r);
          btn.addEventListener('click', () => {
            scene.focusAgent(r.name);
            toggleDescription(r.name);
          });
          return withDescription(btn, r.name, `ao-desc-agent-${i}`, r.description, descOpen);
        }),
      );
    },
  };
  return panel;
}

/** Skills instaladas e usadas: assunto próprio do menu (antes era uma seção da aba Agentes). */
export function createSkillsPanel(store: Store, scene: SceneControls): Panel {
  const count = h('p', { cls: 'hud-count' });
  const list = h('div', { cls: 'hud-list' });
  const el = h('div', { cls: 'hud-panel-inner' }, count, list);
  let lastSig = '';
  // uma só skill com a descrição aberta; o nome sobrevive às atualizações da lista
  const descOpen = createOpenState();
  const panel: Panel = {
    el,
    render(now) {
      const rows = skillRows(store, now);
      const sig = JSON.stringify([descOpen.open, rows]);
      if (sig === lastSig) return;
      lastSig = sig;
      count.hidden = rows.length === 0;
      count.textContent = pluralize(rows.length, 'skill', 'skills');
      if (rows.length === 0) {
        replaceKeepFocus(list, [emptyMsg('Nenhuma skill instalada ou usada ainda. As skills ficam em ~/.claude/skills.')]);
        return;
      }
      // a etiqueta de origem só informa quando a lista mistura origens; senão a origem fica na dica (title)
      const mixedOrigins = rows.some((r) => r.installed) && rows.some((r) => !r.installed);
      replaceKeepFocus(
        list,
        rows.map((r, i) => {
          const errs = r.errors > 0 ? `${r.errors} ${r.errors === 1 ? 'erro' : 'erros'}` : '';
          const label = `Focar a skill ${r.name}, ${r.sub}${r.installed ? '' : ', plugin ou projeto'}${errs ? `, ${errs}` : ''}, e mostrar ou esconder a descrição`;
          const btn = h(
            'button',
            { cls: 'hud-row belt-row skill-row', title: `${r.name}: ${r.installed ? SKILL_ORIGIN_INSTALLED : SKILL_ORIGIN_OTHER}`, attrs: { type: 'button', 'data-key': r.name, 'aria-label': label } },
            h(
              'span',
              { cls: 'row-head' },
              r.running > 0 ? h('span', { cls: 'status-dot s-active', attrs: { 'aria-hidden': 'true' } }) : null,
              h('span', { cls: 'row-title', text: r.name }),
              mixedOrigins && !r.installed ? h('span', { cls: 'skill-tag', text: 'plugin ou projeto' }) : null,
            ),
            h('span', { cls: 'row-sub' }, r.sub, errs ? ' · ' : null, errs ? h('span', { cls: 'sub-err', text: errs }) : null),
          );
          btn.addEventListener('click', () => {
            scene.focusSkill(r.name);
            descOpen.toggle(r.name);
            lastSig = '';
            panel.render(Date.now());
            descOpen.settle();
          });
          return withDescription(btn, r.name, `ao-desc-skill-${i}`, r.description, descOpen);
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
        // a frase "Aguardando atividade…" já aparece no centro da tela
        replaceKeepFocus(list, [emptyMsg('Nenhuma sessão ainda.')]);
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
              h('span', { cls: 'row-title', text: r.project ?? 'projeto desconhecido', title: r.project ?? 'projeto desconhecido' }),
              // "ativa" já é o ponto verde: fica só para leitores de tela; "ociosa" e "encerrada" têm etiqueta
              r.state === 'ativa' ? h('span', { cls: 'sr-only', text: 'ativa' }) : h('span', { cls: `row-tag tag-${r.state}`, text: r.state }),
            ),
            h('span', { cls: 'row-sub', text: [`início ${formatAgo(r.startedAt, srv)}`, r.model ? modelLabel(r.model) : null].filter(Boolean).join(' · ') }),
            r.runningTasks > 0 ? h('span', { cls: 'row-sub sub-live', text: `${r.runningTasks} ${r.runningTasks === 1 ? 'tarefa em execução' : 'tarefas em execução'}` }) : null,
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
          const lb = historyLabels(t, srv);
          // etiqueta só quando informa algo (erro ou interrompida); "concluída" fica no aria-label
          const bad = t.status === 'error' || t.status === 'interrupted';
          const btn = h(
            'button',
            { cls: 'hud-row history-row', attrs: { type: 'button', 'data-key': t.id, 'aria-expanded': String(open), 'aria-label': lb.aria } },
            h(
              'span',
              { cls: 'row-head' },
              h('span', { cls: 'row-title', text: lb.title, title: lb.title }),
              bad ? h('span', { cls: `row-tag tag-${t.status} err`, text: TASK_STATUS_LABEL[t.status] }) : null,
            ),
            h('span', { cls: 'row-sub clip', text: lb.sub, title: lb.sub }),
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
