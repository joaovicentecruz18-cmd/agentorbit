// Entrada da interface: conecta o stream, monta a cena e liga os atalhos.
// Atalhos: espaço pausa, H esconde o HUD, 1–9 focam planetas, Esc visão geral, F mostra FPS.
// Qualidade: ?q=alta|media|baixa|auto sobrepõe a preferência salva (aba Ajustes do HUD).
import { startBench } from './bench.ts';
import { postConfig } from './hud/api.ts';
import { createHud } from './hud/index.ts';
import { loadPrefs, savePrefs, type Prefs } from './hud/prefs.ts';
import { connectStream } from './net/stream.ts';
import { QUALITY_LEVELS, type QualityMode } from './scene/quality.ts';
import { OrbitSystem } from './scene/system.ts';
import type { FrameInfo } from './scene/types.ts';
import { World } from './scene/world.ts';
import { Store, type ConnectionState } from './state/store.ts';

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`elemento #${id} ausente`);
  return el as T;
};

const canvas = $<HTMLCanvasElement>('scene');
const ui = {
  banner: $('sim-banner'),
  connection: $('connection'),
  fps: $('fps'),
  empty: $('empty'),
  paused: $('paused'),
  webglError: $('webgl-error'),
};

function qualityFromUrl(): QualityMode | null {
  const q = new URLSearchParams(location.search).get('q');
  return q === 'auto' || (QUALITY_LEVELS as readonly string[]).includes(q ?? '') ? (q as QualityMode) : null;
}

let prefs: Prefs = loadPrefs();

const reducedMotionQuery = matchMedia('(prefers-reduced-motion: reduce)');
const store = new Store();
store.setProjectFilter(prefs.project);

let world: World;
try {
  world = new World(canvas, { quality: qualityFromUrl() ?? prefs.quality, reducedMotion: reducedMotionQuery.matches });
} catch (err) {
  ui.webglError.hidden = false;
  throw err;
}
const system = new OrbitSystem(world, store, $('labels'));
world.add(system);

const applyLabels = (): void => system.setLabelsVisible(prefs.labels && !document.body.classList.contains('hud-hidden'));
applyLabels();

// Preferências vindas do HUD: aplica o que mudou e salva.
function applyPrefs(next: Prefs): void {
  const prev = prefs;
  prefs = { ...next };
  if (next.quality !== prev.quality) world.setQualityMode(next.quality);
  if (next.labels !== prev.labels) applyLabels();
  if (next.project !== prev.project) store.setProjectFilter(next.project);
  savePrefs(prefs);
}

// Intensidade do buraco negro = eventos/min suavizados.
world.add({
  update: () => world.blackHole.setActivity(store.activity()),
  setQuality: () => undefined,
  dispose: () => undefined,
});

// Latência ponta a ponta: confirma cada evento ao vivo depois do primeiro quadro que o desenhou.
const pendingAcks: string[] = [];
const stream = connectStream(store);
world.onAfterRender((_f: FrameInfo) => {
  if (pendingAcks.length === 0) return;
  const renderedAt = Date.now();
  for (const uid of pendingAcks.splice(0)) stream.send({ type: 'ack', uid, renderedAt });
});

const CONNECTION_TEXT: Record<ConnectionState, string> = {
  connecting: 'Conectando…',
  live: 'Ao vivo',
  reconnecting: 'Reconectando…',
};

function refreshOverlay(): void {
  ui.banner.hidden = !store.simulate;
  ui.connection.dataset.state = store.connection;
  (ui.connection.querySelector('.text') as HTMLElement).textContent = CONNECTION_TEXT[store.connection];
  ui.empty.hidden = !store.ready || store.agents.size > 0 || store.feed.length > 0;
}

store.subscribe((e) => {
  if (e.type === 'event' && !e.replay) {
    pendingAcks.push(e.event.uid);
    if (e.event.kind === 'session_start') world.blackHole.pulse(1);
    else if (e.event.kind === 'subagent_start') world.blackHole.pulse(0.4);
  }
  if (e.type === 'reset' || e.type === 'connection' || e.type === 'event') refreshOverlay();
});
refreshOverlay();

const hud = createHud({
  root: $('hud'),
  store,
  world,
  scene: system,
  prefs: { ...prefs },
  onPrefsChange: applyPrefs,
  postConfig,
  setPaused: (p) => setPaused(p),
  isPaused: () => world.paused,
});

function setPaused(p: boolean): void {
  world.setPaused(p);
  ui.paused.hidden = !p;
  hud.pausedChanged(p);
}

addEventListener('keydown', (ev) => {
  const t = ev.target as HTMLElement | null;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
  // espaço/Enter num botão ou aba do HUD acionam o controle, não o atalho
  if ((ev.code === 'Space' || ev.key === 'Enter') && t?.closest('button, a, [role="tab"], [role="switch"]')) return;
  if (ev.code === 'Space') {
    ev.preventDefault();
    setPaused(!world.paused);
  } else if (ev.key === 'h' || ev.key === 'H') {
    document.body.classList.toggle('hud-hidden');
    applyLabels();
  } else if (ev.key === 'f' || ev.key === 'F') {
    ui.fps.hidden = !ui.fps.hidden;
  } else if (ev.key === 'Escape') {
    system.overview();
  } else if (/^[1-9]$/.test(ev.key)) {
    system.focusPlanet(Number(ev.key) - 1);
  }
});

// Leitura de FPS (tecla F); útil para o teste de desempenho da etapa 5.
setInterval(() => {
  if (ui.fps.hidden || document.hidden) return;
  const { current, p1Low } = world.fps;
  ui.fps.textContent = `${current.toFixed(0)} fps  1% ${p1Low.toFixed(0)}\nqualidade ${world.quality.level} (${world.qualityMode})`;
}, 500);

reducedMotionQuery.addEventListener('change', () => location.reload());

// ?debug expõe os objetos no console (medição de FPS e diagnóstico na etapa 5).
if (new URLSearchParams(location.search).has('debug')) Object.assign(window, { agentorbit: { world, system, store } });

// ?bench=60 mede o FPS por 60 s depois que a carga aparece (scripts/aceite/navegador.ts).
const params = new URLSearchParams(location.search);
if (params.has('bench')) startBench(world, store, params);

world.start();
