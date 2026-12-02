// Céu: estrelas em 3 camadas com paralaxe + nebulosa procedural gravada num cubemap.
// Decoração com seed fixa: não representa dado nenhum.
import * as THREE from 'three';
import { QUALITY_PRESETS, type QualitySettings } from './quality.ts';
import type { FrameInfo, SceneModule } from './types.ts';
import nebulaVert from './shaders/sky.nebula.vert.glsl?raw';
import nebulaFrag from './shaders/sky.nebula.frag.glsl?raw';
import starsVert from './shaders/sky.stars.vert.glsl?raw';
import starsFrag from './shaders/sky.stars.frag.glsl?raw';

/** Distância e fração das estrelas de cada camada (a mais próxima tem mais paralaxe). */
const LAYERS = [
  { radius: 400, share: 0.2, size: 2.6 },
  { radius: 900, share: 0.3, size: 2.2 },
  { radius: 2000, share: 0.5, size: 1.9 },
] as const;
const CUBE_SIZE = 512;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Sky implements SceneModule {
  /** Cubemap da nebulosa (fonte do céu para os raios da lente que saem da tela). */
  readonly nebula: THREE.CubeTexture | null;
  private readonly scene: THREE.Scene;
  private readonly cubeRT: THREE.WebGLCubeRenderTarget;
  private readonly material: THREE.ShaderMaterial;
  private readonly layers: Array<{ points: THREE.Points; max: number; share: number }> = [];
  private readonly reducedMotion: boolean;
  private nebulaOn: boolean;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer, reducedMotion: boolean, pixelRatio: number) {
    this.scene = scene;
    this.reducedMotion = reducedMotion;

    // Grava a nebulosa uma vez (cena temporária só com a esfera).
    this.cubeRT = new THREE.WebGLCubeRenderTarget(CUBE_SIZE, {
      type: THREE.HalfFloatType,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    const bakeScene = new THREE.Scene();
    const bakeMat = new THREE.ShaderMaterial({ vertexShader: nebulaVert, fragmentShader: nebulaFrag, side: THREE.BackSide, depthWrite: false });
    const bakeMesh = new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), bakeMat);
    bakeScene.add(bakeMesh);
    const cubeCam = new THREE.CubeCamera(0.1, 50, this.cubeRT);
    cubeCam.update(renderer, bakeScene);
    bakeMesh.geometry.dispose();
    bakeMat.dispose();
    this.nebula = this.cubeRT.texture as unknown as THREE.CubeTexture;

    // Estrelas: gera o máximo (qualidade alta) uma vez; a qualidade só muda o drawRange.
    const total = QUALITY_PRESETS.alta.starCount;
    const rand = mulberry32(0x5eed1234);
    this.material = new THREE.ShaderMaterial({
      vertexShader: starsVert,
      fragmentShader: starsFrag,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uPx: { value: pixelRatio },
        uTime: { value: 0 },
        uTwinkle: { value: reducedMotion ? 0 : 1 },
      },
    });
    const tint = new THREE.Color();
    for (const L of LAYERS) {
      const n = Math.round(total * L.share);
      const pos = new Float32Array(n * 3);
      const col = new Float32Array(n * 3);
      const size = new Float32Array(n);
      const phase = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const z = rand() * 2 - 1;
        const ph = rand() * Math.PI * 2;
        const s = Math.sqrt(1 - z * z);
        pos[i * 3] = L.radius * s * Math.cos(ph);
        pos[i * 3 + 1] = L.radius * z;
        pos[i * 3 + 2] = L.radius * s * Math.sin(ph);
        // Temperatura: maioria branca/azulada, algumas amareladas e alaranjadas.
        const k = rand();
        if (k < 0.45) tint.setRGB(0.75, 0.85, 1.0);
        else if (k < 0.8) tint.setRGB(1.0, 0.97, 0.92);
        else if (k < 0.93) tint.setRGB(1.0, 0.85, 0.6);
        else tint.setRGB(1.0, 0.62, 0.4);
        const b = 0.25 + 1.6 * Math.pow(rand(), 5);
        col[i * 3] = tint.r * b;
        col[i * 3 + 1] = tint.g * b;
        col[i * 3 + 2] = tint.b * b;
        size[i] = L.size * (0.7 + 1.1 * Math.pow(rand(), 4));
        phase[i] = rand();
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
      g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
      g.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
      const points = new THREE.Points(g, this.material);
      points.frustumCulled = false;
      points.renderOrder = -1;
      scene.add(points);
      this.layers.push({ points, max: n, share: L.share });
    }
    this.nebulaOn = true;
    this.setQuality(QUALITY_PRESETS.alta);
  }

  setPixelRatio(pr: number): void {
    (this.material.uniforms.uPx as THREE.IUniform).value = pr;
  }

  setQuality(q: QualitySettings): void {
    for (const L of this.layers) L.points.geometry.setDrawRange(0, Math.min(L.max, Math.round(q.starCount * L.share)));
    this.nebulaOn = q.nebula;
    this.scene.background = q.nebula ? this.cubeRT.texture : new THREE.Color(0x000000);
  }

  get nebulaEnabled(): boolean {
    return this.nebulaOn;
  }

  update(frame: FrameInfo): void {
    (this.material.uniforms.uTime as THREE.IUniform).value = frame.t;
    (this.material.uniforms.uTwinkle as THREE.IUniform).value = this.reducedMotion || frame.reducedMotion ? 0 : 1;
  }

  dispose(): void {
    for (const L of this.layers) {
      this.scene.remove(L.points);
      L.points.geometry.dispose();
    }
    this.material.dispose();
    this.cubeRT.dispose();
    this.scene.background = null;
  }
}
