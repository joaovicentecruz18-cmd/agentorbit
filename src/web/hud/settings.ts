// Painel Ajustes: qualidade, nomes na cena, modo estrito, ociosidade e atalhos.
import type { ClientConfig, ConfigPatch, ConfigResponse } from '../../shared/protocol.ts';
import type { QualityMode } from '../scene/quality.ts';
import type { Store } from '../state/store.ts';
import { createSwitch, h } from './dom.ts';
import type { Prefs } from './prefs.ts';
import type { HudOptions } from './types.ts';
import type { Panel } from './panels.ts';

const QUALITY_OPTIONS: { value: QualityMode; label: string }[] = [
  { value: 'auto', label: 'Automática' },
  { value: 'alta', label: 'Alta' },
  { value: 'media', label: 'Média' },
  { value: 'baixa', label: 'Baixa' },
];

const IDLE_OPTIONS: { ms: number; label: string }[] = [
  { ms: 10_000, label: '10 s' },
  { ms: 30_000, label: '30 s' },
  { ms: 60_000, label: '1 min' },
  { ms: 120_000, label: '2 min' },
  { ms: 300_000, label: '5 min' },
  { ms: 600_000, label: '10 min' },
];

const SHORTCUTS: [string, string][] = [
  ['Espaço', 'pausar ou continuar a animação'],
  ['H', 'esconder ou mostrar o HUD'],
  ['1–9', 'focar o planeta correspondente'],
  ['Esc', 'fechar o painel aberto ou voltar à visão geral'],
  ['F', 'mostrar ou esconder o FPS'],
  ['Clique', 'voar até o planeta (ou o planeta da lua)'],
  ['Duplo clique', 'voltar à visão geral'],
];

export type SettingsPanel = Panel & {
  /** Atualiza strict/ociosidade a partir de store.config (evento 'config'). */
  syncConfig(persisted?: boolean): void;
  /** Atualiza controles que dependem de prefs (ex.: quando mudam por fora). */
  syncPrefs(prefs: Prefs): void;
  /** Atualiza nível efetivo e FPS (chamado ~1×/s com o painel visível). */
  refreshLive(): void;
};

export function createSettingsPanel(opts: HudOptions, store: Store, getPrefs: () => Prefs, setPrefs: (patch: Partial<Prefs>) => void): SettingsPanel {
  // Qualidade
  const quality = h('select', { cls: 'hud-select', attrs: { id: 'ao-quality' } });
  for (const o of QUALITY_OPTIONS) {
    const opt = h('option', { text: o.label });
    opt.value = o.value;
    quality.append(opt);
  }
  quality.addEventListener('change', () => setPrefs({ quality: quality.value as QualityMode }));
  const qualityInfo = h('p', { cls: 'hud-note', attrs: { role: 'status' } });

  // Nomes na cena
  const labels = createSwitch('Nomes na cena', (on) => setPrefs({ labels: on }));

  // Modo estrito e ociosidade (servidor)
  const strict = createSwitch('Modo estrito', (on) => void send({ strict: on }));
  const idle = h('select', { cls: 'hud-select', attrs: { id: 'ao-idle' } });
  idle.addEventListener('change', () => void send({ idleAfterMs: Number(idle.value) }));
  const msg = h('p', { cls: 'hud-note', attrs: { role: 'status' } });
  const err = h('p', { cls: 'hud-error', attrs: { role: 'alert' } });
  let busy = false;
  let simNote = false;

  function setBusy(b: boolean): void {
    busy = b;
    strict.el.disabled = b;
    idle.disabled = b;
  }

  function applyConfig(c: ClientConfig): void {
    strict.set(c.strict);
    const known = IDLE_OPTIONS.some((o) => o.ms === c.idleAfterMs);
    const options = known ? IDLE_OPTIONS : [...IDLE_OPTIONS, { ms: c.idleAfterMs, label: `${Math.round(c.idleAfterMs / 1000)} s` }].sort((a, b) => a.ms - b.ms);
    idle.replaceChildren(
      ...options.map((o) => {
        const opt = h('option', { text: o.label });
        opt.value = String(o.ms);
        return opt;
      }),
    );
    idle.value = String(c.idleAfterMs);
  }

  function showNote(): void {
    msg.textContent = simNote ? 'Simulação: não altera o config real.' : '';
  }

  async function send(patch: ConfigPatch): Promise<void> {
    if (busy) return;
    setBusy(true);
    err.textContent = '';
    try {
      const res: ConfigResponse = await opts.postConfig(patch);
      simNote = !res.persisted;
      applyConfig(res.config);
      showNote();
    } catch (e) {
      err.textContent = e instanceof Error ? e.message : 'Não foi possível salvar o ajuste.';
      applyConfig(store.config); // volta ao valor real
    } finally {
      setBusy(false);
    }
  }

  const shortcuts = h('dl', { cls: 'hud-shortcuts' });
  for (const [k, d] of SHORTCUTS) shortcuts.append(h('dt', {}, h('kbd', { text: k })), h('dd', { text: d }));

  const el = h(
    'div',
    { cls: 'hud-panel-inner settings' },
    h('div', { cls: 'hud-group' }, h('label', { cls: 'hud-field', attrs: { for: 'ao-quality' } }, h('span', { text: 'Qualidade gráfica' })), quality, qualityInfo),
    h('div', { cls: 'hud-group inline' }, h('span', { cls: 'hud-label', text: 'Nomes na cena' }), labels.el),
    h(
      'div',
      { cls: 'hud-group' },
      h('div', { cls: 'inline' }, h('span', { cls: 'hud-label', text: 'Modo estrito' }), strict.el),
      h('p', { cls: 'hud-note', text: 'Grava só o nome da ferramenta, sem caminhos nem descrições. Vale para eventos novos.' }),
    ),
    h(
      'div',
      { cls: 'hud-group' },
      h('label', { cls: 'hud-field', attrs: { for: 'ao-idle' } }, h('span', { text: 'Ocioso após' })),
      idle,
      h('p', { cls: 'hud-note', text: 'Tempo sem eventos para um planeta ou sessão ser considerado ocioso.' }),
      msg,
      err,
    ),
    h('div', { cls: 'hud-group' }, h('span', { cls: 'hud-label', text: 'Atalhos' }), shortcuts),
  );

  function refreshLive(): void {
    const { quality: q, qualityMode, fps } = opts.world;
    qualityInfo.textContent =
      qualityMode === 'auto' ? `Nível efetivo: ${q.level} · ${fps.current.toFixed(0)} FPS` : `Nível fixo: ${q.level}`;
  }

  const panel: SettingsPanel = {
    el,
    render() {
      // não mexe nos selects enquanto o usuário interage com eles
      if (document.activeElement !== quality) quality.value = getPrefs().quality;
      labels.set(getPrefs().labels);
      if (!busy && document.activeElement !== idle) applyConfig(store.config);
      refreshLive();
    },
    syncConfig(persisted) {
      if (persisted !== undefined) simNote = !persisted;
      if (!busy) applyConfig(store.config);
      showNote();
    },
    syncPrefs(p) {
      quality.value = p.quality;
      labels.set(p.labels);
    },
    refreshLive,
  };
  applyConfig(store.config);
  panel.syncPrefs(getPrefs());
  refreshLive();
  return panel;
}
