// Perfil de densidade dos anéis (0..1), usado pelo anel e pela sombra do anel no planeta.
// x: 0 (borda interna) .. 1 (externa); seed 0..100; style 0 = largo com divisões, 1 = anéis
// estreitos; fw = largura do pixel em x (as faixas mais finas que o pixel viram a média).

float ringNoise(float x) {
  float i = floor(x);
  float f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(hash11(i), hash11(i + 1.0), f);
}

float ringDensity(float x, float seed, float style, float fw) {
  float d;
  if (style < 0.5) {
    float g1 = 0.5 + 0.18 * hash11(seed + 1.0);
    float gw = 0.02 + 0.03 * hash11(seed + 2.0);
    float g2 = 0.84 + 0.1 * hash11(seed + 3.0);
    // anel interno tênue → anel denso → divisão → anel externo mais fraco
    d = mix(0.22, 1.0, smoothstep(0.04, 0.3, x));
    d *= mix(1.0, 0.62, smoothstep(g1, g1 + 0.05, x));
    float n = 0.0;
    float a = 0.5;
    float f = 14.0;
    float tot = 0.0;
    for (int i = 0; i < 5; i++) {
      float w = 1.0 - smoothstep(0.25, 0.55, f * fw);
      n += a * mix(0.5, ringNoise(x * f + seed * 3.0 + float(i) * 17.0), w);
      tot += a;
      a *= 0.62;
      f *= 2.4;
    }
    d *= 0.3 + 0.95 * (n / tot);
    d *= smoothstep(gw * 0.5, gw * 0.5 + max(fw, 0.004), abs(x - g1));
    d *= smoothstep(0.003, 0.003 + max(fw, 0.003), abs(x - g2));
  } else {
    d = 0.05 * ringNoise(x * 10.0 + seed);
    for (int i = 0; i < 6; i++) {
      float pos = 0.08 + 0.86 * hash11(seed + float(i) * 3.7);
      float w = 0.006 + 0.016 * hash11(seed + float(i) * 5.3);
      float ww = max(w, fw * 1.5);
      d += (w / ww) * (1.0 - smoothstep(ww * 0.35, ww, abs(x - pos))) * (0.45 + 0.55 * hash11(seed + float(i) * 9.1));
    }
  }
  d *= smoothstep(0.0, 0.02 + fw, x) * (1.0 - smoothstep(0.98 - fw, 1.0, x));
  return clamp(d, 0.0, 1.0);
}
