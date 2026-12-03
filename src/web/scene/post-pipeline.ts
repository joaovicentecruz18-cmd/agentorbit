// Cadeia de pós-processamento montada à mão:
// cena (HDR + depth) → lente do buraco negro (resolução reduzida) → composição → bloom → ACES (OutputPass).
import * as THREE from 'three';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { dustPassUniforms, dustScene } from './dust.ts';
import { LENS_RADIUS, type BlackHole } from './blackhole.ts';
import type { QualitySettings } from './quality.ts';
import fullscreenVert from './shaders/post.fullscreen.vert.glsl?raw';
import streakAddFrag from './shaders/post.streak-add.frag.glsl?raw';
import streakFrag from './shaders/post.streak.frag.glsl?raw';
import compositeFrag from './shaders/post.composite.frag.glsl?raw';

/** Limiar do bloom na visão geral (HDR linear); sobe de perto do buraco negro. */
const BLOOM_THRESHOLD = 1.3;

export class PostPipeline {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly bh: BlackHole;
  private sceneRT: THREE.WebGLRenderTarget;
  private readonly lensRT: THREE.WebGLRenderTarget;
  private readonly compRT: THREE.WebGLRenderTarget;
  private readonly fsScene = new THREE.Scene();
  private readonly fsCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: THREE.Mesh;
  private readonly compMat: THREE.ShaderMaterial;
  private readonly bloom: UnrealBloomPass;
  private readonly output: OutputPass;
  private readonly frustum = new THREE.Frustum();
  private readonly projView = new THREE.Matrix4();
  private readonly sphere = new THREE.Sphere(new THREE.Vector3(), LENS_RADIUS);
  private readonly streakA: THREE.WebGLRenderTarget;
  private readonly streakB: THREE.WebGLRenderTarget;
  private readonly streakMat: THREE.ShaderMaterial;
  private streakTex: THREE.Texture | null = null;
  private readonly streakAddMat: THREE.ShaderMaterial;
  private streak = 0;
  private streakK = 1;
  private readonly bhNdc = new THREE.Vector3();
  private width = 1;
  private height = 1;
  private lensScale = 1;
  private samples = 4;
  private bloomOn = true;
  private bloomBase = 0.6;

  constructor(renderer: THREE.WebGLRenderer, bh: BlackHole, sky: THREE.Texture | null) {
    this.renderer = renderer;
    this.bh = bh;
    this.sceneRT = this.makeSceneRT(1, 1, this.samples);
    const lensOpts = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    this.lensRT = new THREE.WebGLRenderTarget(1, 1, lensOpts);
    this.compRT = new THREE.WebGLRenderTarget(1, 1, { ...lensOpts });

    this.compMat = new THREE.ShaderMaterial({
      uniforms: { tScene: { value: null }, tLens: { value: this.lensRT.texture }, uLensOn: { value: 1 } },
      vertexShader: fullscreenVert,
      fragmentShader: compositeFrag,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    });
    // Rastro anamórfico: alvos de baixa resolução (largura/4 × altura/2), só na horizontal.
    this.streakA = new THREE.WebGLRenderTarget(1, 1, { ...lensOpts });
    this.streakB = new THREE.WebGLRenderTarget(1, 1, { ...lensOpts });
    const streakUniforms = (): Record<string, THREE.IUniform> => ({
      tSrc: { value: null },
      uTexel: { value: new THREE.Vector2(1, 1) },
      uDir: { value: new THREE.Vector2() },
      uMode: { value: 0 },
      uThreshold: { value: 1.1 },
      uCenter: { value: new THREE.Vector2(0.5, 0.5) },
      uRadius: { value: 0.2 },
      uAspect: { value: 1 },
      uStrength: { value: 0 },
    });
    this.streakMat = new THREE.ShaderMaterial({
      uniforms: streakUniforms(),
      vertexShader: fullscreenVert,
      fragmentShader: streakFrag,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    });
    this.streakAddMat = new THREE.ShaderMaterial({
      uniforms: { tStreak: { value: null }, uStreak: { value: 0 } },
      vertexShader: fullscreenVert,
      fragmentShader: streakAddFrag,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.quad = new THREE.Mesh(geo, this.compMat);
    this.quad.frustumCulled = false;
    this.fsScene.add(this.quad);

    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 1, 0.45, BLOOM_THRESHOLD);
    this.output = new OutputPass();
    this.output.renderToScreen = true;
    this.bh.setSources(this.sceneRT.texture, this.sceneRT.depthTexture as THREE.Texture, sky);
  }

  private makeSceneRT(w: number, h: number, samples: number): THREE.WebGLRenderTarget {
    const depth = new THREE.DepthTexture(w, h);
    depth.type = THREE.UnsignedIntType;
    depth.format = THREE.DepthFormat;
    return new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      depthBuffer: true,
      depthTexture: depth,
      samples,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
  }

  /** Tamanho do drawing buffer em pixels. */
  setSize(w: number, h: number): void {
    this.width = Math.max(1, w);
    this.height = Math.max(1, h);
    this.applySizes();
  }

  private applySizes(): void {
    this.sceneRT.setSize(this.width, this.height);
    this.compRT.setSize(this.width, this.height);
    this.lensRT.setSize(Math.max(1, Math.round(this.width * this.lensScale)), Math.max(1, Math.round(this.height * this.lensScale)));
    this.bloom.setSize(this.width, this.height);
    this.streakA.setSize(Math.max(1, Math.round(this.width / 4)), Math.max(1, Math.round(this.height / 2)));
    this.streakB.setSize(Math.max(1, Math.round(this.width / 4)), Math.max(1, Math.round(this.height / 2)));
  }

  setQuality(q: QualitySettings): void {
    this.lensScale = q.lensScale;
    this.bloomOn = q.bloom;
    this.bloomBase = q.bloomStrength;
    this.bloom.strength = q.bloomStrength;
    this.streak = q.streak;
    const samples = q.level === 'baixa' ? 0 : 4;
    if (samples !== this.samples) {
      // MSAA muda o armazenamento: recria o alvo da cena (e religa as texturas).
      this.samples = samples;
      this.sceneRT.dispose();
      this.sceneRT.depthTexture?.dispose();
      this.sceneRT = this.makeSceneRT(this.width, this.height, samples);
      this.bh.setSources(this.sceneRT.texture, this.sceneRT.depthTexture as THREE.Texture, this.bh.material.uniforms.tSky!.value as THREE.Texture | null);
    }
    this.applySizes();
  }

  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, dt: number): void {
    const r = this.renderer;
    r.setRenderTarget(this.sceneRT);
    r.render(scene, camera);

    // A lente só roda se a esfera de influência aparece na tela.
    this.projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projView);
    const lensOn = this.frustum.intersectsSphere(this.sphere);
    if (lensOn) {
      this.bh.setCamera(camera);
      this.quad.material = this.bh.material;
      r.setRenderTarget(this.lensRT);
      r.render(this.fsScene, this.fsCamera);
    }

    // rastro anamórfico a partir da luz da lente (só disco e anel de fótons), somado na composição
    const streakOn = lensOn && this.streak > 0 && this.renderStreak(camera);
    this.quad.material = this.compMat;
    this.compMat.uniforms.tScene!.value = this.sceneRT.texture;
    this.compMat.uniforms.uLensOn!.value = lensOn ? 1 : 0;
    r.setRenderTarget(this.compRT);
    r.render(this.fsScene, this.fsCamera);

    // poeira rasterizada depois da lente, só nos pixels que a lente não cobre
    dustPassUniforms.tDepth.value = this.sceneRT.depthTexture as THREE.Texture;
    dustPassUniforms.uRes.value.set(this.width, this.height);
    const prevAuto = r.autoClear;
    r.autoClear = false;
    r.setRenderTarget(this.compRT);
    r.render(dustScene, camera);
    r.autoClear = prevAuto;
    if (this.bloomOn) {
      // De perto o disco ocupa a tela e o bloom lavava tudo, até a sombra. Com o tamanho aparente do
      // disco, a força cai e o limiar sobe (só o mais quente brilha); a visão geral não muda.
      const ruv = this.diskRadiusUv(camera);
      const near = Math.min(1, Math.max(0, (ruv - 0.15) / 0.45));
      this.bloom.strength = this.bloomBase * Math.min(1, Math.max(0.35, (0.085 / ruv) ** 0.35));
      this.bloom.threshold = BLOOM_THRESHOLD + 1.8 * near;
      this.bloom.render(r, this.compRT, this.compRT, dt, false);
    }
    // O rastro entra depois do bloom (aditivo, sobre o quadro HDR), antes do tone mapping.
    if (streakOn) this.addStreak();
    this.output.render(r, this.compRT, this.compRT, dt, false);
  }

  /** Raio aparente do disco (8 unidades) em fração da altura da tela. */
  private diskRadiusUv(camera: THREE.PerspectiveCamera): number {
    return Math.max(0.01, (8 * camera.projectionMatrix.elements[5]! * 0.5) / Math.max(camera.position.length(), 1));
  }

  /** Rastro horizontal quente, só das partes mais brilhantes junto do buraco negro (alta e média). */
  private renderStreak(camera: THREE.PerspectiveCamera): boolean {
    const r = this.renderer;
    this.bhNdc.set(0, 0, 0).project(camera);
    // fora de vista (ou atrás da câmera): sem rastro
    if (this.bhNdc.z > 1 || Math.abs(this.bhNdc.x) > 1.6 || Math.abs(this.bhNdc.y) > 1.6) return false;
    const aspect = this.width / this.height;
    const mat = this.streakMat;
    const u = mat.uniforms;
    this.quad.material = mat;
    // 1) extração (com máscara em torno do buraco negro)
    u.tSrc!.value = this.lensRT.texture;
    (u.uTexel!.value as THREE.Vector2).set(1 / this.lensRT.width, 1 / this.lensRT.height);
    u.uMode!.value = 0;
    u.uThreshold!.value = 0.9;
    (u.uCenter!.value as THREE.Vector2).set(this.bhNdc.x * 0.5 + 0.5, this.bhNdc.y * 0.5 + 0.5);
    const radius = this.diskRadiusUv(camera);
    u.uRadius!.value = radius;
    // de perto (o disco ocupa muito da tela) a força cai: na visão geral radius ~0.07 (fator 1)
    this.streakK = Math.min(1, Math.max(0.1, 0.085 / radius) ** 1.5);
    u.uAspect!.value = aspect;
    r.setRenderTarget(this.streakA);
    r.render(this.fsScene, this.fsCamera);
    // 2) borrão horizontal em passes de passo 2^k (binomial, liso); alta alcança mais longe que média
    const passes = this.streak >= 20 ? 6 : 5;
    let src = this.streakA;
    let dst = this.streakB;
    u.uMode!.value = 1;
    (u.uTexel!.value as THREE.Vector2).set(1 / src.width, 1 / src.height);
    for (let k = 0; k < passes; k++) {
      u.tSrc!.value = src.texture;
      (u.uDir!.value as THREE.Vector2).set((2 ** k) / src.width, 0);
      r.setRenderTarget(dst);
      r.render(this.fsScene, this.fsCamera);
      [src, dst] = [dst, src];
    }
    this.streakTex = src.texture;
    return true;
  }

  /** Soma o rastro (tom quente) no quadro. */
  private addStreak(): void {
    const r = this.renderer;
    const m = this.streakAddMat;
    m.uniforms.tStreak!.value = this.streakTex;
    m.uniforms.uStreak!.value = this.streak * this.streakK;
    this.quad.material = m;
    const prev = r.autoClear;
    r.autoClear = false;
    r.setRenderTarget(this.compRT);
    r.render(this.fsScene, this.fsCamera);
    r.autoClear = prev;
  }

  dispose(): void {
    this.streakAddMat.dispose();
    this.streakA.dispose();
    this.streakB.dispose();
    this.streakMat.dispose();
    this.sceneRT.dispose();
    this.sceneRT.depthTexture?.dispose();
    this.lensRT.dispose();
    this.compRT.dispose();
    this.compMat.dispose();
    this.quad.geometry.dispose();
    this.bloom.dispose();
    this.output.dispose();
  }
}
