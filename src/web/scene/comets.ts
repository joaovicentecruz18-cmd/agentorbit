// Cometas = sessões abertas do Claude Code. Um por sessão: cabeça pequena e brilhante, cauda em
// arco de ~70° que some no fim, e um círculo da órbita bem fraco. Ativa = brilhante e rápido;
// ociosa = apagada e lenta. Só mostra o que vem do store (nada de dado fictício).
import * as THREE from 'three';
import type { SessionView } from '../../shared/protocol.ts';
import { COMET_SPEED_ACTIVE, COMET_SPEED_IDLE, COMET_TAIL_ARC, cometOrbit, orbitPosition, type CometOrbit } from './layout.ts';
import tailFrag from './shaders/comet.tail.frag.glsl?raw';
import tailVert from './shaders/comet.tail.vert.glsl?raw';
import headFrag from './shaders/comet.head.frag.glsl?raw';
import headVert from './shaders/comet.head.vert.glsl?raw';

const TAU = Math.PI * 2;
/** Entrada e saída com fade (s). */
export const COMET_FADE_S = 1.5;
/** Teto de cometas desenhados (os mais recentes), por causa das chamadas de desenho. */
export const MAX_COMETS = 16;
const TAIL_SEGMENTS = 56;
const CIRCLE_POINTS = 256;
const GOLD_WHITE = new THREE.Color(1.0, 0.9, 0.68);

/** Geometria compartilhada da cauda (fita: dois vértices por ponto). */
function makeTailGeometry(): THREE.BufferGeometry {
  const n = TAIL_SEGMENTS + 1;
  const s = new Float32Array(n * 2);
  const side = new Float32Array(n * 2);
  const idx: number[] = [];
  for (let i = 0; i < n; i++) {
    s[i * 2] = s[i * 2 + 1] = i / TAIL_SEGMENTS;
    side[i * 2] = -1;
    side[i * 2 + 1] = 1;
    if (i < TAIL_SEGMENTS) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 2 * 3), 3));
  g.setAttribute('aS', new THREE.BufferAttribute(s, 1));
  g.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
  g.setIndex(idx);
  return g;
}

export class CometView {
  readonly sessionId: string;
  readonly group = new THREE.Group();
  /** Posição mundial da cabeça (referência viva). */
  readonly head: THREE.Vector3;
  readonly orbit: CometOrbit;
  leaving = false;
  /** 0..1 (fade de entrada/saída). */
  fade = 0;

  private radius: number;
  private theta: number;
  private bright: number;
  private speed: number;
  private active: boolean;
  private readonly tailMat: THREE.ShaderMaterial;
  private readonly headMat: THREE.ShaderMaterial;
  private readonly circleMat: THREE.LineBasicMaterial;
  private readonly circle: THREE.LineLoop;
  private readonly circleGeo: THREE.BufferGeometry;
  private readonly headGeo = new THREE.BufferGeometry();
  private readonly headPoints: THREE.Points;

  constructor(sessionId: string, outer: number, active: boolean, tailGeo: THREE.BufferGeometry) {
    this.sessionId = sessionId;
    this.orbit = cometOrbit(sessionId, outer);
    this.radius = this.orbit.radius;
    this.theta = this.orbit.phase;
    this.active = active;
    this.bright = active ? 1 : 0.3;
    this.speed = active ? COMET_SPEED_ACTIVE : COMET_SPEED_IDLE;

    this.tailMat = new THREE.ShaderMaterial({
      vertexShader: tailVert,
      fragmentShader: tailFrag,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uR: { value: this.radius },
        uInc: { value: this.orbit.inclination },
        uNode: { value: this.orbit.node },
        uTheta: { value: this.theta },
        uDir: { value: this.orbit.direction },
        uArc: { value: COMET_TAIL_ARC },
        uWidth: { value: 2 },
        uRes: { value: new THREE.Vector2(1, 1) },
        uAlpha: { value: 0 },
        uColor: { value: GOLD_WHITE.clone() },
      },
    });
    const tail = new THREE.Mesh(tailGeo, this.tailMat);
    tail.frustumCulled = false;
    tail.renderOrder = 4;

    this.headGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));
    this.headMat = new THREE.ShaderMaterial({
      vertexShader: headVert,
      fragmentShader: headFrag,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uSize: { value: 8 }, uAlpha: { value: 0 }, uColor: { value: new THREE.Color(1, 0.93, 0.75) } },
    });
    this.headPoints = new THREE.Points(this.headGeo, this.headMat);
    this.headPoints.frustumCulled = false;
    this.headPoints.renderOrder = 5;
    this.head = this.headPoints.position;

    // círculo da órbita: raio 1 com a inclinação e o nó aplicados; a escala dá o raio
    const pts = new Float32Array(CIRCLE_POINTS * 3);
    for (let i = 0; i < CIRCLE_POINTS; i++) {
      const [x, y, z] = orbitPosition(1, this.orbit.inclination, this.orbit.node, (i / CIRCLE_POINTS) * TAU);
      pts[i * 3] = x;
      pts[i * 3 + 1] = y;
      pts[i * 3 + 2] = z;
    }
    this.circleGeo = new THREE.BufferGeometry();
    this.circleGeo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
    this.circleMat = new THREE.LineBasicMaterial({ color: 0xd9c9a3, transparent: true, opacity: 0, depthWrite: false });
    this.circle = new THREE.LineLoop(this.circleGeo, this.circleMat);
    this.circle.frustumCulled = false;
    this.circle.renderOrder = 3;

    this.group.add(this.circle, tail, this.headPoints);
    this.place();
  }

  setActive(active: boolean): void {
    this.active = active;
  }

  private place(): void {
    const [x, y, z] = orbitPosition(this.radius, this.orbit.inclination, this.orbit.node, this.theta);
    this.head.set(x, y, z);
  }

  /** Quando o fade de saída termina, o chamador descarta. */
  update(dt: number, realDt: number, targetRadius: number, speedScale: number, res: THREE.Vector2, dpr: number, camPos: THREE.Vector3): boolean {
    const k = 1 - Math.exp(-dt / 0.5);
    this.bright += ((this.active ? 1 : 0.3) - this.bright) * k;
    this.speed += ((this.active ? COMET_SPEED_ACTIVE : COMET_SPEED_IDLE) - this.speed) * k;
    this.radius += (targetRadius - this.radius) * (1 - Math.exp(-dt / 1.5));
    this.theta = (this.theta + this.orbit.direction * this.speed * speedScale * dt) % TAU;
    // fade usa tempo real: entra e sai mesmo com a animação pausada
    this.fade = THREE.MathUtils.clamp(this.fade + (this.leaving ? -realDt : realDt) / COMET_FADE_S, 0, 1);
    this.place();

    const e = this.fade * this.fade * (3 - 2 * this.fade);
    const tu = this.tailMat.uniforms;
    tu.uR!.value = this.radius;
    tu.uTheta!.value = this.theta;
    tu.uAlpha!.value = e * (0.18 + 0.82 * this.bright);
    tu.uWidth!.value = (1.7 + 1.0 * this.bright) * dpr;
    (tu.uRes!.value as THREE.Vector2).copy(res);
    // perto da câmera (foco de planeta) a cabeça e o círculo somem
    const nearHead = THREE.MathUtils.smoothstep(this.head.distanceTo(camPos), 8, 40);
    const nearCircle = THREE.MathUtils.smoothstep(Math.abs(camPos.length() - this.radius), 4, 20);
    this.headMat.uniforms.uAlpha!.value = e * (0.35 + 0.65 * this.bright) * nearHead;
    this.headMat.uniforms.uSize!.value = (5 + 3 * this.bright) * dpr;
    this.circle.scale.setScalar(this.radius);
    this.circleMat.opacity = 0.035 * e * (0.5 + 0.5 * this.bright) * nearCircle;
    return this.leaving && this.fade <= 0;
  }

  dispose(): void {
    this.group.removeFromParent();
    this.tailMat.dispose();
    this.headMat.dispose();
    this.circleMat.dispose();
    this.circleGeo.dispose();
    this.headGeo.dispose();
  }
}

/** Mantém um CometView por sessão aberta e anima entrada/saída. */
export class CometSystem {
  readonly group = new THREE.Group();
  private readonly comets = new Map<string, CometView>();
  private readonly tailGeo = makeTailGeometry();
  private readonly res = new THREE.Vector2(1, 1);

  /** `active`: sessão com evento recente (mais brilhante e rápida). Ordem de `sessions` = mais antiga primeiro. */
  setSessions(sessions: readonly SessionView[], isActive: (s: SessionView) => boolean, outer: number): void {
    // teto: os mais recentes (por último evento)
    const wanted = sessions.length > MAX_COMETS ? [...sessions].sort((a, b) => b.lastEventAt - a.lastEventAt).slice(0, MAX_COMETS) : sessions;
    const ids = new Set(wanted.map((s) => s.id));
    for (const [id, c] of this.comets) if (!ids.has(id)) c.leaving = true;
    for (const s of wanted) {
      const c = this.comets.get(s.id);
      if (c) {
        c.leaving = false;
        c.setActive(isActive(s));
      } else {
        const nc = new CometView(s.id, outer, isActive(s), this.tailGeo);
        this.comets.set(s.id, nc);
        this.group.add(nc.group);
      }
    }
  }

  update(dt: number, realDt: number, outer: number, speedScale: number, size: THREE.Vector2, dpr: number, camPos: THREE.Vector3): void {
    this.res.copy(size);
    for (const [id, c] of this.comets) {
      // o raio-alvo acompanha a borda do sistema (cinturão cresce quando entra planeta)
      const target = cometOrbit(id, outer).radius;
      if (c.update(dt, realDt, target, speedScale, this.res, dpr, camPos)) {
        this.comets.delete(id);
        c.dispose();
      }
    }
  }

  /** Cabeças pickáveis (as que não estão saindo). */
  *heads(): IterableIterator<{ id: string; position: THREE.Vector3 }> {
    for (const [id, c] of this.comets) if (!c.leaving && c.fade > 0.4) yield { id, position: c.head };
  }

  get count(): number {
    return this.comets.size;
  }

  dispose(): void {
    for (const c of this.comets.values()) c.dispose();
    this.comets.clear();
    this.tailGeo.dispose();
    this.group.removeFromParent();
  }
}
