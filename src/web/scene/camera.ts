// Câmera: OrbitControls com inércia, voo suave até um planeta (e acompanhamento depois)
// ou até a visão geral. O alvo segue o planeta em órbita; arrastar continua funcionando.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

const MIN_DISTANCE = 4;
const MIN_FROM_ORIGIN = 3;
const MAX_DISTANCE = 600;

function easeInOut(x: number): number {
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
}

type Flight = {
  t: number;
  dur: number;
  /** Alvo vivo (posição do planeta) ou null para usar `fixedTarget`. */
  live: THREE.Vector3 | null;
};

const ZOOM_S = 0.35;

export class CameraRig {
  readonly controls: OrbitControls;
  /** O usuário já mexeu na câmera (impede o reenquadramento automático). */
  userMoved = false;

  private readonly camera: THREE.PerspectiveCamera;
  private follow: THREE.Vector3 | null = null;
  private readonly followLast = new THREE.Vector3();
  private flight: Flight | null = null;
  private readonly fromTarget = new THREE.Vector3();
  private readonly fromOffset = new THREE.Vector3();
  private readonly toOffset = new THREE.Vector3();
  private readonly fixedTarget = new THREE.Vector3();
  private readonly tmpTarget = new THREE.Vector3();
  private readonly tmpOffset = new THREE.Vector3();
  private reduced: boolean;
  /** Zoom animado: distância ao alvo de `from` até `to` em `dur` s. */
  private zoom: { t: number; dur: number; from: number; to: number } | null = null;
  private readonly onStart = (): void => {
    this.userMoved = true;
    this.flight = null; // arrastar interrompe o voo; o acompanhamento continua
    this.zoom = null;
  };

  constructor(camera: THREE.PerspectiveCamera, dom: HTMLElement, reducedMotion: boolean) {
    this.camera = camera;
    this.reduced = reducedMotion;
    this.controls = new OrbitControls(camera, dom);
    const c = this.controls;
    c.enableDamping = true;
    c.dampingFactor = reducedMotion ? 0.2 : 0.07;
    c.rotateSpeed = 0.6;
    c.zoomSpeed = 0.8;
    c.screenSpacePanning = true;
    c.minDistance = MIN_DISTANCE;
    c.maxDistance = MAX_DISTANCE;
    c.addEventListener('start', this.onStart);
    c.update();
  }

  get following(): THREE.Vector3 | null {
    return this.follow;
  }

  /** Voo até o planeta (posição viva) e depois acompanha-o. */
  flyToPlanet(pos: THREE.Vector3, distance: number): void {
    const cam = this.camera.position;
    this.toOffset.copy(cam).sub(pos);
    if (this.toOffset.lengthSq() < 1e-6) this.toOffset.set(0, 0.3, 1);
    this.toOffset.normalize();
    if (this.toOffset.y < 0.15) {
      this.toOffset.y = 0.15;
      this.toOffset.normalize();
    }
    this.toOffset.multiplyScalar(distance);
    this.begin(pos);
  }

  /** Voo até um ponto fixo olhando dele a partir do deslocamento `offset`. */
  flyToFixed(target: THREE.Vector3, offset: THREE.Vector3, instant: boolean): void {
    this.fixedTarget.copy(target);
    this.toOffset.copy(offset);
    this.begin(null);
    if (instant) this.finish();
  }

  /** Aproxima (factor < 1) ou afasta (factor > 1) em relação ao alvo, com animação curta. */
  zoomBy(factor: number): void {
    if (!(factor > 0) || !Number.isFinite(factor)) return;
    this.userMoved = true;
    const cur = this.zoom ? this.zoom.to : this.camera.position.distanceTo(this.controls.target);
    const to = THREE.MathUtils.clamp(cur * factor, this.controls.minDistance, this.controls.maxDistance);
    this.zoom = { t: 0, dur: this.reduced ? 0.12 : ZOOM_S, from: this.camera.position.distanceTo(this.controls.target), to };
  }

  /** Para de acompanhar (ex.: planeta removido). */
  release(pos: THREE.Vector3): void {
    if (this.follow === pos) this.follow = null;
    if (this.flight?.live === pos) this.flight = null;
  }

  private begin(live: THREE.Vector3 | null): void {
    this.zoom = null;
    this.follow = null;
    this.fromTarget.copy(this.controls.target);
    this.fromOffset.copy(this.camera.position).sub(this.controls.target);
    this.flight = { t: 0, dur: this.reduced ? 0.4 : 1.2, live };
  }

  private finish(): void {
    const f = this.flight;
    if (!f) return;
    const dest = f.live ?? this.fixedTarget;
    this.controls.target.copy(dest);
    this.camera.position.copy(dest).add(this.toOffset);
    if (f.live) {
      this.follow = f.live;
      this.followLast.copy(f.live);
    }
    this.flight = null;
  }

  update(dt: number): void {
    const f = this.flight;
    if (f) {
      f.t += dt;
      const k = Math.min(1, f.t / f.dur);
      if (k >= 1) {
        this.finish();
      } else {
        const e = easeInOut(k);
        const dest = f.live ?? this.fixedTarget;
        this.tmpTarget.copy(this.fromTarget).lerp(dest, e);
        this.tmpOffset.copy(this.fromOffset).lerp(this.toOffset, e);
        this.controls.target.copy(this.tmpTarget);
        this.camera.position.copy(this.tmpTarget).add(this.tmpOffset);
      }
    } else if (this.follow) {
      // move câmera e alvo juntos com o planeta; o usuário continua orbitando livremente
      this.tmpTarget.copy(this.follow).sub(this.followLast);
      this.camera.position.add(this.tmpTarget);
      this.controls.target.add(this.tmpTarget);
      this.followLast.copy(this.follow);
    }
    const z = this.zoom;
    if (z) {
      z.t += dt;
      const k = Math.min(1, z.t / z.dur);
      const e = 1 - (1 - k) ** 3;
      this.tmpOffset.copy(this.camera.position).sub(this.controls.target);
      if (this.tmpOffset.lengthSq() > 1e-9) this.camera.position.copy(this.controls.target).add(this.tmpOffset.setLength(z.from + (z.to - z.from) * e));
      if (k >= 1) this.zoom = null;
    }
    this.controls.update();
    // nunca entra no horizonte do buraco negro
    const cam = this.camera.position;
    if (cam.lengthSq() < MIN_FROM_ORIGIN * MIN_FROM_ORIGIN) cam.setLength(MIN_FROM_ORIGIN);
  }

  dispose(): void {
    this.controls.removeEventListener('start', this.onStart);
    this.controls.dispose();
  }
}
