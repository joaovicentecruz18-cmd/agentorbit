// Medição de desempenho (etapa 5): ?bench=60 grava os intervalos entre quadros por 60 s
// e expõe o resultado em window.__bench, lido por scripts/aceite/navegador.ts via CDP.
// Espera a cena chegar à carga pedida (planetas e luas em andamento) antes de medir.
import { Vector2 } from 'three';
import type { World } from './scene/world.ts';
import type { Store } from './state/store.ts';

export type BenchResult = {
  state: 'esperando' | 'aquecendo' | 'medindo' | 'pronto';
  seconds: number;
  frames: number;
  avgFps: number;
  /** FPS do 1% de quadros mais lentos (média das durações desse 1%). */
  p1LowFps: number;
  /** Percentil 99 da duração dos quadros, em ms. */
  p99FrameMs: number;
  maxFrameMs: number;
  /** Quadros acima de 20 ms (abaixo de 50 FPS). */
  slowFrames: number;
  /** Tempo de CPU por quadro (início do rAF → fim do desenho), média e p99. */
  cpuAvgMs: number;
  cpuP99Ms: number;
  level: string;
  mode: string;
  width: number;
  height: number;
  dpr: number;
  planets: number;
  moons: number;
  /** Corpos no cinturão externo (instalados que nunca rodaram). */
  belt: number;
  minPlanets: number;
  minMoons: number;
  drawCalls: number;
  triangles: number;
  gpu: string;
  userAgent: string;
};

type Opts = { seconds: number; warmupMs: number; minPlanets: number; minMoons: number };

export function startBench(world: World, store: Store, params: URLSearchParams): void {
  const opts: Opts = {
    seconds: clamp(Number(params.get('bench')) || 60, 5, 600),
    warmupMs: clamp(Number(params.get('warmup')) || 5000, 0, 60_000),
    minPlanets: clamp(Number(params.get('planets') ?? 10), 0, 100),
    minMoons: clamp(Number(params.get('moons') ?? 27), 0, 1000),
  };
  const gl = world.renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));

  const counts = (): { planets: number; moons: number } => {
    let moons = 0;
    for (const name of store.agents.keys()) moons += store.runningTasks(name).length;
    return { planets: store.agents.size, moons };
  };

  // contagem de draw calls do quadro inteiro (o compositor faz várias passadas)
  world.renderer.info.autoReset = false;

  const frameMs: number[] = [];
  const cpuMs: number[] = [];
  let minPlanets = Infinity;
  let minMoons = Infinity;
  let state: BenchResult['state'] = 'esperando';
  let phaseAt = 0;
  let last = 0;
  let drawCalls = 0;
  let triangles = 0;

  const result = (): BenchResult => {
    const sorted = Float64Array.from(frameMs).sort();
    const n = sorted.length;
    const total = frameMs.reduce((a, b) => a + b, 0);
    const k = Math.max(1, Math.ceil(n * 0.01));
    let slowSum = 0;
    for (let i = n - k; i < n; i++) slowSum += sorted[i] ?? 0;
    const cpu = Float64Array.from(cpuMs).sort();
    const c = counts();
    const size = world.renderer.getDrawingBufferSize(new Vector2());
    return {
      state,
      seconds: total / 1000,
      frames: n,
      avgFps: n > 0 ? (1000 * n) / total : 0,
      p1LowFps: n > 0 ? 1000 / (slowSum / k) : 0,
      p99FrameMs: n > 0 ? (sorted[Math.min(n - 1, Math.floor(n * 0.99))] ?? 0) : 0,
      maxFrameMs: n > 0 ? (sorted[n - 1] ?? 0) : 0,
      slowFrames: frameMs.filter((ms) => ms > 20).length,
      cpuAvgMs: cpu.length > 0 ? cpu.reduce((a, b) => a + b, 0) / cpu.length : 0,
      cpuP99Ms: cpu.length > 0 ? (cpu[Math.min(cpu.length - 1, Math.floor(cpu.length * 0.99))] ?? 0) : 0,
      level: world.quality.level,
      mode: world.qualityMode,
      width: size.x,
      height: size.y,
      dpr: window.devicePixelRatio,
      planets: c.planets,
      moons: c.moons,
      belt: store.beltAgents().length,
      minPlanets: Number.isFinite(minPlanets) ? minPlanets : 0,
      minMoons: Number.isFinite(minMoons) ? minMoons : 0,
      drawCalls,
      triangles,
      gpu,
      userAgent: navigator.userAgent,
    };
  };

  world.onAfterRender((f) => {
    const now = f.now;
    const end = performance.now();
    if (state !== 'medindo') world.renderer.info.reset();
    if (state === 'esperando') {
      const c = counts();
      if (c.planets >= opts.minPlanets && c.moons >= opts.minMoons) {
        state = 'aquecendo';
        phaseAt = now;
      }
    } else if (state === 'aquecendo') {
      if (now - phaseAt >= opts.warmupMs) {
        state = 'medindo';
        phaseAt = now;
        last = now;
      }
    } else if (state === 'medindo') {
      const ms = now - last;
      last = now;
      if (ms > 0) frameMs.push(ms);
      cpuMs.push(end - now);
      const c = counts();
      minPlanets = Math.min(minPlanets, c.planets);
      minMoons = Math.min(minMoons, c.moons);
      drawCalls = Math.max(drawCalls, world.renderer.info.render.calls);
      triangles = Math.max(triangles, world.renderer.info.render.triangles);
      world.renderer.info.reset();
      if (now - phaseAt >= opts.seconds * 1000) {
        state = 'pronto';
        console.info('[bench]', JSON.stringify(result()));
      }
    }
  });

  Object.defineProperty(window, '__bench', { get: result, configurable: true });
}

function clamp(v: number, lo: number, hi: number): number {
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo;
}
