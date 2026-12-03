// Lua = tarefa em execução. Ciclo: nasce no planeta -> órbita -> (concluída) espiral até o
// disco | (erro) dissolve vermelha | (interrompida) esmaece cinza.
import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { fnv1a32, mulberry32 } from '../../core/seed.ts';
import type { TaskView } from '../../shared/protocol.ts';
import { MOON_SIZE, moonOrbit, orbitPosition, type MoonOrbit } from './layout.ts';
import type { SharedUniforms, SphereSet } from './planet.ts';
import moonFragBody from './shaders/moon.frag.glsl?raw';
import moonVert from './shaders/moon.vert.glsl?raw';
import noiseGlsl from './shaders/noise.glsl?raw';

const moonFrag = [noiseGlsl, moonFragBody].join('\n');

/** Distâncias da câmera (unidades) em que o rótulo da lua está todo visível e some. */
const LABEL_NEAR = 30;
const LABEL_FAR = 60;
const TAU = Math.PI * 2;
const SPAWN_S = 0.8;
const SPIRAL_S = 2.5;
const SPIRAL_S_FAR = 4.0; // planetas distantes (r ~ 73): mais tempo e menos voltas
const FAR_R0 = 73;
const AFTERGLOW_S = 0.8;
const DISSOLVE_S = 1.0;
const SPIRAL_END_R = 4.2;
const TRAIL_POINTS = 40;
const TRAIL_STEP_S = 0.02;

/** Rastros vivos ao mesmo tempo: cada um fica mais curto e fraco (1/sqrt(n)). */
let activeTrails = 0;

export type MoonEnd = 'completed' | 'error' | 'interrupted';
type Phase = 'spawn' | 'orbit' | 'spiral' | 'afterglow' | 'dissolve' | 'fade';
type Uniforms = Record<string, { value: number }>;

export const MOON_COLOR = 0xdadde6;

export class MoonView {
  readonly taskId: string;
  readonly agent: string;
  readonly index: number;
  readonly group = new THREE.Group();
  phase: Phase = 'spawn';

  private readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly label: CSS2DObject;
  private labelAlpha = 1;
  private labelOp = '';
  /** Atrás da sombra do buraco negro: rótulo escondido (definido pelo OrbitSystem). */
  occluded = false;
  private readonly orbit: MoonOrbit;
  private readonly size: number;
  private readonly parent: THREE.Object3D;
  private readonly tint = new THREE.Color(1, 0.5, 0.2);
  private readonly color = new THREE.Color(MOON_COLOR);
  private theta: number;
  private t = 0;
  private scale = 0;
  // espiral
  private r0 = 0;
  private a0 = 0;
  private y0 = 0;
  private spiralS = SPIRAL_S;
  private turns = 1.25;
  // rastro
  private trail: THREE.Line | null = null;
  private trailPos: Float32Array | null = null;
  private trailCol: Float32Array | null = null;
  private trailAcc = 0;

  constructor(task: TaskView, index: number, planetR: number, shared: SharedUniforms, spheres: SphereSet, parent: THREE.Object3D, instant: boolean) {
    this.taskId = task.id;
    this.agent = task.agent;
    this.index = index;
    this.parent = parent;
    const seed = fnv1a32(task.id);
    this.orbit = moonOrbit(index, planetR, seed);
    this.theta = this.orbit.phase;
    this.size = MOON_SIZE * (0.85 + 0.5 * mulberry32(seed ^ 0x9e3779b9)());
    this.material = new THREE.ShaderMaterial({
      vertexShader: moonVert,
      fragmentShader: moonFrag,
      transparent: true,
      uniforms: {
        uColor: { value: this.color },
        uTint: { value: this.tint },
        uTintAmt: { value: 0 },
        uAlpha: { value: 1 },
        uSeed: { value: (seed % 1000) + 0.5 },
        uOctaves: shared.uOctaves,
        uLightColor: shared.uLightColor,
        uLightIntensity: shared.uLightIntensity,
      },
    });
    this.mesh = new THREE.Mesh(spheres.moon, this.material);
    this.group.add(this.mesh);

    const el = document.createElement('div');
    el.className = 'label moon';
    el.textContent = task.project ?? 'sem projeto';
    this.label = new CSS2DObject(el);
    this.label.position.set(0, this.size * 2 + 0.12, 0);
    this.group.add(this.label);
    parent.add(this.group);

    if (instant) {
      this.phase = 'orbit';
      this.scale = 1;
    }
    this.mesh.scale.setScalar(Math.max(0.0001, this.size * this.scale));
  }

  get ending(): boolean {
    return this.phase === 'spiral' || this.phase === 'afterglow' || this.phase === 'dissolve' || this.phase === 'fade';
  }

  /** Pode ser alvo de picking/hover. */
  get pickable(): boolean {
    return this.phase === 'spawn' || this.phase === 'orbit';
  }

  get pickRadius(): number {
    return this.size;
  }

  applyGeometry(spheres: SphereSet): void {
    this.mesh.geometry = spheres.moon;
  }

  /** Inicia o fim animado. O chamador libera o índice. */
  end(status: MoonEnd): void {
    if (this.ending) return;
    this.t = 0;
    if (status === 'completed') {
      this.phase = 'spiral';
      const p = this.group.position;
      this.r0 = Math.hypot(p.x, p.z);
      this.a0 = Math.atan2(p.z, p.x);
      this.y0 = p.y;
      const far = THREE.MathUtils.clamp((this.r0 - 12) / (FAR_R0 - 12), 0, 1);
      this.spiralS = SPIRAL_S + (SPIRAL_S_FAR - SPIRAL_S) * far;
      this.turns = 1.25 - 0.4 * far;
      this.createTrail();
    } else if (status === 'error') {
      this.phase = 'dissolve';
      this.tint.setRGB(1, 0.12, 0.08);
      (this.material.uniforms as Uniforms).uTintAmt!.value = 1;
      this.label.element.classList.add('error');
    } else {
      this.phase = 'fade';
      this.tint.setRGB(0.4, 0.4, 0.42);
    }
  }

  private createTrail(): void {
    const pos = new Float32Array(TRAIL_POINTS * 3);
    const col = new Float32Array(TRAIL_POINTS * 3);
    const p = this.group.position;
    for (let i = 0; i < TRAIL_POINTS; i++) {
      pos[i * 3] = p.x;
      pos[i * 3 + 1] = p.y;
      pos[i * 3 + 2] = p.z;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    this.trail = new THREE.Line(geo, mat);
    this.trail.frustumCulled = false;
    this.trailPos = pos;
    this.trailCol = col;
    this.parent.add(this.trail);
    activeTrails++;
  }

  private updateTrail(dt: number, fade: number, push: boolean): void {
    const pos = this.trailPos;
    const col = this.trailCol;
    const trail = this.trail;
    if (!pos || !col || !trail) return;
    const n = TRAIL_POINTS;
    if (push) {
      this.trailAcc += dt;
      if (this.trailAcc >= TRAIL_STEP_S) {
        this.trailAcc = 0;
        pos.copyWithin(0, 3);
      }
      const p = this.group.position;
      pos[(n - 1) * 3] = p.x;
      pos[(n - 1) * 3 + 1] = p.y;
      pos[(n - 1) * 3 + 2] = p.z;
      (trail.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }
    const load = 1 / Math.sqrt(Math.max(1, activeTrails));
    const len = Math.max(0.3, load);
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const tt = Math.min(1, Math.max(0, (t - (1 - len)) / len));
      const w = tt * tt * fade * 0.9 * load;
      col[i * 3] = (0.55 + 0.45 * (i / n)) * w;
      col[i * 3 + 1] = 0.45 * w;
      col[i * 3 + 2] = (0.3 - 0.1 * (i / n)) * w;
    }
    (trail.geometry.attributes.color as THREE.BufferAttribute).needsUpdate = true;
  }

  /**
   * Avança a lua. Devolve true quando terminou e deve ser removida.
   * onImpact(ângulo, cor) é chamado quando a espiral chega ao disco.
   */
  update(
    dt: number,
    planetPos: THREE.Vector3,
    planetAppear: number,
    cameraPos: THREE.Vector3,
    onImpact: (angle: number, color: THREE.Color) => void,
  ): boolean {
    this.t += dt;
    const u = this.material.uniforms as Uniforms;
    const g = this.group.position;

    if (this.phase === 'spiral') {
      const k = Math.min(1, this.t / this.spiralS);
      const r = SPIRAL_END_R + (this.r0 - SPIRAL_END_R) * (1 - k ** 1.4);
      const a = this.a0 + TAU * this.turns * k ** 1.6;
      const yk = (1 - k) * (1 - k);
      g.set(Math.cos(a) * r, this.y0 * yk, Math.sin(a) * r);
      this.scale = 1 - 0.6 * THREE.MathUtils.smoothstep(k, 0.8, 1);
      u.uTintAmt!.value = 0.8 * k;
      this.tint.setRGB(1, 0.62, 0.3);
      this.updateTrail(dt, 1, true);
      if (k >= 1) {
        onImpact(Math.atan2(g.z, g.x), this.color);
        this.phase = 'afterglow';
        this.t = 0;
        this.group.visible = false;
      }
    } else if (this.phase === 'afterglow') {
      const k = Math.min(1, this.t / AFTERGLOW_S);
      this.updateTrail(dt, 1 - k, false);
      if (k >= 1) return true;
    } else {
      // gira em torno do planeta
      this.theta += (dt * TAU) / this.orbit.period;
      let rs = 1;
      if (this.phase === 'spawn') {
        const k = Math.min(1, this.t / SPAWN_S);
        rs = 1 - (1 - k) ** 3;
        this.scale = rs;
        if (k >= 1) this.phase = 'orbit';
      }
      const [x, y, z] = orbitPosition(this.orbit.radius * rs * planetAppear, this.orbit.inclination, this.orbit.node, this.theta);
      g.set(planetPos.x + x, planetPos.y + y, planetPos.z + z);

      if (this.phase === 'dissolve' || this.phase === 'fade') {
        const k = Math.min(1, this.t / DISSOLVE_S);
        u.uAlpha!.value = 1 - k;
        if (this.phase === 'dissolve') this.scale = 1 + 0.8 * k;
        else u.uTintAmt!.value = k;
        this.labelAlpha = 1 - k;
        if (k >= 1) return true;
      }
    }

    this.mesh.scale.setScalar(Math.max(0.0001, this.size * this.scale));
    // rótulo só quando a câmera está perto do planeta (visão geral = sem rótulos de lua), com fade
    const dist = Math.sqrt(g.distanceToSquared(cameraPos));
    const near = Math.min(1, Math.max(0, (LABEL_FAR - dist) / (LABEL_FAR - LABEL_NEAR)));
    const fade = near * near * (3 - 2 * near);
    this.label.visible = this.phase !== 'spiral' && !this.occluded && fade > 0.01;
    if (this.label.visible) {
      const op = String(fade * this.labelAlpha);
      if (op !== this.labelOp) {
        this.labelOp = op;
        this.label.element.style.opacity = op;
      }
    }
    return false;
  }

  dispose(): void {
    this.group.removeFromParent();
    this.label.element.remove();
    this.material.dispose();
    if (this.trail) {
      activeTrails = Math.max(0, activeTrails - 1);
      this.trail.removeFromParent();
      this.trail.geometry.dispose();
      (this.trail.material as THREE.Material).dispose();
      this.trail = null;
    }
  }
}
