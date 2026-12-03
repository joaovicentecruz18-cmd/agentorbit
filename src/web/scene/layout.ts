// Layout determinístico do sistema: parâmetros do planeta a partir da seed do
// agente e órbitas que nunca colidem nem mudam quando outro planeta aparece.
// Puro (sem three.js, sem DOM): testado em tests/layout.test.ts.
import { fnv1a32, mulberry32 } from '../../core/seed.ts';
import type { AgentView, TaskView } from '../../shared/protocol.ts';

/** Unidades da cena: raio de Schwarzschild = 1. Buraco negro na origem, disco no plano XZ. */
export const BLACK_HOLE = { rs: 1, photonSphere: 1.5, diskInner: 3, diskOuter: 9 } as const;

export const FIRST_ORBIT = 15;
/** Maior que 2 × planetExtent(MAX_PLANET_RADIUS) ≈ 5.62: sistemas vizinhos nunca se tocam. */
export const ORBIT_GAP = 6.5;
/** Período orbital (s) da primeira órbita; as outras seguem Kepler (T ∝ r^1.5). */
export const BASE_PERIOD = 90;
export const MAX_MOONS = 8;
export const MOON_SIZE = 0.12;
export const RING_OUTER_FACTOR = 2.2;
/** Inclinação máxima das órbitas (rad). */
export const MAX_INCLINATION = (10 * Math.PI) / 180;

export type PlanetKind = 'rochoso' | 'gasoso' | 'gelado' | 'vulcanico';
export const PLANET_KINDS: readonly PlanetKind[] = ['rochoso', 'gasoso', 'gelado', 'vulcanico'];

/** Tamanho pelo modelo: Haiku pequeno, Sonnet médio, Opus grande; desconhecido = médio. */
export const PLANET_SIZE = { haiku: 0.5, sonnet: 0.75, opus: 1.0, desconhecido: 0.75 } as const;
export const MAX_PLANET_RADIUS = PLANET_SIZE.opus;

export function planetRadius(model: AgentView['model']): number {
  return model === 'haiku' || model === 'sonnet' || model === 'opus' ? PLANET_SIZE[model] : PLANET_SIZE.desconhecido;
}

/** Paletas por tipo: [base, secundária, destaque] em hex. */
const PALETTES: Record<PlanetKind, ReadonlyArray<readonly [number, number, number]>> = {
  rochoso: [
    [0x8a6f5a, 0x5b4636, 0xc9a27e],
    [0x7d7f86, 0x4b4d55, 0xb7a58c],
    [0x9c5b3c, 0x5e2f1d, 0xd8946a],
  ],
  gasoso: [
    [0xd9b38c, 0xa8744f, 0xf2dfc2],
    [0x8fa7c9, 0x4f6a96, 0xd6e2f2],
    [0xc9a46a, 0x8c5f32, 0xeedcb0],
  ],
  gelado: [
    [0xbfe3f0, 0x7fb0c9, 0xf4fbff],
    [0xa9c8e8, 0x5d7fb0, 0xe6f0fb],
    [0xcfe8e0, 0x86b7a8, 0xf6fffb],
  ],
  vulcanico: [
    [0x3a2a26, 0x1c1311, 0xff6a1f],
    [0x2f2b2e, 0x151214, 0xff9a2e],
    [0x40261c, 0x1f120d, 0xff4d1a],
  ],
};

const ATMOSPHERE: Record<PlanetKind, number> = {
  rochoso: 0xd9b48f,
  gasoso: 0xf1d7b0,
  gelado: 0x9fd8ff,
  vulcanico: 0xff7a3a,
};

export type PlanetParams = {
  kind: PlanetKind;
  palette: readonly [number, number, number];
  atmosphere: number;
  /** 0..1 */
  atmosphereStrength: number;
  hasRings: boolean;
  ringInner: number;
  ringOuter: number;
  /** Inclinação dos anéis em relação ao equador (rad). */
  ringTilt: number;
  ringColor: number;
  radius: number;
  orbitRadius: number;
  /** Inclinação da órbita (rad), |i| ≤ MAX_INCLINATION. */
  inclination: number;
  /** Longitude do nó ascendente (rad). */
  node: number;
  /** Ângulo inicial na órbita (rad). */
  phase: number;
  /** Período orbital em repouso (s). */
  orbitalPeriod: number;
  /** Período de rotação (s); negativo = retrógrado. */
  rotationPeriod: number;
  axialTilt: number;
  /** Semente para o ruído do shader (0..1000). */
  noiseSeed: number;
};

/** Raio da órbita pelo slot (ordem de chegada). Nunca depende de outros planetas. */
export function orbitRadius(slot: number): number {
  return FIRST_ORBIT + Math.max(0, slot) * ORBIT_GAP;
}

export function orbitalPeriod(radius: number): number {
  return BASE_PERIOD * (radius / FIRST_ORBIT) ** 1.5;
}

/** Raio da órbita da lua de índice i (0..7) em torno de um planeta de raio R. */
export function moonOrbitRadius(index: number, planetR: number): number {
  return planetR * (1.5 + 0.12 * index) + 0.35;
}

/** Até onde o "sistema" de um planeta (anéis + luas) se estende a partir do centro dele. */
export function planetExtent(planetR: number): number {
  return Math.max(planetR * RING_OUTER_FACTOR, moonOrbitRadius(MAX_MOONS - 1, planetR) + MOON_SIZE);
}

export function planetParams(agent: Pick<AgentView, 'seed' | 'orbitSlot' | 'model'>): PlanetParams {
  const rng = mulberry32(agent.seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rng() * list.length) % list.length] as T;
  const kind = pick(PLANET_KINDS);
  const palette = pick(PALETTES[kind]);
  const radius = planetRadius(agent.model);
  const ringChance = kind === 'gasoso' ? 0.6 : kind === 'gelado' ? 0.35 : 0.15;
  const hasRings = rng() < ringChance;
  const r = orbitRadius(agent.orbitSlot);
  return {
    kind,
    palette,
    atmosphere: ATMOSPHERE[kind],
    atmosphereStrength: kind === 'gasoso' ? 0.9 : kind === 'rochoso' ? 0.45 : 0.65,
    hasRings,
    ringInner: radius * 1.35,
    ringOuter: radius * (1.8 + rng() * (RING_OUTER_FACTOR - 1.8)),
    ringTilt: (rng() - 0.5) * 0.5,
    ringColor: palette[2],
    radius,
    orbitRadius: r,
    inclination: (rng() * 2 - 1) * MAX_INCLINATION,
    node: rng() * Math.PI * 2,
    phase: rng() * Math.PI * 2,
    orbitalPeriod: orbitalPeriod(r),
    rotationPeriod: (12 + rng() * 30) * (rng() < 0.15 ? -1 : 1),
    axialTilt: (rng() - 0.5) * 0.9,
    noiseSeed: Math.floor(rng() * 1000),
  };
}

export type MoonOrbit = {
  radius: number;
  /** rad; luas em planos diferentes para não se sobreporem visualmente. */
  inclination: number;
  node: number;
  phase: number;
  period: number;
};

/** Órbita da lua: índice define o raio (fixo enquanto a lua existir); seed da tarefa define o resto. */
export function moonOrbit(index: number, planetR: number, taskSeed: number): MoonOrbit {
  const rng = mulberry32(taskSeed);
  return {
    radius: moonOrbitRadius(index, planetR),
    inclination: (rng() * 2 - 1) * 0.6,
    node: rng() * Math.PI * 2,
    phase: rng() * Math.PI * 2,
    period: 6 + index * 0.8 + rng() * 2,
  };
}

/**
 * Luas visíveis de um planeta: as 8 tarefas em execução mais antigas (estáveis:
 * uma lua visível não some porque outra começou). O resto vira "+N".
 */
export function visibleMoons(running: readonly TaskView[]): { visible: TaskView[]; overflow: number } {
  const sorted = [...running].sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));
  return { visible: sorted.slice(0, MAX_MOONS), overflow: Math.max(0, sorted.length - MAX_MOONS) };
}

/** Posição na órbita inclinada (centro na origem) para o ângulo θ. */
export function orbitPosition(radius: number, inclination: number, node: number, theta: number): [number, number, number] {
  // órbita no plano XZ, inclinada em torno do eixo do nó
  const x0 = Math.cos(theta) * radius;
  const z0 = Math.sin(theta) * radius;
  const y1 = -z0 * Math.sin(inclination);
  const z1 = z0 * Math.cos(inclination);
  const cn = Math.cos(node);
  const sn = Math.sin(node);
  return [x0 * cn - z1 * sn, y1, x0 * sn + z1 * cn];
}

// ---------------------------------------------------------------- cinturão externo
// Agentes instalados que nunca rodaram: corpos pequenos e apagados numa faixa fora da última
// órbita. O cinturão inteiro gira rígido e devagar; cada corpo tem lugar fixo pelo beltSlot.

/** Período de rotação do cinturão (s). */
export const BELT_PERIOD = 600;
/** Meia-largura radial da faixa e folga até a borda da última órbita. */
export const BELT_HALF_WIDTH = 5;
export const BELT_MARGIN = 3;
/** Desvio radial máximo vindo da seed (o resto da largura vem do beltSlot). */
const BELT_JITTER = 0.5;
/** Amplitude vertical máxima (unidades). */
export const BELT_HEIGHT = 1.2;
export const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/** Passo irracional do deslocamento radial por slot (constante de Padovan: 1/ρ). */
const RADIAL_STEP = 0.7548776662466927;

/** Tamanho pelo modelo, bem menor que os planetas (haiku 0.5 / sonnet 0.75 / opus 1.0). */
export const BELT_BODY_SIZE = { haiku: 0.28, sonnet: 0.36, opus: 0.45, desconhecido: 0.36 } as const;

export function beltBodyRadius(model: AgentView['model']): number {
  return model === 'haiku' || model === 'sonnet' || model === 'opus' ? BELT_BODY_SIZE[model] : BELT_BODY_SIZE.desconhecido;
}

/**
 * Raio central da faixa: depois da última órbita ocupada (maior orbitSlot; null = nenhum planeta,
 * como se a órbita anterior à primeira estivesse ocupada), com folga para o maior sistema de planeta.
 */
export function beltRadius(maxOrbitSlot: number | null): number {
  const last = maxOrbitSlot === null || maxOrbitSlot < 0 ? FIRST_ORBIT - ORBIT_GAP : orbitRadius(maxOrbitSlot);
  return last + planetExtent(MAX_PLANET_RADIUS) + BELT_MARGIN + BELT_HALF_WIDTH;
}

export type BeltBody = {
  /** Ângulo no plano XZ (rad), sem a rotação do cinturão. */
  angle: number;
  /** Deslocamento radial em relação ao raio central da faixa. */
  radial: number;
  height: number;
  radius: number;
};

const frac = (x: number): number => x - Math.floor(x);

/** Lugar do corpo no cinturão: só depende do beltSlot, da seed e do modelo (nunca dos outros corpos). */
export function beltBody(entry: { beltSlot: number; seed: number; model: AgentView['model'] }): BeltBody {
  const rng = mulberry32(entry.seed);
  const slot = Math.max(0, entry.beltSlot);
  const spread = BELT_HALF_WIDTH - BELT_JITTER;
  return {
    angle: (slot * GOLDEN_ANGLE) % (Math.PI * 2),
    radial: (frac(slot * RADIAL_STEP) * 2 - 1) * spread + (rng() * 2 - 1) * BELT_JITTER,
    height: (rng() * 2 - 1) * BELT_HEIGHT,
    radius: beltBodyRadius(entry.model),
  };
}

/** Posição (sem rotação do cinturão) para o raio central `beltR`. */
export function beltPosition(body: BeltBody, beltR: number): [number, number, number] {
  const r = beltR + body.radial;
  return [Math.cos(body.angle) * r, body.height, Math.sin(body.angle) * r];
}

/** Ângulo de rotação rígida do cinturão no tempo de animação `t` (s). */
export function beltRotation(t: number): number {
  return (t * Math.PI * 2) / BELT_PERIOD;
}

// ---------------------------------------------------------------- disco de poeira
// Plano y = 0, de DUST_INNER (a lente calcula de 9 a 14) até perto do cinturão. Cada planeta
// abre uma lacuna no raio da própria órbita; o shader indexa as lacunas pelo slot.

export const DUST_INNER = 9;
/** Até onde a lente calcula a poeira; daí em diante é o mesh rasterizado (continuidade sem costura). */
export const DUST_LENS_OUTER = 14;
/** Número de slots de órbita com lacuna (o shader tem um vetor desse tamanho). */
export const DUST_GAP_SLOTS = 16;
/** Meia-largura da lacuna (unidades; gaussiana). */
export const DUST_GAP_HALF_WIDTH = 1.5;
/** Faixa em que a poeira some antes do limite externo. */
export const DUST_OUTER_FADE = 14;

/** Slot de órbita mais próximo do raio r (pode cair fora de 0..DUST_GAP_SLOTS-1). */
export function gapSlotOf(r: number): number {
  return Math.round((r - FIRST_ORBIT) / ORBIT_GAP);
}

/** Raios (centro) das lacunas de poeira para os slots ocupados, na ordem dos slots. */
export function dustGapRadii(slots: readonly number[]): number[] {
  return [...new Set(slots.filter((s) => Number.isInteger(s) && s >= 0 && s < DUST_GAP_SLOTS))].sort((a, b) => a - b).map(orbitRadius);
}

/** Força (0..1) da lacuna por slot: o maior `appear` dos planetas no slot; slots livres = 0. */
export function dustGapStrengths(planets: ReadonlyArray<{ orbitRadius: number; appear: number }>, out: Float32Array = new Float32Array(DUST_GAP_SLOTS)): Float32Array {
  out.fill(0);
  for (const p of planets) {
    const k = gapSlotOf(p.orbitRadius);
    if (k < 0 || k >= DUST_GAP_SLOTS) continue;
    out[k] = Math.max(out[k] as number, Math.min(1, Math.max(0, p.appear)));
  }
  return out;
}

/** Limite externo da poeira: o raio central do cinturão (se houver) ou a última órbita + folga. */
export function dustOuterRadius(maxOrbitSlot: number | null, beltR: number | null): number {
  if (beltR !== null) return beltR;
  return (maxOrbitSlot === null || maxOrbitSlot < 0 ? FIRST_ORBIT : orbitRadius(maxOrbitSlot)) + ORBIT_GAP * 1.5;
}

// ---------------------------------------------------------------- cometas (sessões abertas)

export const COMET_MAX_INCLINATION = (7 * Math.PI) / 180;
/** Arco da cauda (rad): ~70°. */
export const COMET_TAIL_ARC = (70 * Math.PI) / 180;
/** Folga entre a borda do sistema (cinturão incluído) e a órbita mais interna de cometa. */
export const COMET_MARGIN = 14;
export const COMET_SPREAD = 30;
/** Velocidade angular (rad/s) do cometa de sessão ativa e de sessão ociosa. */
export const COMET_SPEED_ACTIVE = 0.05;
export const COMET_SPEED_IDLE = 0.012;

export type CometOrbit = {
  radius: number;
  inclination: number;
  node: number;
  /** Ângulo inicial (rad). */
  phase: number;
  /** +1 ou -1 */
  direction: 1 | -1;
};

/** Órbita circular do cometa, determinística pelo id da sessão (fnv1a32) e pela borda do sistema. */
export function cometOrbit(sessionId: string, systemOuter: number): CometOrbit {
  const rng = mulberry32(fnv1a32(sessionId));
  return {
    radius: systemOuter + COMET_MARGIN + rng() * COMET_SPREAD,
    inclination: (rng() * 2 - 1) * COMET_MAX_INCLINATION,
    node: rng() * Math.PI * 2,
    phase: rng() * Math.PI * 2,
    direction: rng() < 0.5 ? -1 : 1,
  };
}
