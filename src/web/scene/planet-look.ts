// Aparência procedural do planeta: variante (11 estilos dentro dos 4 tipos da especificação),
// paleta gerada em HSL a partir da seed e parâmetros do shader. Puro (sem three.js, sem DOM):
// testado em tests/planet-look.test.ts. O significado de cada parâmetro está em planet.frag.glsl.
import { mulberry32 } from '../../core/seed.ts';

export type PlanetKind = 'rochoso' | 'gasoso' | 'gelado' | 'vulcanico';
export const PLANET_KINDS: readonly PlanetKind[] = ['rochoso', 'gasoso', 'gelado', 'vulcanico'];

export type PlanetVariant =
  | 'terrestre'
  | 'oceanico'
  | 'arido'
  | 'crateras'
  | 'joviano'
  | 'netuniano'
  | 'nebuloso'
  | 'glacial'
  | 'fraturado'
  | 'sulfuroso'
  | 'magma';

/** Variantes de cada tipo. A ordem importa: o shader recebe VARIANT_ID. */
export const PLANET_VARIANTS: Readonly<Record<PlanetKind, readonly PlanetVariant[]>> = {
  rochoso: ['terrestre', 'oceanico', 'arido', 'crateras'],
  gasoso: ['joviano', 'netuniano', 'nebuloso'],
  gelado: ['glacial', 'fraturado'],
  vulcanico: ['sulfuroso', 'magma'],
};

export const VARIANT_ID: Readonly<Record<PlanetVariant, number>> = {
  terrestre: 0,
  oceanico: 1,
  arido: 2,
  crateras: 3,
  joviano: 4,
  netuniano: 5,
  nebuloso: 6,
  glacial: 7,
  fraturado: 8,
  sulfuroso: 9,
  magma: 10,
};

/** Nome curto para a interface. */
export const VARIANT_LABEL: Readonly<Record<PlanetVariant, string>> = {
  terrestre: 'terrestre',
  oceanico: 'oceânico',
  arido: 'árido',
  crateras: 'sem ar, crateras',
  joviano: 'gigante gasoso',
  netuniano: 'gigante de gelo',
  nebuloso: 'coberto de nuvens',
  glacial: 'glacial',
  fraturado: 'gelo fraturado',
  sulfuroso: 'vulcânico, enxofre',
  magma: 'oceano de magma',
};

/** Chance de anéis por variante (gigantes têm mais). */
export const RING_CHANCE: Readonly<Record<PlanetVariant, number>> = {
  terrestre: 0.08,
  oceanico: 0.1,
  arido: 0.12,
  crateras: 0.1,
  joviano: 0.6,
  netuniano: 0.55,
  nebuloso: 0.25,
  glacial: 0.35,
  fraturado: 0.2,
  sulfuroso: 0.1,
  magma: 0.15,
};

type Vec4 = readonly [number, number, number, number];

export type PlanetLook = {
  variant: PlanetVariant;
  /** Quatro cores sRGB (hex). O papel de cada uma depende da variante (ver planet.frag). */
  palette: readonly [number, number, number, number];
  /** Parâmetros da superfície (uP e uQ no shader). */
  surface: Vec4;
  surface2: Vec4;
  /** Cor da atmosfera (hex), força (0..1) e espessura (fração do raio; 0 = sem atmosfera). */
  atmosphere: number;
  atmosphereStrength: number;
  atmosphereHeight: number;
  /** Cor do pôr do sol na borda dia/noite da atmosfera. */
  sunset: number;
  ringColor: number;
  ringColor2: number;
  /** 0 = anel largo com divisões; 1 = anéis estreitos. */
  ringStyle: 0 | 1;
  /** Semente pequena (0..100) para o perfil do anel. */
  ringSeed: number;
};

/** HSL → hex sRGB. h em graus; s e l em 0..1. */
export function hsl(h: number, s: number, l: number): number {
  const hh = (((h % 360) + 360) % 360) / 360;
  const ss = Math.min(1, Math.max(0, s));
  const ll = Math.min(1, Math.max(0, l));
  const q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss;
  const p = 2 * ll - q;
  const ch = (t: number): number => {
    const x = t - Math.floor(t);
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  const to = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 255);
  return (to(ch(hh + 1 / 3)) << 16) | (to(ch(hh)) << 8) | to(ch(hh - 1 / 3));
}

type Rng = () => number;

function tools(rng: Rng) {
  const R = (a: number, b: number): number => a + rng() * (b - a);
  /** Escolhe pelo peso: [[valor, peso], ...]. */
  const W = <T>(opts: ReadonlyArray<readonly [T, number]>): T => {
    const total = opts.reduce((s, o) => s + o[1], 0);
    let x = rng() * total;
    for (const [v, w] of opts) {
      x -= w;
      if (x < 0) return v;
    }
    return (opts[opts.length - 1] as readonly [T, number])[0];
  };
  return { R, W };
}

/** Variante pelo sorteio `u` (0..1) dentro do tipo. */
export function pickVariant(kind: PlanetKind, u: number): PlanetVariant {
  const list = PLANET_VARIANTS[kind];
  return list[Math.min(list.length - 1, Math.floor(u * list.length))] as PlanetVariant;
}

/** Aparência completa (determinística pela seed de aparência). */
export function planetLook(variant: PlanetVariant, lookSeed: number): PlanetLook {
  const rng = mulberry32(lookSeed);
  const { R, W } = tools(rng);
  const ringSeed = Math.floor(rng() * 1000) / 10;
  // anéis padrão: gelo e poeira clara
  let ringColor = hsl(R(28, 45), R(0.12, 0.3), R(0.7, 0.82));
  let ringColor2 = hsl(R(18, 38), R(0.15, 0.35), R(0.42, 0.56));
  let ringStyle: 0 | 1 = rng() < 0.3 ? 1 : 0;
  const base = { variant, ringSeed };

  switch (variant) {
    case 'terrestre': {
      const vegH = W<number>([[110, 30], [145, 18], [75, 15], [285, 12], [25, 12], [175, 13]]) + R(-12, 12);
      const oceanH = R(195, 228);
      return {
        ...base,
        palette: [
          hsl(vegH, R(0.35, 0.6), R(0.2, 0.32)), // C0 planície (vegetação)
          hsl(R(18, 42), R(0.25, 0.45), R(0.38, 0.52)), // C1 rocha / deserto
          hsl(oceanH - R(15, 30), R(0.45, 0.65), R(0.3, 0.4)), // C2 mar raso
          hsl(oceanH + R(0, 10), R(0.6, 0.8), R(0.06, 0.12)), // C3 mar fundo
        ],
        // nível do mar, cobertura de nuvens, calota polar, umidade
        surface: [R(-0.06, 0.1), R(0.35, 0.62), R(0.12, 0.3), R(-0.25, 0.25)],
        // velocidade das nuvens, montanhas, distorção dos continentes, ciclone
        surface2: [R(0.006, 0.014), R(0.5, 1), R(0.4, 1), 0],
        atmosphere: hsl(oceanH - 5, 0.75, 0.62),
        atmosphereStrength: R(0.8, 1),
        atmosphereHeight: 0.05,
        sunset: hsl(R(15, 28), 1, 0.55),
        ringColor,
        ringColor2,
        ringStyle,
      };
    }
    case 'oceanico': {
      const oceanH = W<number>([[R(200, 235), 60], [R(165, 190), 25], [R(245, 265), 15]]);
      return {
        ...base,
        palette: [
          hsl(R(80, 140), R(0.3, 0.5), R(0.22, 0.32)), // C0 ilhas
          hsl(R(38, 50), R(0.3, 0.5), R(0.6, 0.72)), // C1 areia / recife
          hsl(oceanH - R(20, 40), R(0.55, 0.75), R(0.38, 0.5)), // C2 mar raso (turquesa)
          hsl(oceanH + R(5, 15), R(0.65, 0.85), R(0.05, 0.1)), // C3 mar fundo
        ],
        // nível do mar (alto), nuvens, calota, força do ciclone
        surface: [R(0.13, 0.2), R(0.4, 0.6), R(0.05, 0.2), R(0.6, 1)],
        // velocidade das nuvens, montanhas, distorção, latitude do ciclone
        surface2: [R(0.008, 0.018), R(0.2, 0.5), R(0.6, 1.2), R(0.2, 0.6) * (rng() < 0.5 ? -1 : 1)],
        atmosphere: hsl(oceanH - 10, 0.65, 0.65),
        atmosphereStrength: R(0.9, 1),
        atmosphereHeight: 0.06,
        sunset: hsl(R(12, 25), 1, 0.55),
        ringColor,
        ringColor2,
        ringStyle,
      };
    }
    case 'arido': {
      const h = W<number>([[R(8, 22), 45], [R(25, 45), 35], [R(320, 345), 12], [R(260, 290), 8]]);
      ringColor = hsl(h + 10, R(0.2, 0.35), R(0.55, 0.68));
      ringColor2 = hsl(h, R(0.25, 0.4), R(0.32, 0.42));
      return {
        ...base,
        palette: [
          hsl(h, R(0.4, 0.65), R(0.42, 0.55)), // C0 areia
          hsl(h + R(-5, 10), R(0.15, 0.35), R(0.13, 0.2)), // C1 rocha escura
          hsl(h + R(5, 20), R(0.35, 0.55), R(0.62, 0.72)), // C2 planaltos claros
          hsl(h + 20, R(0.05, 0.15), R(0.86, 0.92)), // C3 geada polar
        ],
        // calota, cânions, crateras, dunas
        surface: [rng() < 0.75 ? R(0.06, 0.22) : 0, R(0.3, 1), R(0.2, 0.6), R(0.2, 0.8)],
        // tempestade de poeira, regiões escuras
        surface2: [R(0, 0.5), R(0.3, 0.7), 0, 0],
        atmosphere: hsl(h + 10, 0.55, 0.7),
        atmosphereStrength: R(0.4, 0.6),
        atmosphereHeight: 0.035,
        // pôr do sol azulado, como em Marte
        sunset: hsl(R(200, 220), 0.7, 0.6),
        ringColor,
        ringColor2,
        ringStyle,
      };
    }
    case 'crateras': {
      const h = rng() < 0.25 ? R(200, 230) : R(20, 50);
      const s = R(0.03, 0.14);
      return {
        ...base,
        palette: [
          hsl(h, s, R(0.45, 0.58)), // C0 terras altas
          hsl(h + R(-10, 10), s * 1.3, R(0.16, 0.26)), // C1 mares de lava antiga
          hsl(h, s * 0.6, R(0.74, 0.84)), // C2 crateras novas (claras)
          hsl(h + R(-20, 20), R(0.15, 0.3), 0.4),
        ],
        // densidade de crateras, mares, raios claros
        surface: [R(0.5, 0.85), R(0.2, 0.7), R(0.4, 1), 0],
        surface2: [0, 0, 0, 0],
        atmosphere: 0x000000,
        atmosphereStrength: 0,
        atmosphereHeight: 0,
        sunset: 0x000000,
        ringColor,
        ringColor2,
        ringStyle,
      };
    }
    case 'joviano': {
      const alien = rng() < 0.4;
      let zoneH: number;
      let palette: PlanetLook['palette'];
      if (alien) {
        zoneH = R(0, 360);
        palette = [
          hsl(zoneH, R(0.3, 0.5), R(0.74, 0.84)), // C0 zonas claras
          hsl(zoneH + R(15, 40) * (rng() < 0.5 ? -1 : 1), R(0.45, 0.65), R(0.3, 0.44)), // C1 faixas escuras
          hsl(zoneH + 180, R(0.15, 0.3), R(0.5, 0.6)), // C2 tom secundário
          hsl(zoneH + R(-30, 30), R(0.65, 0.8), R(0.45, 0.55)), // C3 tempestade
        ];
      } else {
        zoneH = R(30, 48);
        palette = [
          hsl(zoneH, R(0.3, 0.55), R(0.74, 0.84)),
          hsl(R(12, 30), R(0.4, 0.65), R(0.32, 0.44)),
          hsl(R(190, 215), R(0.1, 0.25), R(0.5, 0.62)),
          hsl(R(5, 20), R(0.6, 0.8), R(0.45, 0.55)),
        ];
      }
      return {
        ...base,
        palette,
        // nº de faixas, turbulência, latitude e tamanho da grande tempestade
        surface: [Math.round(R(7, 14)), R(0.4, 1), R(-0.5, 0.5), R(0.12, 0.22)],
        // contraste, ovais brancas, velocidade dos jatos, tem tempestade
        surface2: [R(0.6, 1), R(0.2, 0.8), R(0.004, 0.012), rng() < 0.7 ? 1 : 0],
        atmosphere: hsl(zoneH, 0.4, 0.8),
        atmosphereStrength: 0.6,
        atmosphereHeight: 0.03,
        sunset: hsl(R(15, 30), 0.9, 0.5),
        ringColor,
        ringColor2,
        ringStyle,
      };
    }
    case 'netuniano': {
      const h = W<number>([[R(205, 230), 45], [R(170, 195), 35], [R(250, 275), 20]]);
      ringStyle = rng() < 0.7 ? 1 : 0;
      ringColor = hsl(h, R(0.05, 0.15), R(0.55, 0.7));
      ringColor2 = hsl(h, R(0.05, 0.15), R(0.3, 0.4));
      return {
        ...base,
        palette: [
          hsl(h, R(0.5, 0.75), R(0.42, 0.54)), // C0 equador
          hsl(h + R(5, 15), R(0.55, 0.8), R(0.24, 0.34)), // C1 polos
          hsl(h, 0.25, 0.93), // C2 nuvens altas
          hsl(h + 10, 0.7, 0.16), // C3 mancha escura
        ],
        // faixas tênues, nuvens em listras, latitude e tamanho da mancha
        surface: [R(0.1, 0.4), R(0.3, 0.9), R(-0.5, 0.5), R(0.1, 0.18)],
        // tem mancha, velocidade dos jatos
        surface2: [rng() < 0.6 ? 1 : 0, R(0.006, 0.015), 0, 0],
        atmosphere: hsl(h - 5, 0.65, 0.75),
        atmosphereStrength: 1,
        atmosphereHeight: 0.05,
        sunset: hsl(h - 30, 0.5, 0.75),
        ringColor,
        ringColor2,
        ringStyle,
      };
    }
    case 'nebuloso': {
      const h = W<number>([[R(38, 55), 40], [R(18, 30), 25], [R(70, 100), 20], [R(320, 345), 15]]);
      return {
        ...base,
        palette: [
          hsl(h, R(0.35, 0.55), R(0.62, 0.72)), // C0 base
          hsl(h - R(5, 15), R(0.4, 0.6), R(0.4, 0.5)), // C1 redemoinhos escuros
          hsl(h + 5, R(0.2, 0.35), R(0.82, 0.9)), // C2 topo claro
          hsl(h, 0.3, 0.3),
        ],
        // redemoinho, padrão em V, velocidade
        surface: [R(0.6, 1.2), R(0.5, 2), R(0.01, 0.025), 0],
        surface2: [0, 0, 0, 0],
        atmosphere: hsl(h, 0.5, 0.75),
        atmosphereStrength: 1,
        atmosphereHeight: 0.07,
        sunset: hsl(h - 25, 0.9, 0.5),
        ringColor,
        ringColor2,
        ringStyle,
      };
    }
    case 'glacial': {
      const h = rng() < 0.3 ? R(170, 190) : R(190, 215);
      ringColor = hsl(h, R(0.1, 0.25), R(0.78, 0.88));
      ringColor2 = hsl(h, R(0.15, 0.3), R(0.5, 0.62));
      return {
        ...base,
        palette: [
          hsl(h, R(0.2, 0.4), R(0.84, 0.9)), // C0 neve
          hsl(h + R(-5, 5), R(0.45, 0.65), R(0.52, 0.62)), // C1 gelo azul
          hsl(h + 8, R(0.6, 0.75), R(0.18, 0.26)), // C2 fendas
          hsl(R(20, 40), R(0.1, 0.2), R(0.25, 0.35)), // C3 rocha exposta
        ],
        // fendas, mares congelados, rocha
        surface: [R(0.4, 1), R(0.2, 0.6), R(0.1, 0.4), 0],
        surface2: [0, 0, 0, 0],
        atmosphere: hsl(h, 0.55, 0.8),
        atmosphereStrength: 0.45,
        atmosphereHeight: 0.03,
        sunset: hsl(R(190, 210), 0.6, 0.7),
        ringColor,
        ringColor2,
        ringStyle,
      };
    }
    case 'fraturado': {
      const lineH = W<number>([[R(8, 28), 65], [R(170, 190), 20], [R(35, 45), 15]]);
      return {
        ...base,
        palette: [
          hsl(R(35, 55), R(0.08, 0.22), R(0.78, 0.86)), // C0 gelo
          hsl(lineH, R(0.4, 0.6), R(0.3, 0.42)), // C1 linhas (fraturas)
          hsl(lineH + 10, R(0.2, 0.35), R(0.55, 0.65)), // C2 terreno caótico
          hsl(210, 0.3, 0.6),
        ],
        // densidade das linhas, terreno caótico
        surface: [R(0.5, 1), R(0.2, 0.6), 0, 0],
        surface2: [0, 0, 0, 0],
        atmosphere: 0x000000,
        atmosphereStrength: 0,
        atmosphereHeight: 0,
        sunset: 0x000000,
        ringColor,
        ringColor2,
        ringStyle,
      };
    }
    case 'sulfuroso': {
      const green = rng() < 0.25;
      ringColor = hsl(R(35, 50), R(0.3, 0.45), R(0.6, 0.7));
      ringColor2 = hsl(R(10, 25), R(0.35, 0.5), R(0.35, 0.45));
      return {
        ...base,
        palette: [
          green ? hsl(R(65, 80), R(0.45, 0.6), R(0.52, 0.6)) : hsl(R(48, 58), R(0.6, 0.8), R(0.55, 0.65)), // C0 enxofre
          hsl(R(8, 25), R(0.6, 0.8), R(0.4, 0.5)), // C1 depósitos vermelhos
          hsl(R(15, 30), R(0.25, 0.4), R(0.07, 0.12)), // C2 caldeiras escuras
          hsl(R(45, 60), R(0.1, 0.25), R(0.82, 0.9)), // C3 geada clara
        ],
        // caldeiras, anéis de pluma, brilho da lava
        surface: [R(0.4, 0.8), R(0.3, 0.9), R(0.6, 1.2), 0],
        surface2: [0, 0, 0, 0],
        atmosphere: hsl(45, 0.45, 0.7),
        atmosphereStrength: 0.25,
        atmosphereHeight: 0.025,
        sunset: hsl(20, 0.9, 0.5),
        ringColor,
        ringColor2,
        ringStyle,
      };
    }
    case 'magma': {
      const lava = W<'laranja' | 'rubi' | 'azul'>([['laranja', 70], ['rubi', 18], ['azul', 12]]);
      const hot = lava === 'laranja' ? hsl(R(30, 42), 1, 0.6) : lava === 'rubi' ? hsl(R(350, 360), 1, 0.62) : hsl(R(190, 205), 1, 0.66);
      const coolH = lava === 'laranja' ? R(4, 14) : lava === 'rubi' ? R(330, 342) : R(220, 235);
      ringColor = hsl(R(15, 30), R(0.15, 0.3), R(0.35, 0.45));
      ringColor2 = hsl(R(10, 20), R(0.15, 0.3), R(0.18, 0.25));
      return {
        ...base,
        palette: [
          hsl(R(0, 30), R(0.05, 0.2), R(0.06, 0.1)), // C0 crosta
          hsl(R(10, 30), R(0.1, 0.25), R(0.15, 0.22)), // C1 crosta fria
          hot, // C2 lava quente
          hsl(coolH, 0.95, 0.45), // C3 lava esfriando
        ],
        // lagos de lava, largura das fendas, brilho
        surface: [R(0.3, 0.7), R(0.5, 1), R(0.8, 1.3), 0],
        surface2: [0, 0, 0, 0],
        atmosphere: hsl(coolH, 0.6, 0.45),
        atmosphereStrength: 0.55,
        atmosphereHeight: 0.05,
        sunset: hsl(coolH, 1, 0.45),
        ringColor,
        ringColor2,
        ringStyle,
      };
    }
  }
}
