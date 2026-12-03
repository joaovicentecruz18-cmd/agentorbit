// Buraco negro: estado do disco (atividade, respiração, pulsos, impactos) e o material da lente.
// O ray marching em si fica em shaders/blackhole.lens.frag.glsl; aqui só os uniforms.
import * as THREE from 'three';
import type { QualitySettings } from './quality.ts';
import type { BlackHoleControl, FrameInfo, SceneModule } from './types.ts';
import { DUST_GLSL, dustUniforms } from './dust.ts';
import fullscreenVert from './shaders/post.fullscreen.vert.glsl?raw';
import lensFrag from './shaders/blackhole.lens.frag.glsl?raw';
import noiseGlsl from './shaders/noise.glsl?raw';

const MAX_PULSES = 4;
const MAX_IMPACTS = 8;
const PULSE_SECONDS = 1.5;
const IMPACT_SECONDS = 1.0;
/** Raio da esfera de influência da lente (precisa bater com R_INF no shader). */
export const LENS_RADIUS = 14;

const EMBER = new THREE.Color(1.0, 0.32, 0.1);
const HOT = new THREE.Color(1.0, 0.78, 0.5);
const WHITE = new THREE.Color(1, 1, 1);

export class BlackHole implements BlackHoleControl, SceneModule {
  readonly material: THREE.ShaderMaterial;
  readonly diskLight = { color: new THREE.Color(EMBER), intensity: 0.5 };

  private readonly reducedMotion: boolean;
  private targetActivity = 0;
  private activity = 0;
  private diskTime = 0;
  private dustTime = 0;

  private readonly pulseAge = new Float32Array(MAX_PULSES);
  private readonly pulseStr = new Float32Array(MAX_PULSES);
  private readonly impAge = new Float32Array(MAX_IMPACTS);
  private readonly impStr = new Float32Array(MAX_IMPACTS);
  private readonly impAngle = new Float32Array(MAX_IMPACTS);

  private readonly u: Record<string, THREE.IUniform>;
  private readonly pulseU: THREE.Vector2[];
  private readonly impAU: THREE.Vector2[];
  private readonly impCU: THREE.Color[];

  constructor(reducedMotion: boolean) {
    this.reducedMotion = reducedMotion;
    this.pulseU = Array.from({ length: MAX_PULSES }, () => new THREE.Vector2());
    this.impAU = Array.from({ length: MAX_IMPACTS }, () => new THREE.Vector2());
    this.impCU = Array.from({ length: MAX_IMPACTS }, () => new THREE.Color());
    this.u = {
      tDiffuse: { value: null },
      tDepth: { value: null },
      tSky: { value: null },
      uProj: { value: new THREE.Matrix4() },
      uInvProj: { value: new THREE.Matrix4() },
      uView: { value: new THREE.Matrix4() },
      uCamWorld: { value: new THREE.Matrix4() },
      uCamPos: { value: new THREE.Vector3() },
      uSteps: { value: 100 },
      uStepScale: { value: 1 },
      uOctaves: { value: 4 },
      uNebula: { value: 1 },
      uDiskT: { value: 0 },
      uIntensity: { value: 0.4 },
      uTempScale: { value: 0.5 },
      uWaveOn: { value: reducedMotion ? 0 : 1 },
      uPulse: { value: this.pulseU },
      uImpA: { value: this.impAU },
      uImpC: { value: this.impCU },
      uPhotonRing: { value: 1 },
      uHaze: { value: 1 },
      ...dustUniforms,
    };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.u,
      vertexShader: fullscreenVert,
      fragmentShader: [DUST_GLSL, noiseGlsl, lensFrag].join('\n'),
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    });
  }

  setSources(scene: THREE.Texture, depth: THREE.Texture, sky: THREE.Texture | null): void {
    this.u.tDiffuse!.value = scene;
    this.u.tDepth!.value = depth;
    this.u.tSky!.value = sky;
    this.u.uNebula!.value = sky ? 1 : 0;
  }

  /** Matrizes da câmera (já atualizadas) para o ray marching. */
  setCamera(camera: THREE.PerspectiveCamera): void {
    (this.u.uProj!.value as THREE.Matrix4).copy(camera.projectionMatrix);
    (this.u.uInvProj!.value as THREE.Matrix4).copy(camera.projectionMatrixInverse);
    (this.u.uView!.value as THREE.Matrix4).copy(camera.matrixWorldInverse);
    (this.u.uCamWorld!.value as THREE.Matrix4).copy(camera.matrixWorld);
    (this.u.uCamPos!.value as THREE.Vector3).setFromMatrixPosition(camera.matrixWorld);
  }

  setActivity(eventsPerMin: number): void {
    this.targetActivity = 1 - Math.exp(-Math.max(0, eventsPerMin) / 90);
  }

  pulse(strength: number): void {
    const s = Math.max(0, strength) * (this.reducedMotion ? 0.5 : 1);
    if (s <= 0) return;
    let slot = 0;
    let oldest = -1;
    for (let i = 0; i < MAX_PULSES; i++) {
      if ((this.pulseStr[i] as number) <= 0) {
        slot = i;
        oldest = Infinity;
        break;
      }
      if ((this.pulseAge[i] as number) > oldest) {
        oldest = this.pulseAge[i] as number;
        slot = i;
      }
    }
    this.pulseAge[slot] = 0;
    this.pulseStr[slot] = Math.min(s, 1.2);
  }

  impact(angle: number, color: THREE.ColorRepresentation = 0xffd9a0): void {
    let slot = 0;
    let oldest = -1;
    for (let i = 0; i < MAX_IMPACTS; i++) {
      if ((this.impStr[i] as number) <= 0) {
        slot = i;
        break;
      }
      if ((this.impAge[i] as number) > oldest) {
        oldest = this.impAge[i] as number;
        slot = i;
      }
    }
    this.impAge[slot] = 0;
    this.impStr[slot] = this.reducedMotion ? 0.5 : 1;
    this.impAngle[slot] = angle;
    (this.impCU[slot] as THREE.Color).set(color);
  }

  update(frame: FrameInfo): void {
    const dt = frame.dt;
    const rm = frame.reducedMotion;
    this.activity += (this.targetActivity - this.activity) * (1 - Math.exp(-dt / 1.2));
    const a = this.activity;

    // Respiração lenta (~6 s) que domina em repouso; mais fraca em reduced motion.
    const breath = 0.5 + 0.5 * Math.sin((frame.t * Math.PI * 2) / 6);
    const breathAmp = (1 - a) * (rm ? 0.5 : 1);
    this.diskTime += dt * (0.35 + 1.15 * a) * (rm ? 0.3 : 1);

    // Pulsos e impactos envelhecem só com o tempo de animação (pausa congela).
    let pulseGlow = 0;
    for (let i = 0; i < MAX_PULSES; i++) {
      const v = this.pulseU[i] as THREE.Vector2;
      if ((this.pulseStr[i] as number) > 0) {
        this.pulseAge[i] = (this.pulseAge[i] as number) + dt;
        const age01 = (this.pulseAge[i] as number) / PULSE_SECONDS;
        if (age01 >= 1) this.pulseStr[i] = 0;
        else pulseGlow += (this.pulseStr[i] as number) * (1 - age01) * (1 - age01);
        v.set(age01, this.pulseStr[i] as number);
      } else {
        v.set(1, 0);
      }
    }
    for (let i = 0; i < MAX_IMPACTS; i++) {
      const v = this.impAU[i] as THREE.Vector2;
      if ((this.impStr[i] as number) > 0) {
        this.impAge[i] = (this.impAge[i] as number) + dt;
        const k = 1 - (this.impAge[i] as number) / IMPACT_SECONDS;
        if (k <= 0) {
          this.impStr[i] = 0;
          v.set(0, 0);
        } else {
          v.set(this.impAngle[i] as number, k * k * (this.impStr[i] as number));
        }
      } else {
        v.set(0, 0);
      }
    }

    // Brasa em repouso (escura e avermelhada, nunca apagada) → disco vivo com atividade.
    const intensity = 0.3 + 0.12 * breath * breathAmp + 0.75 * Math.pow(a, 0.8);
    const temp = 0.5 + 0.1 * breath * breathAmp + 0.55 * a;
    this.u.uDiskT!.value = this.diskTime;
    this.u.uIntensity!.value = intensity;
    this.u.uTempScale!.value = temp;
    this.u.uWaveOn!.value = rm ? 0 : 1;
    // Poeira: brilho acompanha a atividade (como o disco); gira devagar (mais devagar ainda em reduced motion).
    this.dustTime += dt * (rm ? 0.25 : 1);
    dustUniforms.uDustT.value = this.dustTime;
    dustUniforms.uDustGain.value = (0.55 + 0.45 * a) * (1 + 0.3 * Math.min(pulseGlow, 1));

    const glow = Math.min(pulseGlow, 1.5);
    this.diskLight.color.copy(EMBER).lerp(HOT, a).lerp(WHITE, Math.min(glow * 0.3, 0.5));
    this.diskLight.intensity = 0.4 + 1.6 * intensity + 1.2 * glow;
  }

  setQuality(q: QualitySettings): void {
    this.u.uSteps!.value = q.lensSteps;
    this.u.uStepScale!.value = 120 / q.lensSteps;
    this.u.uOctaves!.value = q.noiseOctaves;
    this.u.uPhotonRing!.value = q.photonRing ? 1 : 0;
    this.u.uHaze!.value = q.diskHaze ? 1 : 0;
    dustUniforms.uDustQ.value = q.dustDetail;
  }

  dispose(): void {
    this.material.dispose();
  }
}
