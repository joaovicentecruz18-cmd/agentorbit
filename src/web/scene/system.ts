// Sistema orbital: planetas (um por agente) + luas (uma por tarefa em execução) + câmera.
// Só mostra o que vem do store (estado/stream do servidor ou --simulate).
import * as THREE from 'three';
import { CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { AgentView, FeedEvent, SessionView, TaskView } from '../../shared/protocol.ts';
import type { Store, StoreEvent, TaskChange } from '../state/store.ts';
import { BeltView } from './belt.ts';
import { CameraRig } from './camera.ts';
import { CometSystem } from './comets.ts';
import { DustView, dustUniforms } from './dust.ts';
import { BELT_HALF_WIDTH, FIRST_ORBIT, MAX_MOONS, beltRadius, dustGapStrengths, dustOuterRadius, planetExtent, skillArcMaxX, skillOverviewFit, visibleMoons } from './layout.ts';
import { MoonView, type MoonEnd } from './moon.ts';
import { createSharedUniforms, PlanetView, SphereSet, type SharedUniforms } from './planet.ts';
import type { QualitySettings } from './quality.ts';
import { SkillArc } from './skills.ts';
import type { FrameInfo, HoverTarget, SceneModule, WorldApi } from './types.ts';

const CLICK_SLOP_PX = 5;
const BLACK_HOLE_PICK_R = 3;
/** Raio aparente da sombra (parâmetro de impacto crítico 3√3/2·rs ≈ 2.6) com folga. */
const SHADOW_R = 2.9;
/** Voo do planeta que sai do cinturão até a órbita (s). */
/** Largura coberta pelo painel esquerdo (~300) e pelo feed à direita (~320). */
const SIDE_PANELS_PX = 640;
/** Painéis laterais separados (esquerdo ~310, feed à direita ~330) e espaço dos rótulos do arco de skills. */
const LEFT_PANEL_PX = 310;
const RIGHT_PANEL_PX = 330;
const SKILL_LABEL_PX = 130;
/** Meia largura do rótulo de um planeta na borda esquerda (nome + "N em execução"), para não ficar sob o painel. */
const PLANET_LABEL_HALF_PX = 60;
/** Elevação da câmera na visão geral (graus): alta o bastante para os anéis lerem como concêntricos. */
const OVERVIEW_ELEVATION_DEG = 40;
/** Reconferência dos cometas (a regra de sessão aberta depende do tempo) e limite quando há eventos. */
const COMET_RECHECK_MS = 5000;
const COMET_MIN_GAP_MS = 250;
/** Atualização da segunda linha dos rótulos. */
const SUBTITLE_MS = 500;
const LAUNCH_S = 2;
const LAUNCH_S_REDUCED = 0.6;

type HoverCb = (target: HoverTarget | null, clientX: number, clientY: number) => void;

export class OrbitSystem implements SceneModule {
  private readonly world: WorldApi;
  private readonly store: Store;
  private readonly planets = new Map<string, PlanetView>();
  private readonly shared: SharedUniforms = createSharedUniforms();
  private spheres: SphereSet;
  private currentLevel: string;
  private readonly rig: CameraRig;
  private readonly belt: BeltView;
  private readonly dust = new DustView();
  private readonly comets = new CometSystem();
  private readonly skills = new SkillArc();
  private skillLanes = 0;
  private readonly skillTarget = new THREE.Vector3();
  private dustPlaced = false;
  private cometsDirty = true;
  private cometsAt = -Infinity;
  private subtitleAt = -Infinity;
  private readonly gapStrengths = new Float32Array(dustUniforms.uGap.value.length);
  private readonly drawSize = new THREE.Vector2();
  /** Posição viva do corpo do cinturão que a câmera acompanha. */
  private readonly beltFollow = new THREE.Vector3();
  private beltFollowName: string | null = null;
  /** A câmera acabou de passar do corpo para o planeta que saiu dele: não reenquadrar. */
  private cameraHandedOver = false;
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
    this.belt = new BeltView(this.shared, this.spheres, { occluded: (pt) => this.behindShadow(pt, world.camera.position) });
    world.scene.add(this.belt.group, this.comets.group, this.skills.group, this.skills.beams);
    this.skills.setQuality(world.quality);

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
    if (!p) {
      this.focusBelt(name);
      return;
    }
    this.clearBeltFollow();
    this.rig.flyToPlanet(p.position, Math.max(planetExtent(p.params.radius) * 3.2, 7));
  }

  private focusBelt(name: string): void {
    if (!this.belt.worldOf(name, this.beltFollow)) return;
    this.beltFollowName = name;
    this.belt.setFocus(name);
    this.rig.flyToPlanet(this.beltFollow, 7);
  }

  private clearBeltFollow(): void {
    if (this.beltFollowName === null) return;
    this.rig.release(this.beltFollow);
    this.beltFollowName = null;
    this.belt.setFocus(null);
  }

  overview(): void {
    this.overviewNow(false);
  }

  /** Aproxima (factor < 1) ou afasta (factor > 1) a câmera, com animação curta. */
  zoomBy(factor: number): void {
    this.rig.zoomBy(factor);
  }

  setLabelsVisible(v: boolean): void {
    this.labelRenderer.domElement.style.display = v ? '' : 'none';
  }

  /** Voo até o nó da skill no arco (a câmera fica de frente para o plano do arco, um pouco acima). */
  focusSkill(name: string): void {
    if (!this.skills.worldOf(name, this.skillTarget)) return;
    this.clearBeltFollow();
    this.skills.setFocus(name);
    this.tmpA.copy(this.skillTarget);
    this.tmpB.set(-3, 4, 11);
    this.rig.flyToFixed(this.tmpA, this.tmpB, false);
    this.rig.userMoved = true; // não reenquadra a visão geral por cima do voo
  }

  onHover(cb: HoverCb): () => void {
    this.hoverCbs.add(cb);
    return () => this.hoverCbs.delete(cb);
  }

  // ---------------------------------------------------------------- SceneModule

  setQuality(q: QualitySettings): void {
    this.shared.uOctaves.value = q.noiseOctaves;
    this.skills.setQuality(q);
    if (q.level === this.currentLevel) return;
    const old = this.spheres;
    this.spheres = new SphereSet(q.level);
    this.currentLevel = q.level;
    for (const p of this.planets.values()) {
      p.applyGeometry(this.spheres);
      for (const m of p.moons.values()) m.applyGeometry(this.spheres);
    }
    this.belt.applyGeometry(this.spheres);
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

    this.updateDust(dt);
    this.updateComets(dt, realDt, frame);
    this.world.renderer.getDrawingBufferSize(this.drawSize);
    this.skills.update({
      dt,
      t: frame.t,
      now: frame.now,
      nowMs: now + this.store.clockOffset,
      reduced: frame.reducedMotion,
      outer: this.systemOuter(),
      camera: this.world.camera,
      drawSize: this.drawSize,
      pixelRatio: this.world.renderer.getPixelRatio(),
      cssW: this.canvas.clientWidth,
      cssH: this.canvas.clientHeight,
    });
    if (frame.now - this.subtitleAt >= SUBTITLE_MS) {
      this.subtitleAt = frame.now;
      this.updateSubtitles(now);
    }

    this.belt.update(dt, frame.reducedMotion, this.world.camera, this.canvas.clientWidth, this.canvas.clientHeight);
    // o corpo acompanhado gira com o cinturão: atualiza a posição viva antes da câmera
    if (this.beltFollowName !== null && !this.belt.worldOf(this.beltFollowName, this.beltFollow)) this.clearBeltFollow();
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
    this.belt.dispose();
    this.dust.dispose();
    this.comets.dispose();
    this.skills.dispose();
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
      this.cometsDirty = true;
      this.syncAll(true);
      this.syncSkills(false);
    } else if (e.type === 'catalog') {
      this.refreshBelt(false);
      if (!this.rig.userMoved && !this.rig.following) this.overviewNow(!this.framed);
    } else if (e.type === 'event') {
      this.cometsDirty = true;
      this.applyChanges(e.agents, e.tasks, !e.replay, e.newAgents);
      this.onSkillEvent(e.event, e.replay, e.skills.length > 0 || e.newSkills.length > 0);
    } else if (e.type === 'skills') {
      this.syncSkills(false);
    } else if (e.type === 'update') {
      this.applyChanges(e.agents, e.tasks, true, []);
    } else if (e.type === 'filter') {
      this.cometsDirty = true;
      // filtro de projeto: luas de outros projetos saem e as do projeto entram, sem animação
      for (const name of this.planets.keys()) this.syncMoons(name, true);
    }
  }

  /** Atualiza o arco a partir do store; reenquadra a visão geral se o arco apareceu ou ganhou faixa. */
  private syncSkills(live: boolean): void {
    this.skills.setSkills(this.store.skillsBySlot(), Date.now() + this.store.clockOffset, live);
    this.cometsDirty = true;
    const lanes = this.skills.laneCount;
    if (lanes !== this.skillLanes) {
      this.skillLanes = lanes;
      if (!this.rig.userMoved && !this.rig.following) this.overviewNow(!this.framed);
    }
  }

  /** Uso de skill ao vivo: clarão no nó e feixe até o buraco negro ou o planeta que usou. */
  private onSkillEvent(ev: FeedEvent, replay: boolean, changed: boolean): void {
    if (changed) this.syncSkills(!replay);
    if (replay || ev.tool !== 'Skill' || !ev.skill || ev.kind !== 'tool_start') return;
    const planet = ev.agent === null ? undefined : this.planets.get(ev.agent);
    this.skills.use(ev.skill, planet ? planet.position : null);
    if (!planet) this.world.blackHole.pulse(this.reducedMotion ? 0.1 : 0.2);
  }

  private applyChanges(agents: AgentView[], tasks: TaskChange[], animate: boolean, newAgents: string[]): void {
    let added = false;
    for (const a of agents) {
      if (!this.planets.has(a.name)) {
        this.addPlanet(a, !(animate && newAgents.includes(a.name)), animate);
        added = true;
      }
    }
    const touched = new Set<string>();
    for (const t of tasks) {
      if (!this.planets.has(t.task.agent)) {
        const a = this.store.agents.get(t.task.agent);
        if (a) {
          this.addPlanet(a, !animate, animate);
          added = true;
        }
      }
      touched.add(t.task.agent);
    }
    if (added) this.refreshBelt(false);
    for (const name of touched) this.syncMoons(name, !animate);
    if (added && !this.cameraHandedOver && !this.rig.userMoved && !this.rig.following) this.overviewNow(!this.framed);
    this.cameraHandedOver = false;
  }

  /** Reconstrói a partir do store sem animação, preservando planetas já existentes (sem saltos). */
  private syncAll(instant: boolean): void {
    const agents = this.store.agentsBySlot();
    const names = new Set(agents.map((a) => a.name));
    for (const name of [...this.planets.keys()]) if (!names.has(name)) this.removePlanet(name);
    for (const a of agents) if (!this.planets.has(a.name)) this.addPlanet(a, instant, false);
    for (const a of agents) this.syncMoons(a.name, instant);
    this.refreshBelt(instant);
    this.skills.setSkills(this.store.skillsBySlot(), Date.now() + this.store.clockOffset, false);
    this.skillLanes = this.skills.laneCount;
    if (!this.rig.userMoved && !this.rig.following) this.overviewNow(!this.framed);
  }

  /** `fromBelt`: se o agente estava no cinturão, o planeta parte do corpo e voa até a órbita. */
  private addPlanet(agent: AgentView, instant: boolean, fromBelt: boolean): PlanetView {
    const from = fromBelt ? this.tmpA : null;
    const body = from ? this.belt.worldOf(agent.name, from) : null;
    const p = new PlanetView(agent, this.shared, this.spheres, instant || body !== null);
    this.planets.set(agent.name, p);
    this.world.scene.add(p.root, p.orbitLine);
    if (from && body) {
      p.startLaunch(from, body.radius, this.reducedMotion ? LAUNCH_S_REDUCED : LAUNCH_S);
      // a câmera que acompanhava o corpo passa a acompanhar o planeta
      if (this.beltFollowName === agent.name) {
        this.clearBeltFollow();
        this.rig.flyToPlanet(p.position, Math.max(planetExtent(p.params.radius) * 3.2, 7));
        this.cameraHandedOver = true;
      }
    }
    return p;
  }

  /** Cinturão = instalados que ainda não são planeta; o raio acompanha a última órbita ocupada. */
  private refreshBelt(instant: boolean): void {
    let maxSlot: number | null = null;
    for (const name of this.planets.keys()) {
      const slot = this.store.agents.get(name)?.orbitSlot;
      if (slot !== undefined && (maxSlot === null || slot > maxSlot)) maxSlot = slot;
    }
    this.belt.setEntries(this.store.beltAgents(), beltRadius(maxSlot), instant);
    if (this.beltFollowName !== null && !this.belt.has(this.beltFollowName)) this.clearBeltFollow();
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

  /** Borda do sistema (planetas + cinturão): enquadra a visão geral e define onde começam os cometas. */
  private systemOuter(): number {
    let maxR = FIRST_ORBIT;
    for (const p of this.planets.values()) maxR = Math.max(maxR, p.params.orbitRadius + p.params.radius * 2);
    if (this.belt.count > 0) maxR = Math.max(maxR, this.belt.targetRadius + BELT_HALF_WIDTH + 1);
    return maxR;
  }

  private overviewNow(instant: boolean): void {
    this.clearBeltFollow();
    this.skills.setFocus(null);
    // os cometas NÃO entram no enquadramento: as órbitas podem passar das bordas da tela
    const maxR = this.systemOuter();
    const cam = this.world.camera;
    const tanV = Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2);
    const aspect = cam.aspect || 1;
    const elev = THREE.MathUtils.degToRad(OVERVIEW_ELEVATION_DEG);
    let dist = ((maxR + 3) / (tanV * Math.min(1, aspect))) * 0.7;
    if (this.belt.count > 0) {
      // com o cinturão: cabe inteiro na faixa livre entre o painel esquerdo e o feed à direita
      const w = this.canvas.clientWidth || 1280;
      const free = THREE.MathUtils.clamp((w - SIDE_PANELS_PX) / w, 0.45, 1);
      const distH = (maxR * 1.08) / (tanV * aspect * free);
      const distV = (maxR * 0.78) / tanV; // vista de ~40°, a elipse ocupa ~0.64 × raio de cada lado
      dist = Math.max(dist, distH, distV);
    }
    this.tmpA.set(0, 0, 0);
    if (this.skills.count > 0) {
      // com o arco de skills: sistema + arco + rótulos cabem na faixa livre; o alvo desloca-se à esquerda
      const w = this.canvas.clientWidth || 1280;
      const fit = skillOverviewFit({
        maxR,
        arcMaxX: skillArcMaxX(maxR, this.skills.slotSpan),
        viewportW: w,
        tanV,
        aspect,
        leftPx: LEFT_PANEL_PX + PLANET_LABEL_HALF_PX,
        rightPx: RIGHT_PANEL_PX,
        labelPx: SKILL_LABEL_PX,
        minDist: dist,
      });
      dist = fit.dist;
      this.tmpA.x = fit.targetX;
    }
    dist = Math.min(590, dist);
    this.tmpB.set(0, Math.sin(elev), Math.cos(elev)).multiplyScalar(dist);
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
    this.skills.setHover(null);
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
    if (hit.skill) this.focusSkill(hit.skill);
    else if (hit.belt) this.focusAgent(hit.belt);
    else if (hit.planet) this.focusAgent(hit.planet.name);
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
  private pick(): { planet: PlanetView | null; moon: MoonView | null; belt: string | null; comet: string | null; skill: string | null; blackHole: boolean } {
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
    let comet: string | null = null;
    for (const h of this.comets.heads()) {
      const t = this.hitT(h.position, Math.max(1, ray.origin.distanceTo(h.position) * 0.014));
      if (t < bestT) {
        bestT = t;
        comet = h.id;
        planet = null;
        moon = null;
      }
    }
    let belt: string | null = null;
    const bh = this.belt.pick(ray, (pt) => this.behindShadow(pt, ray.origin));
    if (bh && bh.t < bestT) {
      belt = bh.name;
      planet = null;
      moon = null;
      comet = null;
    }
    let skill: string | null = null;
    const sk = this.skills.pick(ray);
    if (sk && sk.t < bestT) {
      skill = sk.name;
      planet = null;
      moon = null;
      belt = null;
      comet = null;
    }
    let blackHole = false;
    if (!planet && !belt && !comet && !skill) {
      ray.closestPointToPoint(this.tmpA.set(0, 0, 0), this.tmpB);
      blackHole = this.tmpB.length() < BLACK_HOLE_PICK_R;
    }
    return { planet, moon, belt, comet, skill, blackHole };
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
    this.aim(this.hoverX, this.hoverY);
    const hit = this.pick();
    this.skills.setHover(hit.skill);
    if (this.hoverCbs.size === 0) return;
    let target: HoverTarget | null = null;
    if (hit.skill) target = { kind: 'skill', name: hit.skill };
    else if (hit.belt) target = { kind: 'belt', agent: hit.belt };
    else if (hit.comet) target = { kind: 'session', sessionId: hit.comet };
    else if (hit.moon) target = { kind: 'moon', taskId: hit.moon.taskId };
    else if (hit.planet) target = { kind: 'planet', agent: hit.planet.name };
    else if (hit.blackHole) target = { kind: 'blackhole' };
    for (const cb of this.hoverCbs) cb(target, this.hoverX, this.hoverY);
  }

  // ---------------------------------------------------------------- poeira, cometas, rótulos

  /** Lacunas por slot de órbita (com o fade de entrada do planeta) e limite externo da poeira. */
  private updateDust(dt: number): void {
    let maxSlot: number | null = null;
    const list: Array<{ orbitRadius: number; appear: number }> = [];
    for (const p of this.planets.values()) {
      list.push({ orbitRadius: p.params.orbitRadius, appear: p.appear });
      const slot = this.store.agents.get(p.name)?.orbitSlot;
      if (slot !== undefined && (maxSlot === null || slot > maxSlot)) maxSlot = slot;
    }
    dustGapStrengths(list, this.gapStrengths);
    (dustUniforms.uGap.value as Float32Array).set(this.gapStrengths);
    this.dust.setOuter(dustOuterRadius(maxSlot, this.belt.count > 0 ? this.belt.targetRadius : null));
    this.dust.update(dt, !this.dustPlaced);
    this.dustPlaced = true;
  }

  private updateComets(dt: number, realDt: number, frame: FrameInfo): void {
    const outer = this.systemOuter();
    const due = frame.now - this.cometsAt >= COMET_RECHECK_MS || (this.cometsDirty && frame.now - this.cometsAt >= COMET_MIN_GAP_MS);
    if (due && this.store.ready) {
      this.cometsAt = frame.now;
      this.cometsDirty = false;
      const now = Date.now() + this.store.clockOffset;
      const idle = this.store.config.idleAfterMs;
      this.comets.setSessions(this.store.liveSessions(), (s: SessionView) => now - s.lastEventAt < idle, outer);
    }
    const speed = frame.reducedMotion ? 0.3 : 1;
    this.world.renderer.getDrawingBufferSize(this.drawSize);
    this.comets.update(dt, realDt, outer, speed, this.drawSize, this.world.renderer.getPixelRatio(), this.world.camera.position);
  }

  /** Segunda linha do rótulo: "N em execução" ou "ocioso · Modelo". */
  private updateSubtitles(now: number): void {
    for (const p of this.planets.values()) {
      const n = this.store.runningTasks(p.name).length;
      const status = this.store.agentStatus(p.name, now);
      const model = this.store.agents.get(p.name)?.model;
      const modelName = model === 'haiku' ? 'Haiku' : model === 'sonnet' ? 'Sonnet' : model === 'opus' ? 'Opus' : '';
      let text: string;
      if (n > 0) text = `${n} em execução`;
      else if (status === 'error') text = 'com erro';
      else text = modelName ? `ocioso · ${modelName}` : 'ocioso';
      p.setSubtitle(text);
    }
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
