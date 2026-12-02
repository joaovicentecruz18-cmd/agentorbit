// Superfície procedural por tipo (0 rochoso, 1 gasoso, 2 gelado, 3 vulcânico). Luz vem da origem.
uniform vec3 uC0;
uniform vec3 uC1;
uniform vec3 uC2;
uniform float uKind;
uniform float uSeed;
uniform float uBright;
uniform float uAlpha;
uniform float uError;
uniform float uTime;
uniform float uPulse;
uniform float uOctaves;
uniform vec3 uLightColor;
uniform float uLightIntensity;

varying vec3 vObj;
varying vec3 vNormalW;
varying vec3 vWorldPos;

float hash31(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float vnoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash31(i), hash31(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(hash31(i + vec3(0.0, 1.0, 0.0)), hash31(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(hash31(i + vec3(0.0, 0.0, 1.0)), hash31(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(hash31(i + vec3(0.0, 1.0, 1.0)), hash31(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}

// Oitavas cuja frequência passa de ~1 pixel somem aos poucos (vira a média 0.5): sem aliasing.
float fbm(vec3 p) {
  vec3 d = fwidth(p);
  float fw = max(d.x, max(d.y, d.z));
  float a = 0.5;
  float s = 0.0;
  float freq = 1.0;
  for (int i = 0; i < 6; i++) {
    if (float(i) >= uOctaves) break;
    float w = 1.0 - smoothstep(0.25, 0.6, freq * fw);
    s += a * mix(0.5, vnoise(p), w);
    freq *= 2.03;
    p = p * 2.03 + vec3(11.3, 7.1, 3.7);
    a *= 0.5;
  }
  return s / (1.0 - pow(0.5, uOctaves));
}

void main() {
  vec3 p = normalize(vObj);
  vec3 q = p + vec3(uSeed * 0.137, uSeed * 0.071, uSeed * 0.043);
  vec3 albedo;
  vec3 emit = vec3(0.0);

  if (uKind < 0.5) {
    // rochoso: continentes e crateras
    float n = fbm(q * 2.4);
    float land = smoothstep(0.44, 0.54, n);
    albedo = mix(uC1 * 0.8, uC0, land);
    float d = fbm(q * 9.0 + 3.0);
    albedo = mix(albedo, uC2, smoothstep(0.6, 0.8, d) * land * 0.5);
    float cr = vnoise(q * 14.0);
    albedo *= 1.0 - 0.35 * smoothstep(0.86, 0.95, cr);
  } else if (uKind < 1.5) {
    // gasoso: faixas de latitude com turbulência
    float t = fbm(vec3(q.x * 2.0, q.y * 0.6, q.z * 2.0) * 2.0);
    float b = 0.5 + 0.5 * sin(p.y * 14.0 + t * 5.0 + uSeed);
    float fine = fbm(vec3(q.x * 6.0, q.y * 28.0, q.z * 6.0));
    albedo = mix(uC1, uC0, b);
    albedo = mix(albedo, uC2, smoothstep(0.55, 0.9, fine) * 0.55);
    albedo *= 1.0 - 0.25 * smoothstep(0.7, 1.0, abs(p.y));
  } else if (uKind < 2.5) {
    // gelado: gelo com rachaduras
    vec3 base = mix(uC0, uC1, fbm(q * 3.0));
    float snow = smoothstep(0.5, 0.75, fbm(q * 2.0 + 1.0));
    float n2 = fbm(q * 5.0 + 7.0);
    float e2 = 0.05 + 1.5 * fwidth(n2);
    float ridge = (1.0 - smoothstep(0.0, e2, abs(n2 - 0.5))) * (0.05 / e2 * 0.5 + 0.5);
    albedo = mix(base, uC2, snow * 0.7);
    albedo = mix(albedo, uC1 * 0.55, ridge * 0.7);
  } else {
    // vulcânico: crosta escura com lava emissiva nas rachaduras
    vec3 crust = mix(uC1, uC0, fbm(q * 4.0));
    float n2 = fbm(q * 3.2 + 5.0);
    float e2 = 0.07 + 1.5 * fwidth(n2);
    float crack = 1.0 - smoothstep(0.0, e2, abs(n2 - 0.5));
    float n3 = fbm(q * 8.0 + 2.0);
    float e3 = 0.05 + 1.5 * fwidth(n3);
    // fina e fraca demais para o tamanho na tela: some em vez de piscar
    float k3 = 1.0 - smoothstep(0.1, 0.25, fwidth(n3));
    crack = max(crack, (1.0 - smoothstep(0.0, e3, abs(n3 - 0.5))) * 0.45 * k3);
    crack *= 0.5 + 0.5 * (0.07 / e2);
    albedo = crust;
    emit = uC2 * crack * (0.95 + 0.3 * uPulse * sin(uTime * 1.5 + n2 * 20.0));
  }

  vec3 N = normalize(vNormalW);
  vec3 L = normalize(-vWorldPos);
  float diff = smoothstep(-0.1, 0.45, dot(N, L));
  vec3 light = uLightColor * uLightIntensity * 0.8;
  vec3 col = albedo * (vec3(0.045, 0.05, 0.07) + light * diff) + emit;

  // HDR moderado: compressão suave para não estourar no bloom
  col = col / (1.0 + 0.18 * col) * 1.18;
  col *= uBright;
  col = mix(col, col * vec3(1.0, 0.18, 0.15) + vec3(0.55, 0.03, 0.02), uError);
  gl_FragColor = vec4(col, uAlpha);
}
