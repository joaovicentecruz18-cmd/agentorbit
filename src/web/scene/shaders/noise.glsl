// Ruído compartilhado (planetas, cinturão, luas). Hash sem seno (Dave Hoskins) e ruído de
// gradiente com derivadas analíticas (Inigo Quilez). `fw` = tamanho do pixel no domínio do
// ruído: oitavas mais finas que ~1 pixel somem aos poucos (sem cintilação ao longe).

vec3 hash33(vec3 p3) {
  p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx);
}

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

vec3 grad3(vec3 p) {
  return hash33(p) * 2.0 - 1.0;
}

// Ruído de gradiente: valor (~[-1, 1]) e gradiente analítico (yzw).
vec4 noised(vec3 x) {
  vec3 i = floor(x);
  vec3 w = fract(x);
  vec3 u = w * w * w * (w * (w * 6.0 - 15.0) + 10.0);
  vec3 du = 30.0 * w * w * (w * (w - 2.0) + 1.0);
  vec3 ga = grad3(i);
  vec3 gb = grad3(i + vec3(1.0, 0.0, 0.0));
  vec3 gc = grad3(i + vec3(0.0, 1.0, 0.0));
  vec3 gd = grad3(i + vec3(1.0, 1.0, 0.0));
  vec3 ge = grad3(i + vec3(0.0, 0.0, 1.0));
  vec3 gf = grad3(i + vec3(1.0, 0.0, 1.0));
  vec3 gg = grad3(i + vec3(0.0, 1.0, 1.0));
  vec3 gh = grad3(i + vec3(1.0, 1.0, 1.0));
  float va = dot(ga, w);
  float vb = dot(gb, w - vec3(1.0, 0.0, 0.0));
  float vc = dot(gc, w - vec3(0.0, 1.0, 0.0));
  float vd = dot(gd, w - vec3(1.0, 1.0, 0.0));
  float ve = dot(ge, w - vec3(0.0, 0.0, 1.0));
  float vf = dot(gf, w - vec3(1.0, 0.0, 1.0));
  float vg = dot(gg, w - vec3(0.0, 1.0, 1.0));
  float vh = dot(gh, w - vec3(1.0, 1.0, 1.0));
  float k0 = va - vb - vc + vd;
  float k1 = va - vc - ve + vg;
  float k2 = va - vb - ve + vf;
  float k3 = -va + vb + vc - vd + ve - vf - vg + vh;
  float v = va + u.x * (vb - va) + u.y * (vc - va) + u.z * (ve - va) + u.x * u.y * k0 + u.y * u.z * k1 + u.z * u.x * k2 + u.x * u.y * u.z * k3;
  vec3 g = ga + u.x * (gb - ga) + u.y * (gc - ga) + u.z * (ge - ga) + u.x * u.y * (ga - gb - gc + gd) + u.y * u.z * (ga - gc - ge + gg) +
    u.z * u.x * (ga - gb - ge + gf) + u.x * u.y * u.z * (-ga + gb + gc - gd + ge - gf - gg + gh) +
    du * (vec3(vb, vc, ve) - va + u.yzx * vec3(k0, k1, k2) + u.zxy * vec3(k2, k0, k1) + u.yzx * u.zxy * k3);
  return vec4(v, g);
}

// Só o valor (mais barato).
float gnoise(vec3 x) {
  vec3 i = floor(x);
  vec3 w = fract(x);
  vec3 u = w * w * w * (w * (w * 6.0 - 15.0) + 10.0);
  float va = dot(grad3(i), w);
  float vb = dot(grad3(i + vec3(1.0, 0.0, 0.0)), w - vec3(1.0, 0.0, 0.0));
  float vc = dot(grad3(i + vec3(0.0, 1.0, 0.0)), w - vec3(0.0, 1.0, 0.0));
  float vd = dot(grad3(i + vec3(1.0, 1.0, 0.0)), w - vec3(1.0, 1.0, 0.0));
  float ve = dot(grad3(i + vec3(0.0, 0.0, 1.0)), w - vec3(0.0, 0.0, 1.0));
  float vf = dot(grad3(i + vec3(1.0, 0.0, 1.0)), w - vec3(1.0, 0.0, 1.0));
  float vg = dot(grad3(i + vec3(0.0, 1.0, 1.0)), w - vec3(0.0, 1.0, 1.0));
  float vh = dot(grad3(i + vec3(1.0, 1.0, 1.0)), w - vec3(1.0, 1.0, 1.0));
  return mix(mix(mix(va, vb, u.x), mix(vc, vd, u.x), u.y), mix(mix(ve, vf, u.x), mix(vg, vh, u.x), u.y), u.z);
}

// Rotação entre oitavas (descorrelaciona) e a inversa, para levar as derivadas de volta.
const mat3 NM3 = mat3(0.00, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64);
const mat3 NM3I = mat3(0.00, -0.80, -0.60, 0.80, 0.36, -0.48, 0.60, -0.48, 0.64);
const float LAC = 2.02;

// Peso da oitava pela frequência relativa ao pixel (1 = nítida, 0 = menor que o pixel).
float octaveWeight(float f, float fw) {
  return 1.0 - smoothstep(0.3, 0.65, f * fw);
}

float fbm(vec3 x, int oct, float fw) {
  float a = 0.0;
  float b = 0.5;
  float f = 1.0;
  for (int i = 0; i < 8; i++) {
    if (i >= oct) break;
    float w = octaveWeight(f, fw);
    if (w <= 0.0) break;
    a += b * w * gnoise(x);
    b *= 0.5;
    f *= LAC;
    x = LAC * (NM3 * x);
  }
  return a;
}

// fbm com gradiente (yzw) em relação a x.
vec4 fbmd(vec3 x, int oct, float fw) {
  float a = 0.0;
  float b = 0.5;
  float f = 1.0;
  vec3 d = vec3(0.0);
  mat3 m = mat3(1.0);
  for (int i = 0; i < 8; i++) {
    if (i >= oct) break;
    float w = octaveWeight(f, fw);
    if (w <= 0.0) break;
    vec4 n = noised(x);
    a += b * w * n.x;
    d += b * w * (m * n.yzw);
    b *= 0.5;
    f *= LAC;
    x = LAC * (NM3 * x);
    m = LAC * (NM3I * m);
  }
  return vec4(a, d);
}

// Cristas (montanhas): (1 - |n|)^2 somado, com gradiente. Valor ~[0, 0.9].
vec4 ridged(vec3 x, int oct, float fw) {
  float a = 0.0;
  float b = 0.5;
  float f = 1.0;
  vec3 d = vec3(0.0);
  mat3 m = mat3(1.0);
  for (int i = 0; i < 6; i++) {
    if (i >= oct) break;
    float w = octaveWeight(f, fw);
    if (w <= 0.0) break;
    vec4 n = noised(x);
    float r = 1.0 - abs(n.x);
    a += b * w * r * r;
    d += b * w * 2.0 * r * (-sign(n.x)) * (m * n.yzw);
    b *= 0.5;
    f *= LAC;
    x = LAC * (NM3 * x);
    m = LAC * (NM3I * m);
  }
  return vec4(a, d);
}

// Linha fina onde o ruído cruza zero (fraturas, fendas, rios de lava). `w` = meia-largura no valor
// do ruído; `pf` = pixel no domínio do ruído. Linha mais fina que o pixel fica fraca em vez de piscar.
float noiseLine(vec4 n, float w, float pf) {
  float px = max(length(n.yzw) * pf, 1e-5);
  float ww = max(w, px);
  return (w / ww) * (1.0 - smoothstep(ww * 0.5, ww, abs(n.x)));
}

// Uma camada de crateras (células 3D; procura só as 8 células mais próximas, o que basta porque
// cada cratera, com a borda, alcança menos de 0.75 célula). Soma altura e gradiente (em relação a
// p, posição na esfera unitária); `ej` recebe o brilho das crateras novas (material ejetado).
float craterLayer(vec3 p, float freq, float density, float fw, vec3 so, inout vec3 g, inout float ej) {
  vec3 x = p * freq + so;
  vec3 i = floor(x);
  vec3 f = fract(x);
  vec3 s = step(0.5, f) - 1.0;
  float pf = max(fw * freq, 1e-5);
  float h = 0.0;
  for (int k = 0; k < 8; k++) {
    vec3 o = s + vec3(float(k & 1), float((k >> 1) & 1), float((k >> 2) & 1));
    vec3 cell = i + o;
    vec3 r = hash33(cell + 0.37);
    if (r.x > density) continue;
    vec3 c = o + 0.25 + 0.5 * hash33(cell + 11.3);
    float rad = 0.16 + 0.24 * r.y * r.y;
    vec3 d = f - c;
    float dl = length(d);
    float dist = dl / rad;
    if (dist > 1.7) continue;
    // cratera menor que ~1 pixel some (vira a média)
    float aa = smoothstep(0.5, 1.6, rad / pf);
    if (aa <= 0.0) continue;
    float inside = 1.0 - dist * dist;
    float bowl = dist < 1.0 ? max(-inside, -0.7) : 0.0;
    float dbowl = (dist < 1.0 && inside < 0.7) ? 2.0 * dist : 0.0;
    float e = (dist - 1.0) * 4.0;
    float rimE = exp(-e * e);
    float hp = bowl + 0.3 * rimE;
    float dhp = dbowl + 0.3 * rimE * (-8.0 * e);
    float amp = 0.32 * rad / freq * aa;
    h += amp * hp;
    g += amp * dhp * (d / max(dl, 1e-5)) / rad * freq;
    // ~1 em 5 é "nova": material claro em volta
    float fresh = step(0.8, r.z) * aa;
    ej = max(ej, fresh * (1.0 - smoothstep(0.6, 1.7, dist)) * (0.6 + 0.4 * smoothstep(1.0, 0.9, dist)));
  }
  return h;
}

vec3 rotY(vec3 p, float a) {
  float c = cos(a);
  float s = sin(a);
  return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
}

// Gira p em torno do eixo unitário c por um ângulo que cai com a distância (ciclones, tempestades).
vec3 swirl(vec3 p, vec3 c, float radius, float strength) {
  float d = length(p - c);
  float ang = strength * exp(-d * d / (radius * radius));
  float cs = cos(ang);
  float sn = sin(ang);
  return p * cs + cross(c, p) * sn + c * dot(c, p) * (1.0 - cs);
}
