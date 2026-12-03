// Planeta: esfera procedural + atmosfera + anéis + linha de órbita + rótulo.
// A posição depende só do slot/seed do agente (nunca de outros planetas).
import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { AgentStatus } from '../../core/state-machine.ts';
import type { AgentView } from '../../shared/protocol.ts';
import { MAX_MOONS, orbitPosition, planetParams, type PlanetParams } from './layout.ts';
import { VARIANT_ID } from './planet-look.ts';
import type { MoonView } from './moon.ts';
import type { QualityLevel } from './quality.ts';
import atmosphereFrag from './shaders/atmosphere.frag.glsl?raw';
import atmosphereVert from './shaders/atmosphere.vert.glsl?raw';
import noiseGlsl from './shaders/noise.glsl?raw';
import planetFragBody from './shaders/planet.frag.glsl?raw';
import planetVert from './shaders/planet.vert.glsl?raw';
import ringFragBody from './shaders/ring.frag.glsl?raw';
import ringProfileGlsl from './shaders/ringprofile.glsl?raw';
import ringVert from './shaders/ring.vert.glsl?raw';

/** Fragment shader completo do planeta (ruído + perfil do anel + superfície); o cinturão reaproveita. */
export const PLANET_FRAG = [noiseGlsl, ringProfileGlsl, planetFragBody].join('\n');
const RING_FRAG = [noiseGlsl, ringProfileGlsl, ringFragBody].join('\n');

const TAU = Math.PI * 2;

/** Uniforms compartilhados por todos os materiais (atualizados uma vez por quadro). */
export type SharedUniforms = {
  uLightColor: { value: THREE.Color };
  uLightIntensity: { value: number };
  uOctaves: { value: number };
  uTime: { value: number };
  uPulse: { value: number };
};

export function createSharedUniforms(): SharedUniforms {
  return {
    uLightColor: { value: new THREE.Color(1, 0.8, 0.55) },
    uLightIntensity: { value: 1 },
    uOctaves: { value: 5 },
    uTime: { value: 0 },
    uPulse: { value: 1 },
  };
}

const SEGMENTS: Record<QualityLevel, { planet: number; moon: number }> = {
  alta: { planet: 64, moon: 20 },
  media: { planet: 48, moon: 14 },
  baixa: { planet: 32, moon: 10 },
};

/** Esferas unitárias compartilhadas (uma para planetas/atmosferas, outra para luas). */
export class SphereSet {
  readonly planet: THREE.SphereGeometry;
  readonly moon: THREE.SphereGeometry;
  constructor(level: QualityLevel) {
    const s = SEGMENTS[level];
    this.planet = new THREE.SphereGeometry(1, s.planet, Math.round(s.planet / 2));
    this.moon = new THREE.SphereGeometry(1, s.moon, Math.round(s.moon / 2));
  }
  dispose(): void {
    this.planet.dispose();
    this.moon.dispose();
  }
}

/** Uniforms "por corpo" do planet.frag (no cinturão viram atributos por instância). */
export function bodyUniforms(p: PlanetParams): Record<string, THREE.IUniform> {
  const atmo = new THREE.Color(p.atmosphere);
  return {
    uC0: { value: new THREE.Color(p.palette[0]) },
    uC1: { value: new THREE.Color(p.palette[1]) },
    uC2: { value: new THREE.Color(p.palette[2]) },
    uC3: { value: new THREE.Color(p.palette[3]) },
    uVS: { value: new THREE.Vector2(VARIANT_ID[p.variant], p.noiseSeed) },
    uP: { value: new THREE.Vector4(...p.surface) },
    uQ: { value: new THREE.Vector4(...p.surface2) },
    uAtmo: { value: new THREE.Vector4(atmo.r, atmo.g, atmo.b, p.atmosphereHeight > 0 ? p.atmosphereStrength : 0) },
  };
}

type Target = { bright: number; alpha: number; speed: number; error: number };
const TARGETS: Record<AgentStatus, Target> = {
  active: { bright: 1.0, alpha: 1, speed: 2.5, error: 0 },
  multi: { bright: 1.15, alpha: 1, speed: 3.0, error: 0 },
  idle: { bright: 0.45, alpha: 0.55, speed: 1, error: 0 },
  error: { bright: 1.0, alpha: 1, speed: 1.5, error: 1 },
};

const ORBIT_POINTS = 192;

function easeOutCubic(x: number): number {
  return 1 - (1 - x) ** 3;
}

function easeInOutCubic(x: number): number {
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
}

/** Voo de um planeta que acabou de sair do cinturão: parte do corpo e vai até a órbita. */
type Launch = { from: THREE.Vector3; fromScale: number; t: number; dur: number };

type Uniforms = Record<string, { value: number }>;

export class PlanetView {
  readonly name: string;
  readonly params: PlanetParams;
  /** Tudo que se move com o planeta (corpo, anéis, atmosfera, rótulos). */
  readonly root = new THREE.Group();
  /** Linha de órbita: fica fixa na cena, fora do root. */
  readonly orbitLine: THREE.LineLoop;
  readonly moons = new Map<string, MoonView>();
  /** Slots de luas: taskId ocupando cada índice de órbita. */
  readonly slots: Array<string | null> = new Array<string | null>(MAX_MOONS).fill(null);
  appear = 0;
  status: AgentStatus = 'idle';

  private readonly body: THREE.Mesh;
  private readonly atmosphere: THREE.Mesh;
  private readonly ringGeometry: THREE.RingGeometry | null = null;
  private readonly materials: THREE.ShaderMaterial[] = [];
  private readonly bodyMat: THREE.ShaderMaterial;
  private readonly atmoMat: THREE.ShaderMaterial;
  private readonly ringMat: THREE.ShaderMaterial | null = null;
  private readonly lineMat: THREE.LineBasicMaterial;
  /** Segunda linha do rótulo (menor e apagada). */
  private readonly subEl: HTMLSpanElement;
  private subText = '';
  private readonly label: CSS2DObject;
  private readonly overflowLabel: CSS2DObject;
  private theta: number;
  private speed = 1;
  private bright = 0.45;
  private alpha = 0.55;
  private error = 0;
  private labelState = '';
  private overflowCount = 0;
  private labelsOccluded = false;
  private launch: Launch | null = null;

  constructor(agent: AgentView, shared: SharedUniforms, spheres: SphereSet, instant: boolean) {
    this.name = agent.name;
    const p = planetParams(agent);
    this.params = p;
    this.theta = p.phase;
    this.appear = instant ? 1 : 0;

    const ringOn = p.hasRings ? 1 : 0;
    this.bodyMat = new THREE.ShaderMaterial({
      vertexShader: planetVert,
      fragmentShader: PLANET_FRAG,
      transparent: true,
      uniforms: {
        ...bodyUniforms(p),
        uBright: { value: this.bright },
        uAlpha: { value: this.alpha },
        uError: { value: 0 },
        uRingOn: { value: ringOn },
        uRingNormal: { value: new THREE.Vector3(0, 1, 0) },
        uRing: { value: new THREE.Vector4(p.ringInner / p.radius, p.ringOuter / p.radius, p.ringSeed, p.ringStyle) },
        ...shared,
      },
    });
    // Casca da atmosfera (espalhamento). Planetas sem ar não têm casca.
    const atmoH = p.atmosphereHeight;
    this.atmoMat = new THREE.ShaderMaterial({
      vertexShader: atmosphereVert,
      fragmentShader: atmosphereFrag,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uColor: { value: new THREE.Color(p.atmosphere) },
        uSunset: { value: new THREE.Color(p.sunset) },
        uStrength: { value: p.atmosphereStrength },
        uPlanetFrac: { value: 1 / (1 + Math.max(atmoH, 0.001)) },
        uAlpha: { value: this.alpha },
        uBright: { value: this.bright },
        uLightColor: shared.uLightColor,
        uLightIntensity: shared.uLightIntensity,
        uOctaves: shared.uOctaves,
      },
    });
    this.materials.push(this.bodyMat, this.atmoMat);

    // Inclinação axial: o grupo "tilt" inclina o eixo; o corpo gira dentro dele.
    const tilt = new THREE.Group();
    tilt.rotation.z = p.axialTilt;
    this.root.add(tilt);

    this.body = new THREE.Mesh(spheres.planet, this.bodyMat);
    this.body.scale.setScalar(p.radius);
    this.atmosphere = new THREE.Mesh(spheres.planet, this.atmoMat);
    this.atmosphere.scale.setScalar(p.radius * (1 + Math.max(atmoH, 0.001)));
    this.atmosphere.renderOrder = 2;
    this.atmosphere.visible = atmoH > 0;
    tilt.add(this.body, this.atmosphere);

    if (p.hasRings) {
      this.ringGeometry = new THREE.RingGeometry(p.ringInner, p.ringOuter, 96, 1);
      this.ringMat = new THREE.ShaderMaterial({
        vertexShader: ringVert,
        fragmentShader: RING_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: {
          uRingC0: { value: new THREE.Color(p.ringColor) },
          uRingC1: { value: new THREE.Color(p.ringColor2) },
          uInner: { value: p.ringInner },
          uOuter: { value: p.ringOuter },
          uSeed: { value: p.ringSeed },
          uStyle: { value: p.ringStyle },
          uPlanetR: { value: p.radius },
          uAlpha: { value: this.alpha },
          uBright: { value: this.bright },
          uLightColor: shared.uLightColor,
          uLightIntensity: shared.uLightIntensity,
        },
      });
      this.materials.push(this.ringMat);
      const ring = new THREE.Mesh(this.ringGeometry, this.ringMat);
      ring.rotation.set(Math.PI / 2, 0, p.ringTilt);
      ring.renderOrder = 1;
      tilt.add(ring);
      // Normal do plano do anel no mundo: o root nunca gira (só move e escala), então é fixa.
      const q = tilt.quaternion.clone().multiply(ring.quaternion);
      (this.bodyMat.uniforms.uRingNormal as { value: THREE.Vector3 }).value.set(0, 0, 1).applyQuaternion(q).normalize();
    }

    // Linha de órbita seguindo orbitPosition.
    const pts = new Float32Array(ORBIT_POINTS * 3);
    for (let i = 0; i < ORBIT_POINTS; i++) {
      const [x, y, z] = orbitPosition(p.orbitRadius, p.inclination, p.node, (i / ORBIT_POINTS) * TAU);
      pts[i * 3] = x;
      pts[i * 3 + 1] = y;
      pts[i * 3 + 2] = z;
    }
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
    this.lineMat = new THREE.LineBasicMaterial({
      // tom dourado discreto, bem fino (1 px) e fraco
      color: new THREE.Color(p.palette[0]).lerp(new THREE.Color(1, 1, 1), 0.3).lerp(new THREE.Color(0xe6b566), 0.55),
      transparent: true,
      opacity: 0.06,
      depthWrite: false,
    });
    this.orbitLine = new THREE.LineLoop(lineGeo, this.lineMat);
    this.orbitLine.frustumCulled = false;
    // Depois dos corpos (que escrevem profundidade): o planeta, mesmo translúcido, oculta a linha atrás dele.
    this.orbitLine.renderOrder = 3;

    // Rótulos (textContent: nomes vêm de dados).
    const el = document.createElement('div');
    el.className = 'label planet';
    const nameEl = document.createElement('span');
    nameEl.className = 'name';
    nameEl.textContent = agent.name;
    this.subEl = document.createElement('span');
    this.subEl.className = 'sub';
    el.append(nameEl, this.subEl);
    this.label = new CSS2DObject(el);
    this.label.position.set(0, p.radius * 1.5 + 0.25, 0);
    this.root.add(this.label);
    const ov = document.createElement('div');
    ov.className = 'label overflow';
    this.overflowLabel = new CSS2DObject(ov);
    this.overflowLabel.position.set(p.radius * 1.2, -p.radius * 1.2, 0);
    this.overflowLabel.visible = false;
    this.root.add(this.overflowLabel);

    this.placeAt();
    this.root.scale.setScalar(Math.max(0.001, easeOutCubic(this.appear)));
  }

  /** Parte de `from` (corpo do cinturão de raio `fromRadius`) e voa até a órbita em `dur` s. */
  startLaunch(from: THREE.Vector3, fromRadius: number, dur: number): void {
    this.appear = 1;
    this.launch = { from: from.clone(), fromScale: Math.max(0.001, fromRadius / this.params.radius), t: 0, dur };
    this.placeAt();
    this.root.position.copy(from);
    this.root.scale.setScalar(this.launch.fromScale);
  }

  get launching(): boolean {
    return this.launch !== null;
  }

  applyGeometry(spheres: SphereSet): void {
    this.body.geometry = spheres.planet;
    this.atmosphere.geometry = spheres.planet;
  }

  /** Texto da segunda linha do rótulo ("2 em execução", "ocioso · Sonnet"); só mexe no DOM se mudou. */
  setSubtitle(text: string): void {
    if (text === this.subText) return;
    this.subText = text;
    this.subEl.textContent = text;
  }

  /** Rótulo "+N" das luas que não cabem nas 8 órbitas. */
  setOverflow(n: number): void {
    this.overflowCount = n;
    this.overflowLabel.visible = n > 0 && !this.labelsOccluded;
    if (n > 0) this.overflowLabel.element.textContent = `+${n}`;
  }

  /** Esconde os rótulos enquanto o planeta está atrás da sombra do buraco negro. */
  setLabelsOccluded(occluded: boolean): void {
    if (occluded === this.labelsOccluded) return;
    this.labelsOccluded = occluded;
    this.label.visible = !occluded;
    this.overflowLabel.visible = !occluded && this.overflowCount > 0;
  }

  private placeAt(): void {
    const p = this.params;
    const [x, y, z] = orbitPosition(p.orbitRadius, p.inclination, p.node, this.theta);
    this.root.position.set(x, y, z);
  }

  update(dt: number, t: number, status: AgentStatus, reducedMotion: boolean): void {
    this.status = status;
    const tg = TARGETS[status];
    const k = 1 - Math.exp(-dt / 0.17); // ~0.5 s para assentar
    const speedTarget = reducedMotion ? 1 + (tg.speed - 1) * 0.4 : tg.speed;
    this.speed += (speedTarget - this.speed) * k;
    this.bright += (tg.bright - this.bright) * k;
    this.alpha += (tg.alpha - this.alpha) * k;
    this.error += (tg.error - this.error) * k;
    if (this.appear < 1) this.appear = Math.min(1, this.appear + dt / 0.8);

    this.theta += ((dt * TAU) / this.params.orbitalPeriod) * this.speed;
    this.placeAt();
    let scale = Math.max(0.001, easeOutCubic(this.appear));
    let lineK = this.appear;
    const fl = this.launch;
    if (fl) {
      fl.t += dt;
      const k = Math.min(1, fl.t / fl.dur);
      const e = easeInOutCubic(k);
      this.root.position.lerpVectors(fl.from, this.root.position, e);
      scale = fl.fromScale + (1 - fl.fromScale) * e;
      lineK = k;
      if (k >= 1) this.launch = null;
    }
    this.root.scale.setScalar(scale);
    this.body.rotation.y += ((dt * TAU) / this.params.rotationPeriod) * (reducedMotion ? 0.5 : 1);

    const a = this.alpha * this.appear;
    const flicker = reducedMotion ? 0.7 : 0.55 + 0.45 * Math.sin(t * 13);
    const bu = this.bodyMat.uniforms as Uniforms;
    bu.uBright!.value = this.bright;
    bu.uAlpha!.value = a;
    bu.uError!.value = this.error * flicker;
    const au = this.atmoMat.uniforms as Uniforms;
    au.uAlpha!.value = a;
    au.uBright!.value = this.bright;
    if (this.ringMat) {
      const ru = this.ringMat.uniforms as Uniforms;
      ru.uAlpha!.value = a;
      ru.uBright!.value = this.bright;
    }
    this.lineMat.opacity = (0.05 + 0.11 * Math.min(1, Math.max(0, (this.bright - 0.45) / 0.55))) * lineK;

    // Rótulo: só mexe no DOM quando o estado muda.
    const ls = status === 'error' ? 'error' : status === 'idle' ? 'idle' : 'on';
    if (ls !== this.labelState) {
      this.labelState = ls;
      this.label.element.classList.toggle('error', ls === 'error');
      this.label.element.classList.toggle('active', ls === 'on');
      this.label.element.classList.toggle('idle', ls === 'idle');
    }
  }

  /** Posição mundial atual (referência viva, não copiar por quadro). */
  get position(): THREE.Vector3 {
    return this.root.position;
  }

  dispose(): void {
    this.root.removeFromParent();
    this.orbitLine.removeFromParent();
    this.label.element.remove();
    this.overflowLabel.element.remove();
    for (const m of this.materials) m.dispose();
    this.lineMat.dispose();
    this.orbitLine.geometry.dispose();
    this.ringGeometry?.dispose();
  }
}
