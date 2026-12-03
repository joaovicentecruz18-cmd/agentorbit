// Poeira em anéis finos (plano y = 0). Trecho compartilhado: o shader da lente (9..14, curvado pela
// lente) e o mesh rasterizado (a partir de 14) usam a MESMA função, então não há costura em r = 14.
// Anéis em escala logarítmica (centenas), brilho por hash, bandas e falhas por ruído de baixa
// frequência, granulado alongado no sentido da órbita e rotação kepleriana diferencial.
// Filtro pela largura do pixel (fw = tamanho radial do pixel em unidades do mundo): anéis
// menores que o pixel viram a média, sem cintilar nem moiré.
uniform float uDustT;      // tempo (já escalado por movimento reduzido)
uniform float uDustGain;   // 0.55 + 0.45 × atividade, vezes a qualidade
uniform float uDustOuter;  // limite externo da poeira (0 = sem poeira)
uniform float uDustQ;      // 0 simples (só anéis), 1 média, 2 completa
uniform float uGap[16];    // força da lacuna por slot de órbita (0 = sem planeta)

#define DUST_IN 9.0
#define DUST_K 0.014
#define DUST_FIRST 15.0
#define DUST_GAP 6.5
#define DUST_FADE 14.0

float dHash(float n) { return fract(sin(n * 127.1 + 311.7) * 43758.5453); }
float dHash2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float dNoise1(float x) {
  float i = floor(x);
  float f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(dHash(i), dHash(i + 1.0), f);
}
float dNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(dHash2(i), dHash2(i + vec2(1, 0)), f.x), mix(dHash2(i + vec2(0, 1)), dHash2(i + vec2(1, 1)), f.x), f.y);
}

vec3 dustEmission(float r, float phi, float fw) {
  if (uDustOuter <= 0.0 || r < DUST_IN || r > uDustOuter) return vec3(0.0);

  // bordas: entra suave perto do disco e some antes do limite externo
  float edge = smoothstep(DUST_IN, DUST_IN + 1.8, r) * (1.0 - smoothstep(uDustOuter - DUST_FADE, uDustOuter, r));
  if (edge <= 0.0) return vec3(0.0);

  // lacuna no raio de cada órbita de planeta (indexada pelo slot: custo O(1))
  float gap = 1.0;
  float gk = floor((r - DUST_FIRST) / DUST_GAP + 0.5);
  if (gk >= 0.0 && gk < 16.0) {
    float gd = abs(r - (DUST_FIRST + gk * DUST_GAP)) / 1.5;
    gap = 1.0 - uGap[int(gk)] * (1.0 - smoothstep(0.55, 1.35, gd));
    if (gap <= 0.003) return vec3(0.0);
  }

  float u = log(r / DUST_IN) / DUST_K;
  float i = floor(u);
  float f = fract(u);
  float aa = fw / (r * DUST_K);                  // tamanho do pixel em células de anel
  float avg = smoothstep(0.35, 0.9, aa);         // 0 = anéis nítidos, 1 = só a média

  // brilho por anel (hash) e bandas/falhas agrupadas, como em Saturno
  float ringB = mix(0.2 + 0.8 * pow(dHash(i), 1.6), 0.4, avg);
  float band = smoothstep(0.22, 0.7, dNoise1(i / 8.0 + 3.1));
  float broad = smoothstep(0.14, 0.34, dNoise1(i / 34.0 + 9.7));
  float bandMul = (0.12 + 0.88 * band) * broad;
  bandMul = mix(bandMul, 0.42, smoothstep(0.1, 0.5, aa / 8.0));

  // perfil do anel fino, alargado quando o pixel cresce
  float e = max(0.05, 0.5 * aa);
  float line = 1.0 - smoothstep(0.17 - e * 0.5, 0.17 + e, abs(f - 0.5));
  line = mix(line, 0.34, avg);

  // granulado alongado no sentido da órbita, com rotação diferencial kepleriana
  float rc = DUST_IN * exp((i + 0.5) * DUST_K);
  float grain = 1.0;
  if (uDustQ > 0.5) {
    float om = 0.052 * pow(10.0 / rc, 1.5);
    float arc = (phi - om * uDustT) * rc;
    float fade = 1.0 - smoothstep(0.5, 1.6, fw);
    float g = dNoise2(vec2(arc / 1.6 + dHash(i) * 40.0, i * 0.45));
    grain = mix(1.0, 0.5 + 1.0 * g, fade);
    if (uDustQ > 1.5) {
      float s = dHash2(vec2(floor(arc * 2.5), i));
      grain *= 1.0 + 1.6 * step(0.94, s) * fade;
    }
  }

  // cor: dourado/âmbar por dentro, cinza-azulado por fora
  float t = clamp(log(r / DUST_IN) / log(max(uDustOuter, DUST_IN + 1.0) / DUST_IN), 0.0, 1.0);
  vec3 col = mix(vec3(1.0, 0.72, 0.32), vec3(0.46, 0.56, 0.72), smoothstep(0.18, 1.0, t));
  float fall = 0.34 * pow(DUST_IN / r, 0.7);

  return col * (fall * uDustGain * edge * gap * line * ringB * bandMul * grain);
}
