// Lente gravitacional (Schwarzschild, rs = 1) + disco de acreção por ray marching.
// Saída premultiplicada: rgb = cor já lenteada, a = 1 nos pixels afetados; 0 = passa direto.
// Precisa de dust.glsl e noise.glsl antes (blackhole.ts junta).
uniform sampler2D tDiffuse;
uniform sampler2D tDepth;
uniform samplerCube tSky;
uniform mat4 uProj;
uniform mat4 uInvProj;
uniform mat4 uView;
uniform mat4 uCamWorld;
uniform vec3 uCamPos;
uniform int uSteps;
uniform float uStepScale;
uniform int uOctaves;
uniform float uNebula;
uniform float uDiskT;      // tempo do disco (acumulado com a velocidade)
uniform float uIntensity;
uniform float uTempScale;
uniform float uWaveOn;
uniform vec2 uPulse[4];    // x: idade 0..1, y: força
uniform vec2 uImpA[8];     // x: ângulo, y: força
uniform vec3 uImpC[8];
varying vec2 vUv;
uniform float uPhotonRing;  // 0 = sem anel de fótons extra
uniform float uHaze;        // 0 = disco fino, sem o halo de gás acima e abaixo

#define R_INF 14.0
#define DISK_IN 3.0
#define DISK_OUT 9.0
#define PI 3.14159265
#define CYCLE 30.0
#define MAX_STEPS 200
// Teto suave do brilho do disco: acima do joelho comprime (guarda o detalhe e não estoura o bloom).
#define DISK_KNEE 2.0
#define DISK_ROOM 5.0

// Rampa de corpo negro aproximada: x ~ temperatura relativa (1 = borda interna em repouso pleno).
vec3 blackbody(float x) {
  vec3 c = mix(vec3(0.02, 0.0, 0.0), vec3(0.35, 0.04, 0.0), smoothstep(0.0, 0.25, x));
  c = mix(c, vec3(0.9, 0.22, 0.02), smoothstep(0.25, 0.5, x));
  c = mix(c, vec3(1.0, 0.6, 0.2), smoothstep(0.5, 0.8, x));
  c = mix(c, vec3(1.0, 0.88, 0.7), smoothstep(0.8, 1.1, x));
  c = mix(c, vec3(0.75, 0.85, 1.0), smoothstep(1.1, 1.7, x));
  return c;
}

// Textura do gás num referencial que gira junto: ângulo no círculo (sem costura) e raio esticado,
// então o ruído vira filamentos ao longo da órbita; mais um grumo redondo. Média zero.
// fw = tamanho do pixel no plano do disco: oitavas mais finas que o pixel somem (sem cintilar).
float diskTex(float r, float a, float fw, float seed) {
  vec2 cs = vec2(cos(a), sin(a));
  vec3 p = vec3(cs * 1.4, r * 3.2) + seed;
  float fr = 3.2;
  float s = 0.0;
  float amp = 0.55;
  for (int i = 0; i < 6; i++) {
    if (i >= uOctaves) break;
    s += amp * (1.0 - smoothstep(0.25, 0.6, fr * fw)) * gnoise(p);
    p = p * vec3(1.9, 1.9, 2.3) + vec3(2.7, 5.1, 1.9);
    fr *= 2.3;
    amp *= 0.6;
  }
  float clump = gnoise(vec3(cs * r * 0.9, r * 0.9) + seed * 1.7);
  return s + 0.35 * clump;
}

// Três camadas com fase reiniciada (peso sin²) e rotação kepleriana diferencial: o gás enrola sem
// acumular voltas infinitas. A soma é dividida pela raiz da soma dos pesos² (constante = 9/8),
// que preserva o contraste; a média simples lavava o disco.
float turbulence(float r, float phi, float fw) {
  float t = 0.0;
  float om = 1.4 * pow(r, -1.5);
  for (int k = 0; k < 3; k++) {
    float ph = fract(uDiskT / CYCLE + float(k) / 3.0);
    float w = sin(PI * ph);
    w *= w;
    t += w * diskTex(r, phi - om * ph * CYCLE, fw, float(k) * 7.3);
  }
  return t * 0.9428;
}

// Doppler relativístico aproximado + redshift gravitacional num ponto do plano (raio r, posição p).
float dopplerShift(vec3 p, float r, vec3 vel) {
  vec3 tang = vec3(-p.z, 0.0, p.x) / r;
  float beta = sqrt(0.5 / max(r, 1.5));
  float gam = inversesqrt(1.0 - beta * beta);
  float D = 1.0 / (gam * (1.0 - beta * dot(tang, -vel)));
  float g = sqrt(max(1.0 - 1.0 / r, 0.0));
  return clamp(D * g, 0.3, 1.6);
}

vec3 softCap(vec3 c) {
  float m = max(c.r, max(c.g, c.b));
  if (m <= DISK_KNEE) return c;
  float x = m - DISK_KNEE;
  return c * ((DISK_KNEE + x / (1.0 + x / DISK_ROOM)) / m);
}

// Emissão do disco num ponto p (plano y = 0); vel = direção do raio traçado (da câmera para dentro).
vec4 disk(vec3 p, vec3 vel, float fw) {
  float r = length(p.xz);
  float phi = atan(p.z, p.x);
  float edge = smoothstep(DISK_IN, DISK_IN + 0.35, r) * (1.0 - smoothstep(7.0, DISK_OUT, r));
  float dens = smoothstep(-0.26, 0.3, turbulence(r, phi, fw));
  // faixas claras e escuras que dependem só do raio (somem quando ficam menores que o pixel)
  float band = 1.0 + 0.35 * gnoise(vec3(r * 2.6, 3.1, 7.7)) * (1.0 - smoothstep(0.25, 0.6, 2.6 * fw));
  float T = pow(DISK_IN / r, 0.75);
  float f = dopplerShift(p, r, vel);

  // Borda interna: faixa estreita mais quente (branco-dourado) e mais luminosa.
  float hot = exp(-(r - DISK_IN) / 0.45);
  float Teff = T * uTempScale * f * (0.85 + 0.3 * dens) + 0.22 * hot * uTempScale;
  float lum = 1.6 * uIntensity * T * T * f * f * f * (0.12 + 1.35 * dens) * band * (1.0 + 0.9 * hot);

  // Pulsos: brilho global suave + onda que se expande (sem onda em reduced motion).
  float pm = 0.0;
  for (int i = 0; i < 4; i++) {
    float s = uPulse[i].y;
    if (s <= 0.0) continue;
    float age = uPulse[i].x;
    float fade = 1.0 - age;
    pm += s * fade * fade * 0.6;
    if (uWaveOn > 0.5) {
      float d = (r - mix(DISK_IN, 11.0, age)) / 1.1;
      pm += s * fade * 1.5 * exp(-d * d);
    }
  }
  lum *= 1.0 + pm;
  vec3 col = blackbody(Teff + min(pm * 0.12, 0.3)) * lum;
  col = mix(col, vec3(1.0, 0.9, 0.68) * lum, 0.45 * hot * edge);

  // Clarões de impacto de luas.
  vec3 fl = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    float s = uImpA[i].y;
    if (s <= 0.0) continue;
    float da = abs(mod(phi - uImpA[i].x + PI, 2.0 * PI) - PI);
    float rr = r - 5.0;
    fl += uImpC[i] * s * exp(-da * da / 0.12) * exp(-rr * rr / 9.0);
  }
  col += fl * 5.0;

  float alpha = edge * clamp(0.25 + 0.75 * dens, 0.0, 0.95);
  return vec4(softCap(col) * edge, alpha);
}

float erfA(float x) {
  float x2 = x * x;
  float ax2 = 0.147 * x2;
  return sign(x) * sqrt(1.0 - exp(-x2 * (1.2732395 + ax2) / (1.0 + ax2)));
}

// Halo de gás acima e abaixo do disco (espessura cresce com o raio). A gaussiana vertical é
// integrada exatamente no trecho do passo (erf), então não faz faixas com passo grande.
// rgb = luz emitida no trecho; a = profundidade óptica.
vec4 haze(vec3 a, vec3 b, float dt, vec3 vel) {
  vec3 m = 0.5 * (a + b);
  float r = length(m.xz);
  float h = 0.03 + 0.03 * r;
  float y0 = a.y / h;
  float y1 = b.y / h;
  if (y0 * y1 > 0.0 && min(abs(y0), abs(y1)) > 3.5) return vec4(0.0);
  float dy = y1 - y0;
  float I = abs(dy) > 1e-3 ? dt * 0.8862 * (erfA(y1) - erfA(y0)) / dy : dt * exp(-y0 * y0);
  I *= smoothstep(2.4, DISK_IN + 0.3, r) * (1.0 - smoothstep(7.5, 10.5, r));
  if (I <= 0.0) return vec4(0.0);
  float T = pow(DISK_IN / max(r, DISK_IN), 0.75);
  float f = dopplerShift(m, r, vel);
  vec3 c = blackbody(T * uTempScale * f * 0.9) * (0.3 * uIntensity * T * T * f * f * f);
  return vec4(c * I, I);
}

void main() {
  // tamanho angular de um pixel (rad): filtra a poeira ao longe sem derivadas dentro do laço
  float pixAng = fwidth(vUv.y) * 2.0 / uProj[1][1];
  vec2 ndc = vUv * 2.0 - 1.0;
  vec4 vp = uInvProj * vec4(ndc, 1.0, 1.0);
  vec3 vd = vp.xyz / vp.w;
  vec3 dir = normalize(mat3(uCamWorld) * vd);

  // Esfera de influência: fora dela, o pixel passa direto.
  float b = dot(uCamPos, dir);
  float disc = b * b - (dot(uCamPos, uCamPos) - R_INF * R_INF);
  if (disc <= 0.0) { gl_FragColor = vec4(0.0); return; }
  float sq = sqrt(disc);
  if (-b + sq < 0.0) { gl_FragColor = vec4(0.0); return; }
  float t0 = max(-b - sq, 0.0);

  // Oclusão: algo do raster mais perto que a entrada na esfera fica sem lente.
  float d = texture2D(tDepth, vUv).x;
  if (d < 0.99999) {
    float dn = d * 2.0 - 1.0;
    float dist = uProj[3][2] / (dn + uProj[2][2]) * length(vd) / abs(vd.z);
    if (dist < t0) { gl_FragColor = vec4(0.0); return; }
  }

  vec3 pos = uCamPos + dir * t0;
  vec3 vel = dir;

  // Poeira à frente da esfera (reta da câmera até a entrada): o mesh descarta esses pixels.
  vec3 front = vec3(0.0);
  if (abs(dir.y) > 1e-5) {
    float tp = -uCamPos.y / dir.y;
    if (tp > 0.0 && tp < t0) {
      vec3 fp = uCamPos + dir * tp;
      front = dustEmission(length(fp.xz), atan(fp.z, fp.x), tp * pixAng / max(abs(dir.y), 0.2));
    }
  }
  vec3 hv = cross(pos, vel);
  float h2 = dot(hv, hv);
  vec3 acc = front;
  vec3 ringAcc = vec3(0.0);  // luz do anel de fótons: só conta para raios que escapam
  float trans = 1.0;
  bool captured = false;
  bool escaped = false;
  float nc = 0.0;  // cruzamentos com o disco: imagens secundárias são comprimidas pela lente

  for (int i = 0; i < MAX_STEPS; i++) {
    if (i >= uSteps) break;
    float r2 = dot(pos, pos);
    float r = sqrt(r2);
    if (r < 1.0) { captured = true; break; }
    if (i > 0 && r > R_INF && dot(pos, vel) > 0.0) { escaped = true; break; }
    float dt = clamp(0.09 * r - 0.06, 0.03, 1.0) * uStepScale;
    vel += (-1.5 * h2 / (r2 * r2 * r)) * pos * dt;
    vel = normalize(vel);
    vec3 np = pos + vel * dt;
    if (uHaze > 0.5 && abs(pos.y) < 2.0 && r > 2.2 && r < 11.0) {
      vec4 hz = haze(pos, np, dt, vel);
      acc += trans * hz.rgb;
      trans *= exp(-0.3 * hz.a);
    }
    // Anel de fótons: luz que demora perto de r = 1.5 (raios quase críticos) forma um fio nítido.
    if (uPhotonRing > 0.0) {
      float dr = (r - 1.5) / 0.1;
      ringAcc += trans * vec3(1.0, 0.92, 0.74) * (exp(-dr * dr) * dt * 0.9 * uPhotonRing * (0.35 + 0.9 * uIntensity));
    }
    if (pos.y * np.y < 0.0) {
      vec3 cp = mix(pos, np, pos.y / (pos.y - np.y));
      float cr = length(cp.xz);
      if (cr > DISK_IN && cr < DISK_OUT) {
        float fwd = length(cp - uCamPos) * pixAng / max(abs(vel.y), 0.15) * (1.0 + 3.0 * nc);
        nc += 1.0;
        vec4 e = disk(cp, vel, fwd);
        acc += trans * e.rgb;
        trans *= 1.0 - e.a;
      } else if (cr >= DISK_OUT) {
        // poeira entre 9 e 14: calculada aqui para ser curvada pela lente (o mesh começa em 14)
        float fw = length(cp - uCamPos) * pixAng / max(abs(vel.y), 0.2);
        acc += trans * dustEmission(cr, atan(cp.z, cp.x), fw);
      }
    }
    pos = np;
    if (trans < 0.02) break;
  }
  if (!escaped && !captured && dot(pos, pos) < 6.25) captured = true;
  if (!captured) acc += ringAcc;
  // Poeira atrás da esfera: segue em linha reta a partir da saída (direção já curvada pela lente)
  // e soma o cruzamento com y = 0 fora de 14. O mesh da poeira descarta estes pixels.
  if (escaped && abs(vel.y) > 1e-5) {
    float tb = -pos.y / vel.y;
    if (tb > 0.0) {
      vec3 bp = pos + vel * tb;
      float br = length(bp.xz);
      if (br >= R_INF) acc += trans * dustEmission(br, atan(bp.z, bp.x), length(bp - uCamPos) * pixAng / max(abs(vel.y), 0.2));
    }
  }

  vec3 bg = vec3(0.0);
  if (!captured && trans > 0.02) {
    vec3 sky = uNebula > 0.5 ? textureCube(tSky, vel).rgb : vec3(0.0);
    bg = sky;
    vec4 cl = uProj * (uView * vec4(pos + vel * 1500.0, 1.0));
    if (cl.w > 0.0) {
      vec2 uv = cl.xy / cl.w * 0.5 + 0.5;
      vec2 e = min(uv, 1.0 - uv);
      float m = smoothstep(0.0, 0.04, min(e.x, e.y));
      if (m > 0.0) bg = mix(sky, texture2D(tDiffuse, uv).rgb, m);
    }
  }
  vec3 outc = min(acc + trans * bg, vec3(40.0));
  gl_FragColor = vec4(outc, 1.0);
}
