// Cinturão externo: agentes instalados que nunca rodaram. Um InstancedMesh (uma chamada de
// desenho) com a mesma superfície procedural do planeta, apagada e translúcida; sem anéis,
// luas nem linha de órbita por corpo. Gira rígido; o raio desliza para fora quando um
// planeta novo ocupa a próxima órbita. Rótulos: um punhado, só dos corpos perto da câmera.
import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { CatalogEntry } from '../../shared/protocol.ts';
import { beltBody, beltPosition, beltRotation, planetParams, type BeltBody } from './layout.ts';
import { PLANET_FRAG, type SharedUniforms, type SphereSet } from './planet.ts';
import { VARIANT_ID } from './planet-look.ts';
import beltVert from './shaders/belt.vert.glsl?raw';

/** "Nunca usado": mais fraco que ocioso (brilho 0.45, alfa 0.55). */
const BELT_BRIGHT = 0.75;
const BELT_ALPHA = 0.85;
const RADIUS_TAU = 0.5; // s; ~2 s para assentar
const APPEAR_TIME = 0.8;
const MAX_LABELS = 24;
const LABEL_REFRESH_S = 0.25;
/** Estimativa do retângulo do rótulo na tela (fonte 10 px): para não empilhar texto. */
const LABEL_CHAR_PX = 5.4;
const LABEL_PAD_PX = 10;
const LABEL_H_PX = 15;
const LABEL_GAP_PX = 3;

/** O planet.frag lê estes uniforms por planeta; aqui vêm por instância, via varying de mesmo nome. */
const PER_BODY = [
  'uniform vec3 uC0;',
  'uniform vec3 uC1;',
  'uniform vec3 uC2;',
  'uniform vec3 uC3;',
  'uniform vec2 uVS;',
  'uniform vec4 uP;',
  'uniform vec4 uQ;',
  'uniform vec4 uAtmo;',
];
const beltFrag = PER_BODY.reduce((src, decl) => {
  if (!src.includes(decl)) throw new Error(`planet.frag mudou: "${decl}" não encontrado`);
  return src.replace(decl, decl.replace('uniform', 'varying'));
}, PLANET_FRAG);

/** Atributos por instância: [nome, componentes]. */
const ATTRS: ReadonlyArray<readonly [string, number]> = [
  ['aC0', 3],
  ['aC1', 3],
  ['aC2', 3],
  ['aC3', 3],
  ['aVS', 2],
  ['aP', 4],
  ['aQ', 4],
  ['aAtmo', 4],
];

type Body = {
  entry: CatalogEntry;
  shape: BeltBody;
  /** Posição local (sem a rotação do cinturão) para o raio atual. */
  pos: THREE.Vector3;
  scale: number;
};

export type BeltLabelOpts = {
  /** O ponto (mundo) está escondido atrás da sombra do buraco negro? */
  occluded(point: THREE.Vector3): boolean;
};

export class BeltView {
  /** Gira rígido: tudo do cinturão fica dentro dele. */
  readonly group = new THREE.Group();
  private readonly material: THREE.ShaderMaterial;
  private readonly lineMat: THREE.LineBasicMaterial;
  private readonly line: THREE.LineLoop;
  private readonly labels: CSS2DObject[] = [];
  private readonly labelNames: Array<string | null> = [];
  private bodies: Body[] = [];
  private readonly byName = new Map<string, Body>();
  private mesh: THREE.InstancedMesh | null = null;
  private geometry: THREE.SphereGeometry | null = null;
  private capacity = 0;
  private spheres: SphereSet;
  private radius = 0;
  private target = 0;
  private rotation = 0;
  private dirty = true;
  private focusName: string | null = null;
  private labelClock = 0;
  private disposed = false;
  private readonly opts: BeltLabelOpts;
  private readonly tmp = new THREE.Vector3();
  private readonly tmpM = new THREE.Matrix4();
  private readonly tmpQ = new THREE.Quaternion();
  private readonly tmpS = new THREE.Vector3();
  private readonly tmpC = new THREE.Color();

  constructor(shared: SharedUniforms, spheres: SphereSet, opts: BeltLabelOpts) {
    this.spheres = spheres;
    this.opts = opts;
    this.group.name = 'cinturao';
    this.material = new THREE.ShaderMaterial({
      vertexShader: beltVert,
      fragmentShader: beltFrag,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uBright: { value: BELT_BRIGHT },
        uAlpha: { value: BELT_ALPHA },
        uError: { value: 0 },
        uRingOn: { value: 0 },
        uRingNormal: { value: new THREE.Vector3(0, 1, 0) },
        uRing: { value: new THREE.Vector4(1.35, 2, 0, 0) },
        uTime: shared.uTime,
        uPulse: shared.uPulse,
        uOctaves: shared.uOctaves,
        uLightColor: shared.uLightColor,
        uLightIntensity: shared.uLightIntensity,
      },
    });

    // Faixa tênue: um círculo no raio central (escala = raio).
    const pts = new Float32Array(192 * 3);
    for (let i = 0; i < 192; i++) {
      const a = (i / 192) * Math.PI * 2;
      pts[i * 3] = Math.cos(a);
      pts[i * 3 + 2] = Math.sin(a);
    }
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
    this.lineMat = new THREE.LineBasicMaterial({ color: 0x9fb4d0, transparent: true, opacity: 0.1, depthWrite: false });
    this.line = new THREE.LineLoop(lineGeo, this.lineMat);
    this.line.frustumCulled = false;
    this.line.renderOrder = 3;
    this.line.visible = false;
    this.group.add(this.line);

    for (let i = 0; i < MAX_LABELS; i++) {
      const el = document.createElement('div');
      el.className = 'label belt';
      const obj = new CSS2DObject(el);
      obj.visible = false;
      this.group.add(obj);
      this.labels.push(obj);
      this.labelNames.push(null);
    }
  }

  get count(): number {
    return this.bodies.length;
  }

  has(name: string): boolean {
    return this.byName.has(name);
  }

  get currentRadius(): number {
    return this.radius;
  }

  /** Raio central para onde a faixa está indo (para enquadrar a visão geral). */
  get targetRadius(): number {
    return this.target;
  }

  /** Corpo de tamanho `radius` e posição mundial atual de um agente do cinturão. */
  worldOf(name: string, out: THREE.Vector3): { radius: number } | null {
    const b = this.byName.get(name);
    if (!b) return null;
    this.group.updateWorldMatrix(true, false);
    out.copy(b.pos).applyMatrix4(this.group.matrixWorld);
    return { radius: b.shape.radius };
  }

  setFocus(name: string | null): void {
    this.focusName = name;
  }

  /** Refaz o conjunto de corpos (entra e sai sem mexer nos outros) e o raio de destino. */
  setEntries(entries: readonly CatalogEntry[], targetRadius: number, instant: boolean): void {
    const next = new Map(entries.map((e) => [e.name, e]));
    const old = this.byName;
    const bodies: Body[] = [];
    let changed = old.size !== next.size;
    for (const e of entries) {
      const prev = old.get(e.name);
      if (prev && prev.entry.seed === e.seed && prev.entry.beltSlot === e.beltSlot && prev.entry.model === e.model) {
        bodies.push(prev);
      } else {
        changed = true;
        bodies.push({ entry: e, shape: beltBody(e), pos: new THREE.Vector3(), scale: instant ? 1 : 0 });
      }
    }
    this.target = targetRadius;
    if (instant || this.radius === 0) this.radius = targetRadius;
    if (changed || !bodies.every((b, i) => b === this.bodies[i])) {
      this.bodies = bodies;
      this.byName.clear();
      for (const b of bodies) this.byName.set(b.entry.name, b);
      this.rebuild();
    }
    this.writeMatrices(); // posições válidas já (um planeta pode partir de um corpo no mesmo instante)
  }

  applyGeometry(spheres: SphereSet): void {
    this.spheres = spheres;
    if (this.mesh) {
      this.rebuild(true);
      this.writeMatrices();
    }
  }

  update(dt: number, reducedMotion: boolean, camera: THREE.Camera, width: number, height: number): void {
    if (this.disposed) return;
    this.rotation += (dt * beltRotation(1)) * (reducedMotion ? 0.5 : 1);
    this.group.rotation.y = this.rotation;
    this.group.updateMatrixWorld();

    if (this.radius !== this.target) {
      this.radius += (this.target - this.radius) * (1 - Math.exp(-dt / RADIUS_TAU));
      if (Math.abs(this.radius - this.target) < 0.005) this.radius = this.target;
      this.dirty = true;
    }
    for (const b of this.bodies) {
      if (b.scale < 1) {
        b.scale = Math.min(1, b.scale + dt / APPEAR_TIME);
        this.dirty = true;
      }
    }
    if (this.dirty) this.writeMatrices();

    this.labelClock += dt;
    if (this.labelClock >= LABEL_REFRESH_S) {
      this.labelClock = 0;
      this.assignLabels(camera, width, height);
    }
    for (let i = 0; i < this.labels.length; i++) {
      const name = this.labelNames[i];
      const b = name ? this.byName.get(name) : undefined;
      const l = this.labels[i]!;
      if (!b) {
        l.visible = false;
        continue;
      }
      l.position.copy(b.pos).y += b.shape.radius + 0.35;
      this.tmp.copy(b.pos).applyMatrix4(this.group.matrixWorld);
      l.visible = !this.opts.occluded(this.tmp);
    }
  }

  /** Corpo sob o raio: nome e distância ao longo do raio (para competir com planetas e luas). */
  pick(ray: THREE.Ray, shouldSkip: (worldPos: THREE.Vector3) => boolean): { name: string; t: number } | null {
    let best: { name: string; t: number } | null = null;
    this.group.updateWorldMatrix(true, false);
    for (const b of this.bodies) {
      if (b.scale < 0.5) continue;
      this.tmp.copy(b.pos).applyMatrix4(this.group.matrixWorld);
      const r = Math.max(b.shape.radius * 1.6, ray.origin.distanceTo(this.tmp) * 0.012);
      ray.closestPointToPoint(this.tmp, this.tmpS);
      if (this.tmpS.distanceToSquared(this.tmp) > r * r) continue;
      const t = this.tmpS.distanceTo(ray.origin);
      if (this.tmpS.sub(ray.origin).dot(ray.direction) < 0) continue;
      if (best && t >= best.t) continue;
      if (shouldSkip(this.tmp)) continue;
      best = { name: b.entry.name, t };
    }
    return best;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeMesh();
    for (const l of this.labels) l.element.remove();
    this.line.geometry.dispose();
    this.lineMat.dispose();
    this.material.dispose();
    this.group.removeFromParent();
  }

  // ---------------------------------------------------------------- interno

  private disposeMesh(): void {
    if (this.mesh) {
      this.mesh.removeFromParent();
      this.mesh.dispose();
      this.mesh = null;
    }
    this.geometry?.dispose();
    this.geometry = null;
  }

  /** Recria o InstancedMesh (capacidade em potências de 2) com os atributos por instância. */
  private rebuild(geometryOnly = false): void {
    const n = this.bodies.length;
    this.line.visible = n > 0;
    if (!geometryOnly && this.mesh && n <= this.capacity) {
      this.fillAttributes();
      this.mesh.count = n;
      this.dirty = true;
      return;
    }
    this.disposeMesh();
    if (n === 0) {
      this.capacity = 0;
      return;
    }
    let cap = 64;
    while (cap < n) cap *= 2;
    this.capacity = cap;
    const geo = this.spheres.moon.clone();
    for (const [name, size] of ATTRS) geo.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(cap * size), size));
    this.geometry = geo as THREE.SphereGeometry;
    const mesh = new THREE.InstancedMesh(geo, this.material, cap);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = n;
    this.mesh = mesh;
    this.group.add(mesh);
    this.fillAttributes();
    this.dirty = true;
  }

  private fillAttributes(): void {
    const geo = this.geometry;
    if (!geo) return;
    const at = (name: string): THREE.InstancedBufferAttribute => geo.getAttribute(name) as THREE.InstancedBufferAttribute;
    const [c0, c1, c2, c3, vs, ap, aq, atmo] = ATTRS.map(([name]) => at(name)) as [
      THREE.InstancedBufferAttribute,
      THREE.InstancedBufferAttribute,
      THREE.InstancedBufferAttribute,
      THREE.InstancedBufferAttribute,
      THREE.InstancedBufferAttribute,
      THREE.InstancedBufferAttribute,
      THREE.InstancedBufferAttribute,
      THREE.InstancedBufferAttribute,
    ];
    this.bodies.forEach((b, i) => {
      // mesma seed → mesma variante e paleta que o planeta terá na órbita
      const p = planetParams({ seed: b.entry.seed, orbitSlot: 0, model: b.entry.model });
      c0.setXYZ(i, ...this.rgb(p.palette[0]));
      c1.setXYZ(i, ...this.rgb(p.palette[1]));
      c2.setXYZ(i, ...this.rgb(p.palette[2]));
      c3.setXYZ(i, ...this.rgb(p.palette[3]));
      vs.setXY(i, VARIANT_ID[p.variant], p.noiseSeed);
      ap.setXYZW(i, ...p.surface);
      aq.setXYZW(i, ...p.surface2);
      const [r, g, bl] = this.rgb(p.atmosphere);
      atmo.setXYZW(i, r, g, bl, p.atmosphereHeight > 0 ? p.atmosphereStrength : 0);
    });
    for (const a of [c0, c1, c2, c3, vs, ap, aq, atmo]) a.needsUpdate = true;
  }

  private rgb(hex: number): [number, number, number] {
    this.tmpC.set(hex);
    return [this.tmpC.r, this.tmpC.g, this.tmpC.b];
  }

  private writeMatrices(): void {
    this.dirty = false;
    const mesh = this.mesh;
    this.line.scale.set(this.radius, 1, this.radius);
    if (!mesh) return;
    this.tmpQ.identity();
    this.bodies.forEach((b, i) => {
      const [x, y, z] = beltPosition(b.shape, this.radius);
      b.pos.set(x, y, z);
      const s = b.shape.radius * Math.max(0.001, 1 - (1 - b.scale) ** 3);
      this.tmpM.compose(b.pos, this.tmpQ, this.tmpS.set(s, s, s));
      mesh.setMatrixAt(i, this.tmpM);
    });
    mesh.instanceMatrix.needsUpdate = true;
  }

  /**
   * Rótulos dos corpos mais próximos da câmera (o corpo em foco sempre), pulando os que
   * cruzariam um rótulo já escolhido na tela.
   */
  private assignLabels(camera: THREE.Camera, width: number, height: number): void {
    const cand: Array<{ name: string; d: number; x: number; y: number }> = [];
    for (const b of this.bodies) {
      if (b.scale < 1) continue;
      this.tmp.copy(b.pos).applyMatrix4(this.group.matrixWorld);
      const d = this.tmp.distanceTo(camera.position);
      this.tmp.project(camera);
      if (this.tmp.z < -1 || this.tmp.z > 1 || Math.abs(this.tmp.x) > 1 || Math.abs(this.tmp.y) > 1) continue;
      const focus = b.entry.name === this.focusName;
      cand.push({
        name: b.entry.name,
        d: focus ? -1 : d,
        x: ((this.tmp.x + 1) / 2) * width,
        y: ((1 - this.tmp.y) / 2) * height - 12,
      });
    }
    cand.sort((a, b) => a.d - b.d);
    const taken: Array<{ x0: number; x1: number; y0: number; y1: number }> = [];
    const chosen: Array<{ name: string; focus: boolean }> = [];
    for (const c of cand) {
      if (chosen.length >= this.labels.length) break;
      const hw = (c.name.length * LABEL_CHAR_PX + LABEL_PAD_PX) / 2 + LABEL_GAP_PX;
      const hh = LABEL_H_PX / 2 + LABEL_GAP_PX;
      const r = { x0: c.x - hw, x1: c.x + hw, y0: c.y - hh, y1: c.y + hh };
      if (c.d >= 0 && taken.some((t) => r.x0 < t.x1 && r.x1 > t.x0 && r.y0 < t.y1 && r.y1 > t.y0)) continue;
      taken.push(r);
      chosen.push({ name: c.name, focus: c.d < 0 });
    }
    for (let i = 0; i < this.labels.length; i++) {
      const c = chosen[i];
      this.labelNames[i] = c ? c.name : null;
      if (!c) continue;
      const el = this.labels[i]!.element;
      if (el.textContent !== c.name) el.textContent = c.name;
      el.style.opacity = c.focus ? '0.9' : '0.6';
    }
  }
}
