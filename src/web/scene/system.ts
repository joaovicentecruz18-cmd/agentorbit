// Sistema orbital: planetas (um por agente) + luas (uma por tarefa em execução) + câmera.
// Só mostra o que vem do store (estado/stream do servidor ou --simulate).
import * as THREE from 'three';
import { CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { AgentView, TaskView } from '../../shared/protocol.ts';
import type { Store, StoreEvent, TaskChange } from '../state/store.ts';
import { CameraRig } from './camera.ts';
import { FIRST_ORBIT, MAX_MOONS, planetExtent, visibleMoons } from './layout.ts';
import { MoonView, type MoonEnd } from './moon.ts';
import { createSharedUniforms, PlanetView, SphereSet, type SharedUniforms } from './planet.ts';
import type { QualitySettings } from './quality.ts';
import type { FrameInfo, HoverTarget, SceneModule, WorldApi } from './types.ts';

const CLICK_SLOP_PX = 5;
const BLACK_HOLE_PICK_R = 3;
/** Raio aparente da sombra (parâmetro de impacto crítico 3√3/2·rs ≈ 2.6) com folga. */
const SHADOW_R = 2.9;

type HoverCb = (target: HoverTarget | null, clientX: number, clientY: number) => void;

export class OrbitSystem implements SceneModule {
  private readonly world: WorldApi;
  private readonly store: Store;
  private readonly planets = new Map<string, PlanetView>();
  private readonly shared: SharedUniforms = createSharedUniforms();
  private spheres: SphereSet;
  private currentLevel: string;
  private readonly rig: CameraRig;
  private readonly labelRenderer = new CSS2DRenderer();
  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly hoverCbs = new Set<HoverCb>();
  private readonly unsubscribe: () => void;
  private readonly canvas: HTMLCanvasElement;

  private labelW = 0;
  private labelH = 0;
  private lastNow = -1;
  private framed = false;
  private disposed = false;
  private hoverPending = false;
  private hoverX = 0;
  private hoverY = 0;
  private downX = 0;
  private downY = 0;
  private downValid = false;
  private reducedMotion: boolean;

  constructor(world: WorldApi, store: Store, labelLayer: HTMLElement) {
    this.world = world;
    this.store = store;
    this.canvas = world.canvas;
    this.reducedMotion = world.reducedMotion;
    this.spheres = new SphereSet(world.quality.level);
    this.currentLevel = world.quality.level;
    this.shared.uOctaves.value = world.quality.noiseOctaves;
    this.shared.uPulse.value = this.reducedMotion ? 0 : 1;

    this.rig = new CameraRig(world.camera, world.canvas, this.reducedMotion);

    const dom = this.labelRenderer.domElement;
    dom.style.position = 'absolute';
    dom.style.inset = '0';
    dom.style.pointerEvents = 'none';
    labelLayer.appendChild(dom);
    world.onAfterRender(() => this.renderLabels());

    const c = this.canvas;
    c.addEventListener('pointermove', this.onPointerMove);
    c.addEventListener('pointerleave', this.onPointerLeave);
    c.addEventListener('pointerdown', this.onPointerDown);
    c.addEventListener('pointerup', this.onPointerUp);
    c.addEventListener('dblclick', this.onDblClick);

    this.unsubscribe = store.subscribe((e) => this.onStore(e));
    if (store.ready) this.syncAll(true);
    else this.overviewNow(true);
  }

  // ---------------------------------------------------------------- API pública

  focusPlanet(index: number): void {
    const a = this.store.agentsBySlot()[index];
    if (a) this.focusAgent(a.name);
  }

  focusAgent(name: string): void {
    const p = this.planets.get(name);
    if (!p) return;
    this.rig.flyToPlanet(p.position, Math.max(planetExtent(p.params.radius) * 3.2, 7));
  }

  overview(): void {
    this.overviewNow(false);
  }

  setLabelsVisible(v: boolean): void {
    this.labelRenderer.domElement.style.display = v ? '' : 'none';
  }

  onHover(cb: HoverCb): () => void {
    this.hoverCbs.add(cb);
    return () => this.hoverCbs.delete(cb);
  }

  // ---------------------------------------------------------------- SceneModule

  setQuality(q: QualitySettings): void {
    this.shared.uOctaves.value = q.noiseOctaves;
    if (q.level === this.currentLevel) return;
    const old = this.spheres;
    this.spheres = new SphereSet(q.level);
    this.currentLevel = q.level;
    for (const p of this.planets.values()) {
      p.applyGeometry(this.spheres);
      for (const m of p.moons.values()) m.applyGeometry(this.spheres);
    }
    old.dispose();
  }

  update(frame: FrameInfo): void {
    if (this.disposed) return;
    // dt "real" para a câmera (continua respondendo com a animação pausada)
    const realDt = this.lastNow < 0 ? 0 : Math.min(0.1, Math.max(0, (frame.now - this.lastNow) / 1000));
    this.lastNow = frame.now;
    const dt = frame.dt;
    this.reducedMotion = frame.reducedMotion;

    const s = this.shared;
    s.uTime.value = frame.t;
    s.uPulse.value = frame.reducedMotion ? 0 : 1;
    s.uLightColor.value.copy(this.world.diskLight.color);
    s.uLightIntensity.value = THREE.MathUtils.clamp(this.world.diskLight.intensity, 0.3, 3);

    const now = Date.now();
    const camPos = this.world.camera.position;
    for (const p of this.planets.values()) {
      p.update(dt, frame.t, this.store.agentStatus(p.name, now), frame.reducedMotion);
      p.setLabelsOccluded(this.behindShadow(p.position, camPos));
      for (const [id, m] of p.moons) {
        m.occluded = this.behindShadow(m.group.position, camPos);
        if (m.update(dt, p.position, p.appear, camPos, this.impactCb)) {
          p.moons.delete(id);
          m.dispose();
        }
      }
    }

    this.rig.update(realDt);

    if (this.hoverPending) {
      this.hoverPending = false;
      this.processHover();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe();
    const c = this.canvas;
    c.removeEventListener('pointermove', this.onPointerMove);
    c.removeEventListener('pointerleave', this.onPointerLeave);
    c.removeEventListener('pointerdown', this.onPointerDown);
    c.removeEventListener('pointerup', this.onPointerUp);
    c.removeEventListener('dblclick', this.onDblClick);
    for (const name of [...this.planets.keys()]) this.removePlanet(name);
    this.rig.dispose();
    this.spheres.dispose();
    this.labelRenderer.domElement.remove();
    this.hoverCbs.clear();
  }

  // ---------------------------------------------------------------- store -> cena

  private readonly impactCb = (angle: number, color: THREE.Color): void => {
    this.world.blackHole.impact(angle, color);
  };

  private onStore(e: StoreEvent): void {
    if (this.disposed) return;
    if (e.type === 'reset') {
      this.syncAll(true);
    } else if (e.type === 'event') {
      this.applyChanges(e.agents, e.tasks, !e.replay, e.newAgents);
    } else if (e.type === 'update') {
      this.applyChanges(e.agents, e.tasks, true, []);
    } else if (e.type === 'filter') {
      // filtro de projeto: luas de outros projetos saem e as do projeto entram, sem animação
      for (const name of this.planets.keys()) this.syncMoons(name, true);
    }
  }

  private applyChanges(agents: AgentView[], tasks: TaskChange[], animate: boolean, newAgents: string[]): void {
    let added = false;
    for (const a of agents) {
      if (!this.planets.has(a.name)) {
        this.addPlanet(a, !(animate && newAgents.includes(a.name)));
        added = true;
      }
    }
    const touched = new Set<string>();
    for (const t of tasks) {
      if (!this.planets.has(t.task.agent)) {
        const a = this.store.agents.get(t.task.agent);
        if (a) {
          this.addPlanet(a, !animate);
          added = true;
        }
      }
      touched.add(t.task.agent);
    }
    for (const name of touched) this.syncMoons(name, !animate);
    if (added && !this.rig.userMoved && !this.rig.following) this.overviewNow(!this.framed);
  }

  /** Reconstrói a partir do store sem animação, preservando planetas já existentes (sem saltos). */
  private syncAll(instant: boolean): void {
    const agents = this.store.agentsBySlot();
    const names = new Set(agents.map((a) => a.name));
    for (const name of [...this.planets.keys()]) if (!names.has(name)) this.removePlanet(name);
    for (const a of agents) if (!this.planets.has(a.name)) this.addPlanet(a, instant);
    for (const a of agents) this.syncMoons(a.name, instant);
    if (!this.rig.userMoved && !this.rig.following) this.overviewNow(!this.framed);
  }

  private addPlanet(agent: AgentView, instant: boolean): PlanetView {
    const p = new PlanetView(agent, this.shared, this.spheres, instant);
    this.planets.set(agent.name, p);
    this.world.scene.add(p.root, p.orbitLine);
    return p;
  }

  private removePlanet(name: string): void {
    const p = this.planets.get(name);
    if (!p) return;
    this.rig.release(p.position);
    for (const m of p.moons.values()) m.dispose();
    p.moons.clear();
    p.dispose();
    this.planets.delete(name);
  }

  /** Mantém as luas visíveis sincronizadas com visibleMoons(runningTasks) e anima fins. */
  private syncMoons(name: string, instant: boolean): void {
    const p = this.planets.get(name);
    if (!p) return;
    const { visible, overflow } = visibleMoons(this.store.runningTasks(name));
    const wanted = new Map<string, TaskView>(visible.map((t) => [t.id, t]));

    for (const [id, m] of p.moons) {
      if (m.ending) {
        if (instant) this.dropMoon(p, m);
        continue;
      }
      const task = this.store.tasks.get(id);
      if (wanted.has(id)) continue;
      const status = task?.status;
      if (instant || !task || status === 'running') {
        this.dropMoon(p, m);
      } else {
        this.freeSlot(p, m);
        m.end(status as MoonEnd);
      }
    }

    for (const t of visible) {
      if (p.moons.has(t.id)) continue;
      const idx = p.slots.indexOf(null);
      if (idx < 0 || idx >= MAX_MOONS) break;
      p.slots[idx] = t.id;
      p.moons.set(t.id, new MoonView(t, idx, p.params.radius, this.shared, this.spheres, this.world.scene, instant));
    }
    p.setOverflow(overflow);
  }

  private freeSlot(p: PlanetView, m: MoonView): void {
    if (p.slots[m.index] === m.taskId) p.slots[m.index] = null;
  }

  private dropMoon(p: PlanetView, m: MoonView): void {
    this.freeSlot(p, m);
    p.moons.delete(m.taskId);
    m.dispose();
  }

  // ---------------------------------------------------------------- câmera

  private overviewNow(instant: boolean): void {
    let maxR = FIRST_ORBIT;
    for (const p of this.planets.values()) maxR = Math.max(maxR, p.params.orbitRadius + p.params.radius * 2);
    const cam = this.world.camera;
    const half = Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2) * Math.min(1, cam.aspect || 1);
    const dist = Math.min(560, ((maxR + 4) / half) * 0.85);
    this.tmpA.set(0, 0, 0);
    this.tmpB.set(0, 0.5, 0.86).multiplyScalar(dist);
    this.rig.flyToFixed(this.tmpA, this.tmpB, instant);
    if (this.planets.size > 0 || this.store.ready) this.framed = true;
  }

  // ---------------------------------------------------------------- ponteiro

  private readonly onPointerMove = (ev: PointerEvent): void => {
    this.hoverPending = true;
    this.hoverX = ev.clientX;
    this.hoverY = ev.clientY;
  };

  private readonly onPointerLeave = (): void => {
    this.hoverPending = false;
    for (const cb of this.hoverCbs) cb(null, 0, 0);
  };

  private readonly onPointerDown = (ev: PointerEvent): void => {
    this.downX = ev.clientX;
    this.downY = ev.clientY;
    this.downValid = ev.button === 0;
  };

  private readonly onPointerUp = (ev: PointerEvent): void => {
    if (!this.downValid || ev.button !== 0) return;
    this.downValid = false;
    if (Math.hypot(ev.clientX - this.downX, ev.clientY - this.downY) >= CLICK_SLOP_PX) return;
    this.aim(ev.clientX, ev.clientY);
    const hit = this.pick();
    if (hit.planet) this.focusAgent(hit.planet.name);
  };

  private readonly onDblClick = (): void => {
    this.overviewNow(false);
  };

  private aim(clientX: number, clientY: number): void {
    const r = this.canvas.getBoundingClientRect();
    this.ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.world.camera);
  }

  /** Raio contra esferas de planetas/luas (com tolerância mínima em pixels) e o buraco negro. */
  private pick(): { planet: PlanetView | null; moon: MoonView | null; blackHole: boolean } {
    const ray = this.raycaster.ray;
    let bestT = Infinity;
    let planet: PlanetView | null = null;
    let moon: MoonView | null = null;
    for (const p of this.planets.values()) {
      const r = Math.max(p.params.radius * 1.25, ray.origin.distanceTo(p.position) * 0.012);
      const t = this.hitT(p.position, r);
      if (t < bestT) {
        bestT = t;
        planet = p;
        moon = null;
      }
      for (const m of p.moons.values()) {
        if (!m.pickable) continue;
        const pos = m.group.position;
        const mr = Math.max(m.pickRadius * 2.5, ray.origin.distanceTo(pos) * 0.01);
        const mt = this.hitT(pos, mr);
        if (mt < bestT) {
          bestT = mt;
          moon = m;
          planet = p;
        }
      }
    }
    let blackHole = false;
    if (!planet) {
      ray.closestPointToPoint(this.tmpA.set(0, 0, 0), this.tmpB);
      blackHole = this.tmpB.length() < BLACK_HOLE_PICK_R;
    }
    return { planet, moon, blackHole };
  }

  /**
   * O ponto está atrás da sombra do buraco negro vista da câmera? (segmento câmera→ponto
   * passa a menos de SHADOW_R da origem). Os rótulos CSS2D não sabem de oclusão.
   */
  private behindShadow(point: THREE.Vector3, cam: THREE.Vector3): boolean {
    const dx = point.x - cam.x;
    const dy = point.y - cam.y;
    const dz = point.z - cam.z;
    const len2 = dx * dx + dy * dy + dz * dz;
    if (len2 < 1e-9) return false;
    const t = -(cam.x * dx + cam.y * dy + cam.z * dz) / len2;
    if (t <= 0 || t >= 1) return false;
    const cx = cam.x + dx * t;
    const cy = cam.y + dy * t;
    const cz = cam.z + dz * t;
    return cx * cx + cy * cy + cz * cz < SHADOW_R * SHADOW_R;
  }

  /** Distância ao longo do raio até o ponto se o raio passa a menos de `radius` dele; senão Infinity. */
  private hitT(point: THREE.Vector3, radius: number): number {
    const ray = this.raycaster.ray;
    ray.closestPointToPoint(point, this.tmpB);
    if (this.tmpB.distanceToSquared(point) > radius * radius) return Infinity;
    const t = this.tmpB.distanceTo(ray.origin);
    // ponto atrás da câmera
    this.tmpA.copy(this.tmpB).sub(ray.origin);
    return this.tmpA.dot(ray.direction) < 0 ? Infinity : t;
  }

  private processHover(): void {
    if (this.hoverCbs.size === 0) return;
    this.aim(this.hoverX, this.hoverY);
    const hit = this.pick();
    let target: HoverTarget | null = null;
    if (hit.moon) target = { kind: 'moon', taskId: hit.moon.taskId };
    else if (hit.planet) target = { kind: 'planet', agent: hit.planet.name };
    else if (hit.blackHole) target = { kind: 'blackhole' };
    for (const cb of this.hoverCbs) cb(target, this.hoverX, this.hoverY);
  }

  // ---------------------------------------------------------------- rótulos

  private renderLabels(): void {
    if (this.disposed) return;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w !== this.labelW || h !== this.labelH) {
      this.labelW = w;
      this.labelH = h;
      this.labelRenderer.setSize(w, h);
    }
    if (this.labelRenderer.domElement.style.display === 'none') return;
    this.labelRenderer.render(this.world.scene, this.world.camera);
  }
}
