// Arco de skills: um nó por skill (instalada ou já usada), em lugar fixo pelo slot, num arco
// vertical à direita do sistema (geometria em layout.ts). Os nós são um InstancedMesh de quads
// (um draw call); o arco é um LineSegments; os feixes de uso são outro instanciado. Os rótulos
// são um pool pequeno de CSS2DObject reatribuído a cada 250 ms (os mais relevantes que cabem).
// Só mostra o que vem do store: sem skills, sem arco.
import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { SkillView } from '../../shared/protocol.ts';
import { SKILL_ARC, SKILL_ARC_MAX, skillArcCenterX, skillArcIndex, skillArcLanes, skillLaneSpans, skillLocalPosition, skillRecency } from './layout.ts';
import type { QualityLevel, QualitySettings } from './quality.ts';
import beamFrag from './shaders/skill.beam.frag.glsl?raw';
import beamVert from './shaders/skill.beam.vert.glsl?raw';
import nodeFrag from './shaders/skill.node.frag.glsl?raw';
import nodeVert from './shaders/skill.node.vert.glsl?raw';

/** Duração do feixe (s, relógio da animação) e do vermelho de erro (ms). */
export const BEAM_LIFE_S = 1.5;
const ERROR_MS = 6000;
const MAX_BEAMS = 12;
/** Raio do nó (unidades) e mínimo em px CSS. */
const NODE_WORLD_R = 0.5;
const NODE_MIN_PX = 4.2;
const NODE_MAX_PX = 12;
/** Reatribuição dos rótulos e atualização de recência/erro. */
const LABEL_MS = 250;
const STATE_MS = 500;
/** Folga entre a borda do nó e o texto. */
const LABEL_GAP_PX = 7;
const LABEL_H_PX = 12;
const CHAR_PX = 6.4;
const MAX_LABEL_CHARS = 28;
/** Feixe que termina no buraco negro para na borda da sombra. */
const HOLE_STOP = 2.7;
const GOLD_BEAM = new THREE.Color(1.0, 0.82, 0.42);

const LABELS_BY_LEVEL: Record<QualityLevel, number> = { alta: 16, media: 12, baixa: 8 };
const DETAIL_BY_LEVEL: Record<QualityLevel, number> = { alta: 2, media: 1, baixa: 0 };

type Beam = { slot: number; start: number; target: THREE.Vector3 | null; node: string };

export type SkillBeamTarget = THREE.Vector3 | null;

export class SkillArc {
  /** Nós e traço do arco (X acompanha a borda do sistema, suavizado). */
  readonly group = new THREE.Group();
  /** Feixes (coordenadas de mundo). */
  readonly beams: THREE.Mesh;

  private skills: SkillView[] = [];
  /** As que têm lugar no arco (cache: refeito só quando a lista muda). */
  private vis: SkillView[] = [];
  private readonly slotOf = new Map<string, number>();
  private readonly nodeGeo = new THREE.InstancedBufferGeometry();
  private readonly nodeMat: THREE.ShaderMaterial;
  private readonly nodes: THREE.Mesh;
  private readonly aPos: THREE.InstancedBufferAttribute;
  private readonly aState: THREE.InstancedBufferAttribute;
  private readonly aExtra: THREE.InstancedBufferAttribute;
  private readonly lineGeo = new THREE.BufferGeometry();
  private readonly lineMat = new THREE.LineBasicMaterial({ color: 0xe6b566, transparent: true, opacity: 0.4, depthWrite: false });
  private readonly line: THREE.LineSegments;
  private readonly beamGeo = new THREE.InstancedBufferGeometry();
  private readonly beamMat: THREE.ShaderMaterial;
  private readonly bA: THREE.InstancedBufferAttribute;
  private readonly bB: THREE.InstancedBufferAttribute;
  private readonly bT: THREE.InstancedBufferAttribute;
  private readonly activeBeams: Beam[] = [];
  private beamNext = 0;

  /** Erro recente por nome (ms locais) e contagem anterior de erros, para detectar novos. */
  private readonly errorAt = new Map<string, number>();
  private readonly prevErrors = new Map<string, number>();
  /** Instante (relógio da animação) do último clarão por skill. */
  private readonly flashAt = new Map<string, number>();
  private hover: string | null = null;
  private focus: string | null = null;

  private readonly labelPool: Array<{ obj: CSS2DObject; el: HTMLDivElement; txt: HTMLSpanElement; name: string | null; cls: string }> = [];
  private hoverLabel: { obj: CSS2DObject; el: HTMLDivElement; txt: HTMLSpanElement; name: string | null; cls: string } | null = null;
  private maxLabels = LABELS_BY_LEVEL.alta;
  private labelsOn = true;
  private labelAt = -Infinity;
  private stateAt = -Infinity;
  private labelsDirty = true;
  private nowMs = 0;
  private t = 0;
  private reduced = false;
  private beamWidth = 2;
  private targetX = 0;
  private placed = false;
  private lanes = 0;
  private readonly size = new THREE.Vector2();
  private readonly tmp = new THREE.Vector3();
  private readonly tmp2 = new THREE.Vector3();
  private readonly tmp3 = new THREE.Vector3();
  /** Posição de cada nó no mundo (reaproveitada). */
  private readonly world = new Float32Array(SKILL_ARC_MAX * 3);
  private readonly screen = new Float32Array(SKILL_ARC_MAX * 3);
  /** Deslocamento do texto do rótulo (raio do nó em px + folga). */
  private readonly off = new Float32Array(SKILL_ARC_MAX);

  constructor() {
    // quad -1..1 compartilhado por todos os nós
    const quad = new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3);
    this.nodeGeo.setAttribute('position', quad);
    this.nodeGeo.setIndex([0, 1, 2, 0, 2, 3]);
    this.aPos = new THREE.InstancedBufferAttribute(new Float32Array(SKILL_ARC_MAX * 3), 3);
    this.aState = new THREE.InstancedBufferAttribute(new Float32Array(SKILL_ARC_MAX * 4), 4);
    this.aExtra = new THREE.InstancedBufferAttribute(new Float32Array(SKILL_ARC_MAX * 3), 3);
    for (const a of [this.aPos, this.aState, this.aExtra]) a.setUsage(THREE.DynamicDrawUsage);
    this.nodeGeo.setAttribute('aPos', this.aPos);
    this.nodeGeo.setAttribute('aState', this.aState);
    this.nodeGeo.setAttribute('aExtra', this.aExtra);
    this.nodeGeo.instanceCount = 0;
    this.nodeMat = new THREE.ShaderMaterial({
      vertexShader: nodeVert,
      fragmentShader: nodeFrag,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uRes: { value: new THREE.Vector2(1, 1) },
        uPx: { value: 1 },
        uWorld: { value: NODE_WORLD_R },
        uMinPx: { value: NODE_MIN_PX },
        uMaxPx: { value: NODE_MAX_PX },
        uTime: { value: 0 },
        uReduced: { value: 0 },
        uDetail: { value: 2 },
      },
    });
    this.nodes = new THREE.Mesh(this.nodeGeo, this.nodeMat);
    this.nodes.frustumCulled = false;
    this.nodes.renderOrder = 6;

    this.lineGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(SKILL_ARC.maxLanes * SKILL_ARC.cap * 3 * 2 * 3), 3));
    this.lineGeo.setDrawRange(0, 0);
    this.line = new THREE.LineSegments(this.lineGeo, this.lineMat);
    this.line.frustumCulled = false;
    this.line.renderOrder = 5;
    this.group.add(this.line, this.nodes);
    this.group.visible = false;

    // feixes: fita por instância (x 0..1 ao longo, y -1..1 de lado)
    this.beamGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
    this.beamGeo.setIndex([0, 1, 2, 0, 2, 3]);
    this.bA = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BEAMS * 3), 3);
    this.bB = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BEAMS * 3), 3);
    this.bT = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BEAMS * 4).fill(-1000), 4);
    for (const a of [this.bA, this.bB, this.bT]) a.setUsage(THREE.DynamicDrawUsage);
    this.beamGeo.setAttribute('aA', this.bA);
    this.beamGeo.setAttribute('aB', this.bB);
    this.beamGeo.setAttribute('aT', this.bT);
    this.beamGeo.instanceCount = MAX_BEAMS;
    this.beamMat = new THREE.ShaderMaterial({
      vertexShader: beamVert,
      fragmentShader: beamFrag,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uRes: { value: new THREE.Vector2(1, 1) },
        uWidth: { value: 2 },
        uTime: { value: 0 },
        uReduced: { value: 0 },
        uColor: { value: GOLD_BEAM.clone() },
      },
    });
    this.beams = new THREE.Mesh(this.beamGeo, this.beamMat);
    this.beams.frustumCulled = false;
    this.beams.renderOrder = 7;
    this.beams.visible = false;
  }

  /** Quantas faixas o arco usa agora (0 = escondido). */
  get laneCount(): number {
    return this.lanes;
  }

  /** Skills com lugar no arco. */
  get count(): number {
    return this.visibleSkills().length;
  }

  // ---------------------------------------------------------------- dados

  /**
   * Refaz os nós a partir da lista do store (por slot). `live`: erros novos viram vermelho por
   * alguns segundos (o replay do histórico não anima). `nowMs`: relógio do servidor.
   */
  setSkills(list: readonly SkillView[], nowMs: number, live: boolean): void {
    const sorted = [...list].sort((a, b) => a.slot - b.slot);
    this.skills = sorted;
    this.vis = sorted.filter((s) => skillArcIndex(s.slot) !== null);
    this.slotOf.clear();
    const local = Date.now();
    for (const s of sorted) {
      this.slotOf.set(s.name, s.slot);
      const prev = this.prevErrors.get(s.name);
      if (live && prev !== undefined && s.errors > prev) this.errorAt.set(s.name, local);
      this.prevErrors.set(s.name, s.errors);
    }
    const count = this.visibleSkills().length;
    this.lanes = skillArcLanes(this.slotSpan);
    this.rebuildPositions();
    this.rebuildLine();
    this.nowMs = nowMs;
    this.refreshState(local);
    this.group.visible = count > 0;
    // sempre visível com skills: o programa do feixe compila junto com o dos nós (sem soluço no primeiro uso)
    this.beams.visible = count > 0;
    this.labelsDirty = true;
  }

  /** Nós visíveis (os que têm lugar no arco). */
  private visibleSkills(): SkillView[] {
    return this.vis;
  }

  /** Instância i = i-ésima skill visível; a posição só depende do slot. */
  private rebuildPositions(): void {
    const vis = this.visibleSkills();
    const pos = this.aPos.array as Float32Array;
    for (let i = 0; i < vis.length; i++) {
      const p = skillLocalPosition((vis[i] as SkillView).slot);
      if (!p) continue;
      pos[i * 3] = p[0];
      pos[i * 3 + 1] = p[1];
      pos[i * 3 + 2] = p[2];
    }
    this.aPos.needsUpdate = true;
    this.nodeGeo.instanceCount = vis.length;
    this.updateWorldPositions();
  }

  private rebuildLine(): void {
    const arr = this.lineGeo.getAttribute('position').array as Float32Array;
    const SUB = 3;
    let n = 0;
    for (const span of skillLaneSpans(this.slotSpan)) {
      const r = SKILL_ARC.radius + span.lane * SKILL_ARC.laneGap;
      const steps = (span.max - span.min) * SUB;
      for (let i = 0; i < steps; i++) {
        for (const k of [i, i + 1]) {
          const phi = (span.min + k / SUB) * SKILL_ARC.step;
          arr[n++] = Math.cos(phi) * r;
          arr[n++] = Math.sin(phi) * r;
          arr[n++] = 0;
        }
      }
    }
    this.lineGeo.getAttribute('position').needsUpdate = true;
    this.lineGeo.setDrawRange(0, n / 3);
  }

  /** Maior slot com lugar no arco + 1 (a lista pode ter buracos): define faixas e traço. */
  get slotSpan(): number {
    return this.skills.reduce((m, s) => (skillArcIndex(s.slot) ? Math.max(m, s.slot + 1) : m), 0);
  }

  /** Estado visual (preenchimento, recência, erro) a cada STATE_MS ou quando a lista muda. */
  private refreshState(local: number): void {
    const vis = this.visibleSkills();
    const st = this.aState.array as Float32Array;
    const ex = this.aExtra.array as Float32Array;
    for (let i = 0; i < vis.length; i++) {
      const s = vis[i] as SkillView;
      const used = s.uses > 0 || s.lastUsedAt !== null;
      st[i * 4] = used ? 1 : 0;
      st[i * 4 + 1] = skillRecency(s.lastUsedAt, this.nowMs);
      st[i * 4 + 2] = s.installed ? 0 : 1;
      const e = this.errorAt.get(s.name);
      st[i * 4 + 3] = e !== undefined && local - e < ERROR_MS ? 1 : 0;
      ex[i * 3] = this.flashAt.get(s.name) ?? -1000;
      ex[i * 3 + 1] = s.name === this.hover || s.name === this.focus ? 1 : 0;
      ex[i * 3 + 2] = s.running > 0 ? 1 : 0;
    }
    this.aState.needsUpdate = true;
    this.aExtra.needsUpdate = true;
  }

  private indexOf(name: string): number {
    const vis = this.visibleSkills();
    return vis.findIndex((s) => s.name === name);
  }

  /** Posição de mundo do nó (em `out`); false se a skill não tem lugar no arco. */
  worldOf(name: string, out: THREE.Vector3): boolean {
    const slot = this.slotOf.get(name);
    if (slot === undefined) return false;
    const p = skillLocalPosition(slot);
    if (!p) return false;
    out.set(p[0] + this.group.position.x, p[1], p[2]);
    return true;
  }

  private updateWorldPositions(): void {
    const vis = this.visibleSkills();
    const x = this.group.position.x;
    for (let i = 0; i < vis.length; i++) {
      const p = skillLocalPosition((vis[i] as SkillView).slot);
      if (!p) continue;
      this.world[i * 3] = p[0] + x;
      this.world[i * 3 + 1] = p[1];
      this.world[i * 3 + 2] = p[2];
    }
  }

  // ---------------------------------------------------------------- interação

  setHover(name: string | null): void {
    if (this.hover === name) return;
    this.hover = name;
    this.refreshState(Date.now());
    this.labelsDirty = true;
  }

  setFocus(name: string | null): void {
    this.focus = name;
    this.refreshState(Date.now());
  }

  /** Raio contra os nós (tolerância mínima em pixels): o mais próximo da câmera. */
  pick(ray: THREE.Ray): { name: string; t: number } | null {
    const vis = this.visibleSkills();
    let best: { name: string; t: number } | null = null;
    for (let i = 0; i < vis.length; i++) {
      this.tmp.set(this.world[i * 3] as number, this.world[i * 3 + 1] as number, this.world[i * 3 + 2] as number);
      const dist = ray.origin.distanceTo(this.tmp);
      ray.closestPointToPoint(this.tmp, this.tmp2);
      if (this.tmp2.distanceTo(this.tmp) > Math.max(0.9, dist * 0.012)) continue;
      if (this.tmp3.copy(this.tmp2).sub(ray.origin).dot(ray.direction) < 0) continue;
      if (!best || dist < best.t) best = { name: (vis[i] as SkillView).name, t: dist };
    }
    return best;
  }

  // ---------------------------------------------------------------- uso ao vivo

  /**
   * Clarão no nó e feixe até o destino (`target` = planeta do agente que usou; null = buraco negro).
   * Sem animação se a skill não tem nó. O destino é uma referência viva (o planeta se move).
   */
  use(name: string, target: SkillBeamTarget): void {
    const idx = this.indexOf(name);
    if (idx < 0) return;
    this.flashAt.set(name, this.t);
    this.refreshState(Date.now());
    const slot = this.nextBeamSlot();
    const b: Beam = { slot, start: this.t, target, node: name };
    const at = this.activeBeams.findIndex((x) => x.slot === slot);
    if (at >= 0) this.activeBeams.splice(at, 1);
    this.activeBeams.push(b);
    (this.bT.array as Float32Array)[slot * 4] = this.t;
    this.bT.needsUpdate = true;
    this.writeBeam(b);
  }

  private nextBeamSlot(): number {
    const s = this.beamNext;
    this.beamNext = (this.beamNext + 1) % MAX_BEAMS;
    return s;
  }

  private writeBeam(b: Beam): void {
    if (!this.worldOf(b.node, this.tmp)) return;
    const a = this.bA.array as Float32Array;
    const o = this.bB.array as Float32Array;
    a[b.slot * 3] = this.tmp.x;
    a[b.slot * 3 + 1] = this.tmp.y;
    a[b.slot * 3 + 2] = this.tmp.z;
    if (b.target) this.tmp2.copy(b.target);
    else this.tmp2.set(0, 0, 0);
    if (!b.target) {
      // termina na borda da sombra, na direção do nó
      this.tmp2.copy(this.tmp).setLength(HOLE_STOP);
    }
    o[b.slot * 3] = this.tmp2.x;
    o[b.slot * 3 + 1] = this.tmp2.y;
    o[b.slot * 3 + 2] = this.tmp2.z;
    this.bA.needsUpdate = true;
    this.bB.needsUpdate = true;
  }

  // ---------------------------------------------------------------- por quadro

  setQuality(q: QualitySettings): void {
    this.nodeMat.uniforms.uDetail!.value = DETAIL_BY_LEVEL[q.level];
    this.maxLabels = LABELS_BY_LEVEL[q.level];
    this.beamWidth = q.level === 'baixa' ? 1.5 : 2;
    this.labelsDirty = true;
  }

  setLabelsVisible(v: boolean): void {
    this.labelsOn = v;
    this.labelsDirty = true;
  }

  /** `outer`: borda do sistema (cinturão incluído); o arco acompanha com suavização. */
  update(opts: {
    dt: number;
    t: number;
    now: number;
    nowMs: number;
    reduced: boolean;
    outer: number;
    camera: THREE.PerspectiveCamera;
    drawSize: THREE.Vector2;
    pixelRatio: number;
    cssW: number;
    cssH: number;
  }): void {
    this.t = opts.t;
    this.reduced = opts.reduced;
    this.nowMs = opts.nowMs;
    if (this.count === 0) {
      this.activeBeams.length = 0;
      return;
    }
    this.targetX = skillArcCenterX(opts.outer);
    const g = this.group;
    const before = g.position.x;
    g.position.x = !this.placed || opts.reduced ? this.targetX : g.position.x + (this.targetX - g.position.x) * (1 - Math.exp(-opts.dt * 2.5));
    if (Math.abs(g.position.x - this.targetX) < 1e-3) g.position.x = this.targetX;
    this.placed = true;
    if (g.position.x !== before) {
      g.updateMatrixWorld();
      this.updateWorldPositions();
    }

    const nu = this.nodeMat.uniforms;
    nu.uRes!.value.copy(opts.drawSize);
    nu.uPx!.value = opts.pixelRatio;
    nu.uTime!.value = opts.t;
    nu.uReduced!.value = opts.reduced ? 1 : 0;
    const bu = this.beamMat.uniforms;
    bu.uRes!.value.copy(opts.drawSize);
    bu.uTime!.value = opts.t;
    bu.uReduced!.value = opts.reduced ? 1 : 0;
    bu.uWidth!.value = this.beamWidth * opts.pixelRatio;
    this.size.set(opts.cssW, opts.cssH);

    // feixes ativos: acompanham o planeta e o arco; saem quando acabam
    if (this.activeBeams.length > 0) {
      for (let i = this.activeBeams.length - 1; i >= 0; i--) {
        const b = this.activeBeams[i] as Beam;
        if (opts.t - b.start > BEAM_LIFE_S + 0.05 || opts.t < b.start) {
          this.activeBeams.splice(i, 1);
          continue;
        }
        this.writeBeam(b);
      }
    }

    if (opts.now - this.stateAt >= STATE_MS) {
      this.stateAt = opts.now;
      this.refreshState(Date.now());
    }
    if (this.labelsDirty || opts.now - this.labelAt >= LABEL_MS) {
      this.labelAt = opts.now;
      this.labelsDirty = false;
      this.assignLabels(opts.camera);
    }
  }

  // ---------------------------------------------------------------- rótulos

  private makeLabel(): { obj: CSS2DObject; el: HTMLDivElement; txt: HTMLSpanElement; name: string | null; cls: string } {
    const el = document.createElement('div');
    el.className = 'label skill';
    const txt = document.createElement('span');
    txt.className = 'txt';
    el.appendChild(txt);
    const obj = new CSS2DObject(el);
    obj.visible = false;
    this.group.add(obj);
    return { obj, el, txt, name: null, cls: '' };
  }

  private applyLabel(l: { obj: CSS2DObject; el: HTMLDivElement; txt: HTMLSpanElement; name: string | null; cls: string }, s: SkillView | null, extra: string, off: number): void {
    if (!s) {
      l.name = null;
      l.obj.visible = false;
      return;
    }
    const slotPos = skillLocalPosition(s.slot);
    if (!slotPos) {
      l.obj.visible = false;
      return;
    }
    if (l.name !== s.name) {
      l.name = s.name;
      l.txt.textContent = s.name.length > MAX_LABEL_CHARS ? `${s.name.slice(0, MAX_LABEL_CHARS - 1)}…` : s.name;
      l.obj.position.set(slotPos[0], slotPos[1], slotPos[2]);
    }
    l.el.style.setProperty('--off', `${off.toFixed(1)}px`);
    const used = s.uses > 0 || s.lastUsedAt !== null;
    const e = this.errorAt.get(s.name);
    const err = e !== undefined && Date.now() - e < ERROR_MS;
    const cls = `label skill${used ? ' used' : ''}${s.installed ? '' : ' plugin'}${s.running > 0 ? ' running' : ''}${err ? ' error' : ''}${extra}`;
    if (cls !== l.cls) {
      l.cls = cls;
      l.el.className = cls;
    }
    l.obj.visible = true;
  }

  /**
   * Escolhe os rótulos: relevância (em execução, usada há pouco, perto da câmera) e sem sobreposição
   * em tela (retângulos entre si e sobre os outros nós). O resto aparece no hover.
   */
  private assignLabels(camera: THREE.PerspectiveCamera): void {
    const vis = this.visibleSkills();
    const w = this.size.x || 1;
    const h = this.size.y || 1;
    const hoverIdx = this.hover ? vis.findIndex((s) => s.name === this.hover) : -1;
    const showAll = this.labelsOn && vis.length > 0;
    // projeção de todos os nós (posição de tela em px CSS)
    camera.updateMatrixWorld();
    const cand: Array<{ i: number; score: number }> = [];
    for (let i = 0; i < vis.length; i++) {
      this.tmp.set(this.world[i * 3] as number, this.world[i * 3 + 1] as number, this.world[i * 3 + 2] as number);
      const dist = camera.position.distanceTo(this.tmp);
      this.tmp.project(camera);
      const sx = (this.tmp.x * 0.5 + 0.5) * w;
      const sy = (-this.tmp.y * 0.5 + 0.5) * h;
      const rPx = Math.min(NODE_MAX_PX, Math.max(NODE_MIN_PX, ((NODE_WORLD_R * camera.projectionMatrix.elements[5]!) / Math.max(dist, 0.01)) * (h / 2)));
      this.off[i] = rPx * (i === hoverIdx ? 1.55 : 1) + LABEL_GAP_PX;
      this.screen[i * 3] = sx;
      this.screen[i * 3 + 1] = sy;
      const inView = this.tmp.z < 1 && sx > -20 && sx < w + 20 && sy > -20 && sy < h + 20;
      this.screen[i * 3 + 2] = inView ? 1 : 0;
      if (!inView) continue;
      const s = vis[i] as SkillView;
      const used = s.uses > 0 || s.lastUsedAt !== null;
      const near = Math.max(0, 1 - dist / 220);
      let score = (s.running > 0 ? 3 : 0) + (used ? 1 + skillRecency(s.lastUsedAt, this.nowMs) : 0) + near * 1.2 + (s.installed ? 0.05 : 0);
      if (this.errorAt.has(s.name) && Date.now() - (this.errorAt.get(s.name) as number) < ERROR_MS) score += 2;
      if (this.poolHas(s.name)) score += 0.6; // histerese: não troca à toa
      if (i === hoverIdx) score += 100;
      cand.push({ i, score });
    }
    cand.sort((a, b) => b.score - a.score);
    const rects: Array<[number, number, number, number]> = [];
    const chosen: number[] = [];
    const limit = showAll ? this.maxLabels : 0;
    for (const c of cand) {
      if (chosen.length >= limit) break;
      const s = vis[c.i] as SkillView;
      const sx = this.screen[c.i * 3] as number;
      const sy = this.screen[c.i * 3 + 1] as number;
      const len = Math.min(s.name.length, MAX_LABEL_CHARS);
      const off = this.off[c.i] as number;
      const r: [number, number, number, number] = [sx + off, sy - LABEL_H_PX / 2, sx + off + len * CHAR_PX + 4, sy + LABEL_H_PX / 2];
      if (rects.some((o) => r[0] < o[2] && r[2] > o[0] && r[1] < o[3] && r[3] > o[1])) continue;
      // nenhum outro nó (visível em tela) dentro do retângulo
      let blocked = false;
      for (let j = 0; j < vis.length; j++) {
        if (j === c.i || !this.screen[j * 3 + 2]) continue;
        const nx = this.screen[j * 3] as number;
        const ny = this.screen[j * 3 + 1] as number;
        if (nx > r[0] - 3 && nx < r[2] && ny > r[1] - 3 && ny < r[3] + 3) {
          blocked = true;
          break;
        }
      }
      if (blocked && c.i !== hoverIdx) continue;
      rects.push(r);
      chosen.push(c.i);
    }
    // aplica ao pool
    while (this.labelPool.length < chosen.length) this.labelPool.push(this.makeLabel());
    for (let k = 0; k < this.labelPool.length; k++) {
      const l = this.labelPool[k] as (typeof this.labelPool)[number];
      const idx = chosen[k];
      this.applyLabel(l, idx === undefined ? null : (vis[idx] as SkillView), idx !== undefined && idx === hoverIdx ? ' hover' : '', idx === undefined ? 0 : (this.off[idx] as number));
    }
    // hover num nó sem rótulo: rótulo extra, mesmo que a sobreposição o impeça
    if (this.labelsOn && hoverIdx >= 0 && !chosen.includes(hoverIdx)) {
      if (!this.hoverLabel) this.hoverLabel = this.makeLabel();
      this.applyLabel(this.hoverLabel, vis[hoverIdx] as SkillView, ' hover', this.off[hoverIdx] as number);
    } else if (this.hoverLabel) {
      this.applyLabel(this.hoverLabel, null, '', 0);
    }
  }

  private poolHas(name: string): boolean {
    for (const l of this.labelPool) if (l.name === name && l.obj.visible) return true;
    return false;
  }

  dispose(): void {
    for (const l of [...this.labelPool, ...(this.hoverLabel ? [this.hoverLabel] : [])]) {
      l.obj.removeFromParent();
      l.el.remove();
    }
    this.labelPool.length = 0;
    this.hoverLabel = null;
    this.nodeGeo.dispose();
    this.nodeMat.dispose();
    this.lineGeo.dispose();
    this.lineMat.dispose();
    this.beamGeo.dispose();
    this.beamMat.dispose();
  }
}
