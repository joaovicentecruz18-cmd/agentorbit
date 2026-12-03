// Contratos entre os módulos da cena. main.ts liga World (céu + buraco negro +
// pós-processamento) ao OrbitSystem (planetas + luas + câmera).
import type * as THREE from 'three';
import type { QualityMode, QualitySettings } from './quality.ts';

/** Informações de um quadro. Com a animação pausada, dt = 0 e t não avança. */
export type FrameInfo = {
  /** Segundos desde o quadro anterior (limitado a 0.1). */
  dt: number;
  /** Tempo de animação acumulado (s); para quando pausado. */
  t: number;
  /** performance.now() do quadro (ms). */
  now: number;
  /** prefers-reduced-motion: sem pulsos fortes, sem tremor, movimentos lentos. */
  reducedMotion: boolean;
};

/** Parte da cena atualizada a cada quadro pelo World. */
export interface SceneModule {
  update(frame: FrameInfo): void;
  setQuality(q: QualitySettings): void;
  dispose(): void;
}

/** Controle do buraco negro (agente principal). */
export interface BlackHoleControl {
  /** Eventos/min suavizados → brilho e turbulência do disco. Em repouso (≈0): respiração lenta, brasa. */
  setActivity(eventsPerMin: number): void;
  /** Pulso de luz: 1 = início de sessão, ~0.4 = início de tarefa. */
  pulse(strength: number): void;
  /** Lua caiu no disco: clarão no ângulo (rad, no plano XZ, atan2(z, x)). */
  impact(angle: number, color?: THREE.ColorRepresentation): void;
}

export type FpsStats = {
  /** FPS médio do último segundo. */
  current: number;
  /** FPS do 1% de quadros mais lentos (últimos ~5 s). */
  p1Low: number;
};

export interface WorldApi {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly canvas: HTMLCanvasElement;
  readonly blackHole: BlackHoleControl;
  /** Luz que sai do disco (centro na origem). Planetas usam cor/intensidade no shader. */
  readonly diskLight: { readonly color: THREE.Color; intensity: number };
  /** Registra um módulo: update a cada quadro, setQuality quando a qualidade muda. */
  add(module: SceneModule): void;
  /** Chamado depois de cada render (labels CSS2D, acks de latência). */
  onAfterRender(cb: (frame: FrameInfo) => void): void;
  /** Pausa a animação (tecla espaço). O render continua para a câmera responder. */
  setPaused(paused: boolean): void;
  readonly paused: boolean;
  setQualityMode(mode: QualityMode): void;
  readonly qualityMode: QualityMode;
  readonly quality: QualitySettings;
  readonly fps: FpsStats;
  readonly reducedMotion: boolean;
  start(): void;
  dispose(): void;
}

export type HoverTarget =
  | { kind: 'planet'; agent: string }
  /** Agente instalado que nunca rodou (corpo do cinturão externo). */
  | { kind: 'belt'; agent: string }
  | { kind: 'moon'; taskId: string }
  /** Sessão aberta do Claude Code (cometa no anel externo). */
  | { kind: 'session'; sessionId: string }
  /** Skill (nó do arco de skills). */
  | { kind: 'skill'; name: string }
  | { kind: 'blackhole' };
