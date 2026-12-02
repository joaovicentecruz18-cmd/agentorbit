// Cadeia de pós-processamento montada à mão:
// cena (HDR + depth) → lente do buraco negro (resolução reduzida) → composição → bloom → ACES (OutputPass).
import * as THREE from 'three';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { LENS_RADIUS, type BlackHole } from './blackhole.ts';
import type { QualitySettings } from './quality.ts';
import fullscreenVert from './shaders/post.fullscreen.vert.glsl?raw';
import compositeFrag from './shaders/post.composite.frag.glsl?raw';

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
  private width = 1;
  private height = 1;
  private lensScale = 1;
  private samples = 4;
  private bloomOn = true;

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
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.quad = new THREE.Mesh(geo, this.compMat);
    this.quad.frustumCulled = false;
    this.fsScene.add(this.quad);

    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 1, 0.45, 1.3);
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
  }

  setQuality(q: QualitySettings): void {
    this.lensScale = q.lensScale;
    this.bloomOn = q.bloom;
    this.bloom.strength = q.bloomStrength;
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

    this.quad.material = this.compMat;
    this.compMat.uniforms.tScene!.value = this.sceneRT.texture;
    this.compMat.uniforms.uLensOn!.value = lensOn ? 1 : 0;
    r.setRenderTarget(this.compRT);
    r.render(this.fsScene, this.fsCamera);

    if (this.bloomOn) this.bloom.render(r, this.compRT, this.compRT, dt, false);
    this.output.render(r, this.compRT, this.compRT, dt, false);
  }

  dispose(): void {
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
