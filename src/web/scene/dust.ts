// Poeira em anéis finos: uniforms compartilhados entre a lente (9..14) e o mesh rasterizado (>= 14),
// e o mesh em si. A função GLSL é a mesma (shaders/dust.glsl), então não há costura em r = 14.
import * as THREE from 'three';
import { DUST_GAP_SLOTS, DUST_LENS_OUTER } from './layout.ts';
import dustChunk from './shaders/dust.glsl?raw';
import dustFrag from './shaders/dust.frag.glsl?raw';
import dustVert from './shaders/dust.vert.glsl?raw';

/** Uniforms únicos (um World por página): a lente e o mesh apontam para os mesmos objetos. */
export const dustUniforms = {
  uDustT: { value: 0 },
  uDustGain: { value: 0.55 },
  uDustOuter: { value: 0 },
  uDustQ: { value: 2 },
  uGap: { value: new Float32Array(DUST_GAP_SLOTS) },
};

/** Cena própria da poeira: desenhada depois da lente (e do compositor), com teste de profundidade manual. */
export const dustScene = new THREE.Scene();
/** Uniforms do passe da poeira (a PostPipeline preenche a cada quadro). */
export const dustPassUniforms = { tDepth: { value: null as THREE.Texture | null }, uRes: { value: new THREE.Vector2(1, 1) } };

/** Código GLSL da função de poeira, para concatenar antes do shader que a usa. */
export const DUST_GLSL = dustChunk;

const OUTER_SMOOTH_S = 1.2;

export class DustView {
  readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly geometry: THREE.PlaneGeometry;
  private targetOuter = 0;

  constructor() {
    this.geometry = new THREE.PlaneGeometry(2, 2);
    this.geometry.rotateX(-Math.PI / 2);
    this.material = new THREE.ShaderMaterial({
      uniforms: { ...dustUniforms, ...dustPassUniforms },
      vertexShader: dustVert,
      fragmentShader: dustChunk + dustFrag,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 0;
    this.mesh.visible = false;
    dustScene.add(this.mesh);
  }

  /** Limite externo desejado (raio do cinturão ou última órbita + folga). */
  setOuter(r: number): void {
    this.targetOuter = Math.max(0, r);
  }

  /** `instant`: sem transição (primeira configuração). */
  update(dt: number, instant: boolean): void {
    const u = dustUniforms.uDustOuter;
    u.value = instant || dt <= 0 ? this.targetOuter : u.value + (this.targetOuter - u.value) * (1 - Math.exp(-dt / OUTER_SMOOTH_S));
    if (Math.abs(u.value - this.targetOuter) < 0.01) u.value = this.targetOuter;
    // quad quadrado com folga; o fragment descarta o que está fora do anel
    this.mesh.scale.setScalar(Math.max(DUST_LENS_OUTER, u.value) + 1);
    this.mesh.visible = u.value > DUST_LENS_OUTER;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.material.dispose();
    this.geometry.dispose();
    dustUniforms.uDustOuter.value = 0;
    dustUniforms.uGap.value.fill(0);
  }
}
