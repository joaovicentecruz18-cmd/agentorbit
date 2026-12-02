// World: renderer, câmera, loop, qualidade (fixa/automática), FPS e a cadeia céu → buraco negro → pós.
import * as THREE from 'three';
import { BlackHole } from './blackhole.ts';
import { PostPipeline } from './post-pipeline.ts';
import { AutoQuality, QUALITY_PRESETS, type QualityLevel, type QualityMode, type QualitySettings } from './quality.ts';
import { Sky } from './sky.ts';
import type { BlackHoleControl, FpsStats, FrameInfo, SceneModule, WorldApi } from './types.ts';

const FPS_RING = 1024;
const FPS_WINDOW_MS = 5000;

export class World implements WorldApi {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(50, 1, 0.05, 5000);
  readonly renderer: THREE.WebGLRenderer;
  readonly canvas: HTMLCanvasElement;
  readonly blackHole: BlackHoleControl;
  readonly diskLight: { readonly color: THREE.Color; intensity: number };
  readonly reducedMotion: boolean;

  private readonly bh: BlackHole;
  private readonly sky: Sky;
  private readonly post: PostPipeline;
  private readonly modules: SceneModule[] = [];
  private readonly afterRender: Array<(f: FrameInfo) => void> = [];
  private readonly resizeObserver: ResizeObserver | null;
  private readonly size = new THREE.Vector2();

  private _paused = false;
  private _mode: QualityMode;
  private _quality: QualitySettings;
  private auto: AutoQuality | null = null;

  private raf = 0;
  private running = false;
  private disposed = false;
  private lastNow = 0;
  private animT = 0;
  private readonly frame: FrameInfo;

  // FPS: anel de intervalos entre quadros (ms) com carimbo de tempo.
  private readonly ringAt = new Float64Array(FPS_RING);
  private readonly ringMs = new Float32Array(FPS_RING);
  private readonly sortBuf = new Float32Array(FPS_RING);
  private ringPos = 0;
  private ringCount = 0;
  private lastStats = 0;
  private readonly _fps: FpsStats = { current: 0, p1Low: 0 };

  constructor(canvas: HTMLCanvasElement, opts: { quality: QualityMode; reducedMotion: boolean }) {
    this.canvas = canvas;
    this.reducedMotion = opts.reducedMotion;
    this._mode = opts.quality;
    if (opts.quality === 'auto') this.auto = new AutoQuality('alta');
    this._quality = QUALITY_PRESETS[opts.quality === 'auto' ? 'alta' : opts.quality];

    const gl = canvas.getContext('webgl2', { antialias: false, powerPreference: 'high-performance', alpha: false });
    if (!gl) throw new Error('WebGL 2 indisponível neste navegador/dispositivo.');
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas, context: gl, antialias: false, powerPreference: 'high-performance' });
    } catch (err) {
      throw new Error(`Falha ao iniciar o WebGL 2: ${(err as Error).message}`);
    }
    const r = this.renderer;
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 0.9;
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, this._quality.maxPixelRatio));

    this.camera.position.set(0, 30, 75);
    this.camera.lookAt(0, 0, 0);

    this.bh = new BlackHole(opts.reducedMotion);
    this.blackHole = this.bh;
    this.diskLight = this.bh.diskLight;
    this.sky = new Sky(this.scene, r, opts.reducedMotion, r.getPixelRatio());
    this.post = new PostPipeline(r, this.bh, this.sky.nebula);

    this.frame = { dt: 0, t: 0, now: 0, reducedMotion: opts.reducedMotion };
    this.resize();
    this.applyQuality(this._quality);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(this.onResize);
      this.resizeObserver.observe(canvas);
    } else {
      this.resizeObserver = null;
    }
    window.addEventListener('resize', this.onResize);
    document.addEventListener('visibilitychange', this.onVisibility);
    canvas.addEventListener('webglcontextlost', this.onContextLost);
  }

  get paused(): boolean {
    return this._paused;
  }
  get qualityMode(): QualityMode {
    return this._mode;
  }
  get quality(): QualitySettings {
    return this._quality;
  }
  get fps(): FpsStats {
    return this._fps;
  }

  add(module: SceneModule): void {
    this.modules.push(module);
    module.setQuality(this._quality);
  }

  onAfterRender(cb: (frame: FrameInfo) => void): void {
    this.afterRender.push(cb);
  }

  setPaused(paused: boolean): void {
    this._paused = paused;
  }

  setQualityMode(mode: QualityMode): void {
    this._mode = mode;
    if (mode === 'auto') {
      this.auto = new AutoQuality('alta');
      this.auto.reset(performance.now());
      this.applyQuality(QUALITY_PRESETS[this.auto.level]);
    } else {
      this.auto = null;
      this.applyQuality(QUALITY_PRESETS[mode]);
    }
  }

  start(): void {
    if (this.running || this.disposed) return;
    this.running = true;
    this.lastNow = performance.now();
    if (!document.hidden) this.raf = requestAnimationFrame(this.tick);
  }

  dispose(): void {
    this.disposed = true;
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.resizeObserver?.disconnect();
    window.removeEventListener('resize', this.onResize);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    for (const m of this.modules) m.dispose();
    this.modules.length = 0;
    this.afterRender.length = 0;
    this.sky.dispose();
    this.bh.dispose();
    this.post.dispose();
    this.renderer.dispose();
  }

  private applyQuality(q: QualitySettings): void {
    this._quality = q;
    const pr = Math.min(window.devicePixelRatio || 1, q.maxPixelRatio);
    if (pr !== this.renderer.getPixelRatio()) {
      this.renderer.setPixelRatio(pr);
      this.resize();
    }
    this.sky.setPixelRatio(pr);
    this.sky.setQuality(q);
    this.bh.setSources(
      this.bh.material.uniforms.tDiffuse!.value as THREE.Texture,
      this.bh.material.uniforms.tDepth!.value as THREE.Texture,
      q.nebula ? this.sky.nebula : null,
    );
    this.post.setQuality(q);
    this.bh.setQuality(q);
    for (const m of this.modules) m.setQuality(q);
  }

  private resize(): void {
    const w = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.renderer.setSize(w, h, false);
    this.renderer.getDrawingBufferSize(this.size);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.post.setSize(this.size.x, this.size.y);
  }

  private readonly onResize = (): void => {
    this.resize();
  };

  private readonly onContextLost = (e: Event): void => {
    e.preventDefault();
  };

  private readonly onVisibility = (): void => {
    if (!this.running) return;
    if (document.hidden) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    } else if (this.raf === 0) {
      this.lastNow = performance.now();
      this.ringCount = 0;
      this.auto?.reset(this.lastNow);
      this.raf = requestAnimationFrame(this.tick);
    }
  };

  private readonly tick = (now: number): void => {
    this.raf = 0;
    if (!this.running || document.hidden) return;
    const frameMs = now - this.lastNow;
    this.lastNow = now;
    const dt = Math.min(Math.max(frameMs / 1000, 0), 0.1);

    const f = this.frame;
    f.dt = this._paused ? 0 : dt;
    if (!this._paused) this.animT += dt;
    f.t = this.animT;
    f.now = now;

    this.bh.update(f);
    this.sky.update(f);
    for (const m of this.modules) m.update(f);

    this.camera.updateMatrixWorld();
    this.post.render(this.scene, this.camera, f.dt);
    for (const cb of this.afterRender) cb(f);

    this.recordFps(now, frameMs);
    if (this.auto && frameMs > 0) {
      const lvl: QualityLevel | null = this.auto.sample(frameMs, now);
      if (lvl) this.applyQuality(QUALITY_PRESETS[lvl]);
    }
    this.raf = requestAnimationFrame(this.tick);
  };

  private recordFps(now: number, frameMs: number): void {
    if (!(frameMs > 0) || frameMs > 1000) return;
    this.ringAt[this.ringPos] = now;
    this.ringMs[this.ringPos] = frameMs;
    this.ringPos = (this.ringPos + 1) % FPS_RING;
    this.ringCount = Math.min(this.ringCount + 1, FPS_RING);
    if (now - this.lastStats < 500) return;
    this.lastStats = now;

    let n1 = 0;
    let sum1 = 0;
    let n5 = 0;
    for (let i = 0; i < this.ringCount; i++) {
      const idx = (this.ringPos - 1 - i + FPS_RING) % FPS_RING;
      const age = now - (this.ringAt[idx] as number);
      if (age > FPS_WINDOW_MS) break;
      const ms = this.ringMs[idx] as number;
      this.sortBuf[n5++] = ms;
      if (age <= 1000) {
        n1++;
        sum1 += ms;
      }
    }
    this._fps.current = n1 > 0 ? (1000 * n1) / sum1 : 0;
    if (n5 > 0) {
      const view = this.sortBuf.subarray(0, n5);
      view.sort();
      // 1% mais lentos = quadros de maior duração; média deles.
      const k = Math.max(1, Math.ceil(n5 * 0.01));
      let s = 0;
      for (let i = n5 - k; i < n5; i++) s += view[i] as number;
      this._fps.p1Low = 1000 / (s / k);
    }
  }
}
