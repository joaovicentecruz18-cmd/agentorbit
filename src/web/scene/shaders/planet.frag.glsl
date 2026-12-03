// Superfície procedural do planeta. Precisa de noise.glsl e ringprofile.glsl antes (planet.ts junta).
// Variante (uVS.x): 0 terrestre, 1 oceânico, 2 árido, 3 crateras, 4 joviano, 5 netuniano,
// 6 nebuloso, 7 glacial, 8 fraturado, 9 sulfuroso, 10 magma. Cores e parâmetros: planet-look.ts.
// A luz vem do buraco negro (origem). O cinturão reaproveita este shader trocando os uniforms
// "por corpo" (bloco abaixo) por varyings de mesmo nome (belt.ts).
uniform float uTime;
uniform float uPulse;
uniform float uOctaves;
uniform vec3 uLightColor;
uniform float uLightIntensity;
uniform float uBright;
uniform float uAlpha;
uniform float uError;
// sombra do anel no planeta: normal do plano (mundo); x/y = raios interno/externo em raios do
// planeta, z = semente, w = estilo
uniform float uRingOn;
uniform vec3 uRingNormal;
uniform vec4 uRing;
// por corpo
uniform vec3 uC0;
uniform vec3 uC1;
uniform vec3 uC2;
uniform vec3 uC3;
uniform vec2 uVS;
uniform vec4 uP;
uniform vec4 uQ;
uniform vec4 uAtmo;

varying vec3 vWorldPos;
varying vec4 vCR;
varying vec3 vAx;
varying vec3 vAy;
varying vec3 vAz;

// Nuvens dos planetas terrestre e oceânico (pb = ponto na esfera, referencial do planeta).
float cloudLayer(vec3 pb, vec3 off, int oct, float fw, bool oceanWorld) {
  vec3 cpos = rotY(pb, uTime * uQ.x);
  float eye = 1.0;
  if (oceanWorld) {
    float cl = clamp(uQ.w, -0.9, 0.9);
    float ca = sqrt(1.0 - cl * cl);
    vec3 cc = vec3(ca * cos(off.z * 2.0), cl, ca * sin(off.z * 2.0));
    cpos = swirl(cpos, cc, 0.3, -sign(cl) * 7.0 * uP.w);
    eye = smoothstep(0.015, 0.06, length(cpos - cc));
  }
  // esticado na longitude (faixas leste-oeste) e torcido duas vezes: redemoinhos, não bolhas
  vec3 cq = cpos * vec3(2.0, 3.2, 2.0) + off * 1.7;
  cq += 0.9 * vec3(gnoise(cq * 0.7 + 1.7), gnoise(cq * 0.7 + 9.2), gnoise(cq * 0.7 + 4.4));
  cq += 0.25 * vec3(gnoise(cq * 1.9 + 3.3), gnoise(cq * 1.9 + 7.1), gnoise(cq * 1.9 + 5.9));
  float al = abs(pb.y);
  // circulação: faixa equatorial úmida, subtrópicos limpos, frentes nas latitudes médias
  float belt = 0.3 * exp(-pow(al / 0.12, 2.0)) - 0.3 * exp(-pow((al - 0.42) / 0.12, 2.0)) + 0.2 * smoothstep(0.5, 0.75, al);
  float cn = fbm(cq, oct, fw * 3.6) * 4.0 + belt;
  float c0 = (0.5 - uP.y) * 1.3;
  float base = smoothstep(c0 - 0.1, c0 + 0.6, cn);
  // fiapos: ruído fino esticado na longitude come a borda das nuvens
  float wisp = fbm(cq * vec3(5.0, 11.0, 5.0) + 2.3, oct - 1, fw * 40.0) * 4.0;
  return clamp(base * (0.65 + 0.6 * wisp), 0.0, 0.95) * eye;
}

// Referencial local (leste, norte) num ponto da esfera dado pela latitude (seno) e longitude.
void localFrame(float sl, float lon, out vec3 c, out vec3 east, out vec3 north) {
  float ca = sqrt(max(1.0 - sl * sl, 0.0));
  c = vec3(ca * cos(lon), sl, ca * sin(lon));
  east = vec3(-sin(lon), 0.0, cos(lon));
  north = cross(east, c);
}

void main() {
  // esfera exata pela interseção do raio de visão
  vec3 C = vCR.xyz;
  float R = vCR.w;
  vec3 ro = cameraPosition;
  vec3 rd = normalize(vWorldPos - ro);
  vec3 oc = ro - C;
  float bq = dot(oc, rd);
  vec3 qd = oc - bq * rd;
  float t = -bq - sqrt(max(R * R - dot(qd, qd), 0.0));
  vec3 hit = ro + rd * t;
  vec3 Ng = normalize(hit - C);
  vec3 p = vec3(dot(Ng, vAx), dot(Ng, vAy), dot(Ng, vAz));
  vec3 L = normalize(-hit);
  vec3 V = -rd;
  vec3 Lo = vec3(dot(L, vAx), dot(L, vAy), dot(L, vAz));
  float fw = max(length(fwidth(p)), 1e-5);

  float variant = uVS.x;
  vec3 off = fract(uVS.y * vec3(0.1373, 0.0719, 0.0437)) * 9.0 + 1.0;
  int oct = int(uOctaves + 0.5) + 1;
  float lat = p.y;

  vec3 albedo = uC0;
  vec3 grad = vec3(0.0);
  float bump = 0.0;
  float spec = 0.0;
  float shin = 60.0;
  vec3 emit = vec3(0.0);
  float cloud = 0.0;
  vec3 cloudCol = vec3(0.96, 0.97, 1.0);
  float wrap = 0.0;
  float limb = 0.0;

  if (variant < 1.5) {
    // ---- terrestre / oceânico: continentes, montanhas, mares, calotas e nuvens
    bool oceanWorld = variant > 0.5;
    float sea = uP.x;
    vec3 q = p * 1.6 + off;
    q += uQ.z * 0.7 * vec3(gnoise(q * 0.8 + 3.1), gnoise(q * 0.8 + 7.7), gnoise(q * 0.8 + 12.9));
    float fq = fw * 1.6;
    vec4 hd = fbmd(q, oct, fq);
    float hgt = hd.x;
    float e = max(length(hd.yzw) * fq, 0.0015);
    float land = smoothstep(sea - e, sea + e, hgt);
    float above = max(hgt - sea, 0.0);
    vec4 rg = ridged(q * 2.6 + 5.0, oct - 2, fq * 2.6);
    float mmask = smoothstep(0.0, 0.15, above) * uQ.y;
    float elev = above + rg.x * 0.15 * mmask;
    grad = (hd.yzw + rg.yzw * 2.6 * 0.15 * mmask) * 1.6;
    bump = 0.16 * land;
    float alat = abs(lat);
    // umidade: desertos perto de 25° de latitude, litoral mais úmido
    float moist = gnoise(q * 1.3 + 21.0) * 1.5 + (oceanWorld ? 0.3 : uP.w) - 0.35 * exp(-pow((alat - 0.42) / 0.14, 2.0)) + 0.2 * (1.0 - smoothstep(0.0, 0.05, above));
    vec3 landCol = mix(uC1, uC0, smoothstep(-0.2, 0.25, moist));
    landCol = mix(landCol, uC1 * 0.7, smoothstep(0.05, 0.18, elev) * 0.75);
    landCol *= 0.82 + 0.36 * clamp(fbm(q * 5.0 + 9.0, oct - 2, fq * 5.0) * 2.5 + 0.5, 0.0, 1.0);
    float snow = smoothstep(0.22, 0.27, elev + alat * 0.2);
    float ice = smoothstep(1.0 - uP.z - 0.012, 1.0 - uP.z + 0.012, alat + gnoise(q * 2.2 + 40.0) * 0.12);
    float depth = sea - hgt;
    vec3 oceanCol = mix(uC2, uC3, smoothstep(0.0, oceanWorld ? 0.05 : 0.03, depth));
    albedo = mix(oceanCol, landCol, land);
    albedo = mix(albedo, vec3(0.88, 0.91, 0.95), max(snow * land, ice));
    spec = (1.0 - land) * (1.0 - ice) * 0.35;
    shin = 260.0;
    bump *= 1.0 - 0.7 * ice;
    cloud = cloudLayer(p, off, oct, fw, oceanWorld);
    wrap = 0.06;
  } else if (variant < 2.5) {
    // ---- árido: areia, rocha escura, cânions, crateras, dunas, calota e poeira
    vec3 q = p * 1.8 + off;
    float fq = fw * 1.8;
    vec4 hd = fbmd(q, oct, fq);
    float hgt = hd.x;
    grad = hd.yzw * 1.8;
    vec4 cn = noised(q * 1.2 + 13.0);
    float cmask = uP.y * smoothstep(0.0, 0.25, gnoise(q * 0.7 + 3.0));
    float canyon = noiseLine(cn, 0.07, fq * 1.2) * cmask;
    float an = abs(cn.x);
    float tt = clamp((an - 0.035) / 0.035, 0.0, 1.0);
    float cfade = 1.0 - smoothstep(0.02, 0.05, fq * 1.2 * length(cn.yzw));
    grad += 0.04 * cmask * cfade * (6.0 * tt * (1.0 - tt) / 0.035) * sign(cn.x) * cn.yzw * 2.16;
    float ej = 0.0;
    vec3 cg = vec3(0.0);
    hgt += craterLayer(p, 5.0, uP.z * 0.5, fw, off, cg, ej);
    hgt += craterLayer(p, 12.0, uP.z, fw, off * 1.7 + 3.0, cg, ej);
    grad += cg;
    float dark = smoothstep(-0.2, 0.4, fbm(q * 0.8 + 30.0, 4, fq * 0.8) * 3.0 + (uQ.y - 0.5));
    vec3 col = mix(uC0, uC1, dark * 0.7);
    col = mix(col, uC2, smoothstep(0.04, 0.22, hgt) * 0.45);
    col = mix(col, uC1, canyon * 0.55);
    float dn = sin(dot(q, vec3(23.0, 5.0, 17.0)) + 5.0 * gnoise(q * 3.0)) * 0.5 + 0.5;
    col *= 1.0 - 0.14 * dn * uP.w * (1.0 - smoothstep(0.1, 0.4, fq * 30.0));
    col *= 0.84 + 0.32 * clamp(fbm(q * 6.0 + 2.0, oct - 2, fq * 6.0) * 2.5 + 0.5, 0.0, 1.0);
    col = mix(col, uC2, ej * 0.5);
    float ice = 0.0;
    if (uP.x > 0.0) ice = smoothstep(1.0 - uP.x - 0.012, 1.0 - uP.x + 0.012, abs(lat) + 0.08 * gnoise(q * 3.0));
    albedo = mix(col, uC3, ice);
    bump = 0.3 * (1.0 - 0.6 * ice);
    if (uQ.x > 0.02) {
      float dsn = fbm(rotY(p, uTime * 0.012) * 2.0 + off * 1.3, 4, fw * 2.0) * 3.0;
      cloud = uQ.x * smoothstep(0.1, 0.9, dsn);
      cloudCol = mix(uC0, vec3(0.95, 0.9, 0.85), 0.35);
    }
    wrap = 0.04;
  } else if (variant < 3.5) {
    // ---- sem ar: crateras em várias escalas, mares escuros, crateras novas claras
    vec3 q = p * 1.5 + off;
    float mare = smoothstep(0.0, 0.3, fbm(q * 0.7 + 50.0, 4, fw * 1.05) * 3.0 - (0.5 - uP.y) * 1.2);
    vec4 hd = fbmd(q * 2.0, oct, fw * 3.0);
    grad = hd.yzw * 3.0 * 0.12;
    float ej = 0.0;
    vec3 cg = vec3(0.0);
    craterLayer(p, 3.0, uP.x * 0.55, fw, off, cg, ej);
    craterLayer(p, 7.0, uP.x * 0.75, fw, off * 1.3 + 2.0, cg, ej);
    craterLayer(p, 16.0, uP.x, fw, off * 1.7 + 5.0, cg, ej);
    if (oct > 5) craterLayer(p, 36.0, uP.x, fw, off * 2.3 + 9.0, cg, ej);
    grad += cg * (1.0 - 0.5 * mare);
    vec3 col = mix(uC0, uC1, mare);
    col *= 0.84 + 0.32 * clamp(fbm(q * 7.0 + 3.0, oct - 1, fw * 10.5) * 2.5 + 0.5, 0.0, 1.0);
    albedo = mix(col, uC2, ej * uP.z);
    bump = 1.0;
  } else if (variant < 4.5) {
    // ---- gigante gasoso: faixas com jatos, turbulência, ovais e a grande tempestade
    float bands = uP.x;
    float jet = sin(lat * bands * 1.5708);
    vec3 q = rotY(p, uTime * uQ.z * jet);
    float tn = fbm(q * vec3(2.0, 6.0, 2.0) + off, oct - 1, fw * 6.0) * 3.0;
    float fine = fbm(q * vec3(5.0, 18.0, 5.0) + off * 2.0 + 0.35 * tn, oct, fw * 18.0) * 3.0;
    float latW = lat + uP.y * (0.035 * tn + 0.012 * fine);
    float ph = off.x * 3.0;
    float bs = 0.55 * sin(latW * bands * 3.14159 + ph) + 0.3 * sin(latW * bands * 2.13 * 3.14159 + ph * 1.7) + 0.15 * sin(latW * bands * 4.7 * 3.14159 + ph * 2.3);
    float k = mix(0.6, 0.2, uQ.x);
    vec3 col = mix(uC1, uC0, smoothstep(-k, k, bs));
    float sec = smoothstep(0.6, 0.9, sin(latW * bands * 0.71 * 3.14159 + ph * 0.5) * 0.5 + 0.5);
    col = mix(col, uC2, sec * 0.4);
    col *= 0.88 + 0.24 * clamp(fine * 0.5 + 0.5, 0.0, 1.0);
    col = mix(col, uC1 * 0.75, smoothstep(0.78, 0.98, abs(lat)) * 0.55);
    float ov = smoothstep(0.5, 0.75, gnoise(q * vec3(7.0, 15.0, 7.0) + off * 3.0) * 2.2) * uQ.y * (1.0 - smoothstep(0.5, 1.2, fw * 15.0));
    col = mix(col, mix(uC0, vec3(1.0), 0.6), ov);
    if (uQ.w > 0.5) {
      float sl = clamp(uP.z, -0.8, 0.8);
      vec3 sc;
      vec3 east;
      vec3 north;
      localFrame(sl, off.y * 6.2832 + uTime * uQ.z * sin(sl * bands * 1.5708), sc, east, north);
      vec2 lp = vec2(dot(p - sc, east), dot(p - sc, north)) / (uP.w * vec2(1.7, 1.0));
      float de = length(lp);
      if (dot(p, sc) > 0.0 && de < 2.4) {
        float ang = 3.5 * exp(-de * de * 1.2) - uTime * 0.15;
        float cs = cos(ang);
        float sn = sin(ang);
        vec2 r2 = vec2(cs * lp.x - sn * lp.y, sn * lp.x + cs * lp.y);
        float sn2 = fbm(vec3(r2 * 2.5, 0.0) + off * 1.9, 4, fw * 2.5 / uP.w) * 3.0;
        float core = 1.0 - smoothstep(0.75, 1.0, de + 0.12 * sn2);
        float collar = smoothstep(0.85, 1.0, de) * (1.0 - smoothstep(1.05, 1.4, de + 0.1 * sn2));
        col = mix(col, mix(uC0, vec3(1.0), 0.3), collar * 0.55);
        col = mix(col, uC3 * (0.85 + 0.3 * clamp(sn2 * 0.5 + 0.5, 0.0, 1.0)), core);
      }
    }
    albedo = col;
    limb = 1.0;
    wrap = 0.08;
  } else if (variant < 5.5) {
    // ---- gigante de gelo: gradiente polo-equador, faixas tênues, nuvens altas e mancha escura
    vec3 q = rotY(p, uTime * uQ.y * sin(lat * 3.0));
    float tn = fbm(q * vec3(2.0, 7.0, 2.0) + off, oct - 2, fw * 7.0) * 3.0;
    float latW = lat + 0.03 * tn;
    vec3 col = mix(uC0, uC1, smoothstep(0.2, 0.95, abs(latW)));
    col *= 1.0 + uP.x * 0.22 * sin(latW * 16.0 + off.x * 5.0);
    col *= 0.94 + 0.12 * clamp(tn * 0.5 + 0.5, 0.0, 1.0);
    float st = fbm(q * vec3(3.0, 26.0, 3.0) + off * 2.0, oct, fw * 26.0) * 3.0;
    float band = smoothstep(0.15, 0.3, abs(lat)) * (1.0 - smoothstep(0.62, 0.78, abs(lat)));
    cloud = smoothstep(0.35, 0.85, st) * band * uP.y;
    cloudCol = uC2;
    if (uQ.x > 0.5) {
      float sl = clamp(uP.z, -0.8, 0.8);
      vec3 sc;
      vec3 east;
      vec3 north;
      localFrame(sl, off.y * 6.2832 + uTime * uQ.y * sin(sl * 3.0), sc, east, north);
      vec2 lp = vec2(dot(p - sc, east), dot(p - sc, north)) / (uP.w * vec2(1.6, 1.0));
      if (dot(p, sc) > 0.0) {
        float spot = 1.0 - smoothstep(0.7, 1.0, length(lp) + 0.1 * tn);
        col = mix(col, uC3, spot * 0.85);
        vec2 lc = lp - vec2(0.2, -1.25 * sign(sl + 1e-4));
        cloud = max(cloud, (1.0 - smoothstep(0.25, 0.6, length(lc * vec2(0.7, 1.6)))) * 0.9);
      }
    }
    albedo = col;
    limb = 0.8;
    wrap = 0.12;
  } else if (variant < 6.5) {
    // ---- coberto de nuvens: redemoinhos com distorção dupla e padrão em V
    vec3 q = rotY(p, uTime * uP.z + abs(lat) * uP.y);
    vec3 qq = q * vec3(1.5, 3.0, 1.5) + off;
    vec3 w1 = vec3(fbm(qq, 3, fw * 3.0), fbm(qq + 5.2, 3, fw * 3.0), fbm(qq + 9.7, 3, fw * 3.0)) * 3.0;
    float n = fbm(qq + uP.x * w1, oct, fw * 3.0 * (1.0 + uP.x)) * 3.0;
    vec3 col = mix(uC1, uC0, smoothstep(-0.5, 0.4, n));
    col = mix(col, uC2, smoothstep(0.3, 0.9, n) * 0.6);
    col *= 1.0 - 0.18 * smoothstep(0.7, 0.95, abs(lat));
    albedo = col;
    limb = 0.5;
    wrap = 0.25;
  } else if (variant < 7.5) {
    // ---- glacial: neve e gelo azul, fendas, mares congelados, rocha exposta
    vec3 q = p * 1.7 + off;
    float fq = fw * 1.7;
    vec4 hd = fbmd(q, oct, fq);
    float hgt = hd.x;
    vec4 c0 = noised(q * 1.1 + 21.0);
    vec4 c1 = noised(q * 2.4 + 7.0);
    vec4 c2 = noised(q * 5.8 + 3.0);
    float rift = noiseLine(c0, 0.035, fq * 1.1);
    float crev = max(max(rift, noiseLine(c1, 0.045, fq * 2.4)), 0.7 * noiseLine(c2, 0.04, fq * 5.8)) * uP.x;
    float seaLvl = -0.2 + 0.25 * uP.y;
    float frozen = 1.0 - smoothstep(seaLvl - 0.02, seaLvl + 0.02, hgt);
    // gelo azul nas partes baixas, neve nas altas e nos polos
    float snowy = smoothstep(-0.15, 0.45, fbm(q * 2.0 + 4.0, 4, fq * 2.0) * 3.0 + hgt * 2.0 + smoothstep(0.6, 0.9, abs(lat)));
    vec3 col = mix(uC1, uC0, snowy);
    col = mix(col, mix(uC1, uC2, 0.45), frozen);
    col = mix(col, uC2, crev * (1.0 - frozen));
    col = mix(col, uC3, smoothstep(0.16, 0.26, hgt) * uP.z);
    col *= 0.92 + 0.16 * clamp(fbm(q * 8.0, oct - 2, fq * 8.0) * 2.5 + 0.5, 0.0, 1.0);
    albedo = col;
    grad = hd.yzw * 1.7 * 0.6 * (1.0 - 0.8 * frozen);
    spec = 0.3 * (1.0 - crev) + 0.4 * frozen;
    shin = 45.0;
    bump = 0.35;
    wrap = 0.04;
  } else if (variant < 8.5) {
    // ---- gelo fraturado: crosta lisa cortada por linhas longas e terreno caótico
    vec3 q = p * 1.4 + off;
    float fq = fw * 1.4;
    vec4 bd = fbmd(q * 1.5, oct, fq * 1.5);
    vec3 col = mix(uC0, uC2, smoothstep(0.0, 0.6, bd.x * 3.0) * 0.5);
    float chaos = smoothstep(0.0, 0.3, fbm(q * 0.9 + 20.0, 4, fq * 0.9) * 3.0 - (0.6 - uP.y) * 1.5);
    col = mix(col, uC2 * (0.8 + 0.4 * clamp(fbm(q * 9.0, oct - 1, fq * 9.0) * 2.5 + 0.5, 0.0, 1.0)), chaos);
    float lines = 0.0;
    for (int k = 0; k < 4; k++) {
      float fk = 1.2 + 1.15 * float(k);
      vec3 qk = q * fk + float(k) * 13.1;
      vec4 n = noised(qk);
      float l = noiseLine(n, 0.022 - 0.003 * float(k), fq * fk);
      lines = max(lines, l * (0.55 + 0.45 * gnoise(qk * 0.45 + 3.3) * 2.0));
    }
    albedo = mix(col, uC1, clamp(lines, 0.0, 1.0) * uP.x);
    grad = bd.yzw * 1.5 * 1.4 * 0.3;
    bump = 0.3;
    spec = 0.12;
    shin = 25.0;
  } else if (variant < 9.5) {
    // ---- vulcânico de enxofre: amarelo, depósitos vermelhos, caldeiras escuras e ativas
    vec3 q = p * 1.6 + off;
    float fq = fw * 1.6;
    vec4 hd = fbmd(q, oct, fq);
    float n1 = hd.x * 3.0;
    float n2 = fbm(q * 2.3 + 11.0, oct - 1, fq * 2.3) * 3.0;
    vec3 col = mix(uC0, uC3, smoothstep(0.2, 0.9, n1) * 0.6);
    col = mix(col, uC1, smoothstep(0.1, 0.5, n2) * 0.8);
    col = mix(col, mix(uC1, uC2, 0.6), smoothstep(0.5, 0.9, n2) * 0.6);
    col *= 0.85 + 0.3 * clamp(fbm(q * 6.0 + 4.0, oct - 2, fq * 6.0) * 2.5 + 0.5, 0.0, 1.0);
    vec3 x = p * 4.0 + off;
    vec3 ci = floor(x);
    vec3 cf = fract(x);
    vec3 cs = step(0.5, cf) - 1.0;
    float pf = fw * 4.0;
    for (int k = 0; k < 8; k++) {
      vec3 o = cs + vec3(float(k & 1), float((k >> 1) & 1), float((k >> 2) & 1));
      vec3 cell = ci + o;
      vec3 r = hash33(cell + 4.1);
      if (r.x > uP.x) continue;
      vec3 c = o + 0.25 + 0.5 * hash33(cell + 7.9);
      float rad = 0.05 + 0.12 * r.y;
      float dist = length(cf - c) / rad;
      float vis = smoothstep(0.3, 1.0, rad / max(pf, 1e-5));
      bool isActive = r.z > 0.55;
      if (isActive) {
        float pr = (dist - 3.2) / 0.7;
        col = mix(col, mix(uC1, uC3, step(0.85, r.z)), exp(-pr * pr) * uP.y * 0.6 * vis);
      }
      col = mix(col, uC2, (1.0 - smoothstep(0.75, 1.1, dist)) * vis);
      if (isActive) {
        float rr = (dist - 0.85) / 0.18;
        float rim = exp(-rr * rr) + 0.4 * (1.0 - smoothstep(0.2, 0.8, dist)) * hash11(r.y * 91.0);
        emit += vec3(1.0, 0.32, 0.06) * rim * uP.z * 2.0 * (0.85 + 0.25 * uPulse * sin(uTime * 2.0 + r.y * 40.0)) * vis;
      }
    }
    albedo = col;
    grad = hd.yzw * 1.6 * 0.4;
    bump = 0.5;
    wrap = 0.03;
  } else {
    // ---- oceano de magma: crosta escura em placas, fendas e lagos de lava que brilham no escuro
    vec3 q = p * 1.5 + off;
    float fq = fw * 1.5;
    vec4 hd = fbmd(q, oct, fq);
    float flow = uTime * 0.015;
    vec4 c1 = noised(q * 2.2 + vec3(0.0, flow, 0.0) + 3.0);
    vec4 c2 = noised(q * 5.2 + 17.0 - vec3(flow));
    // fendas concentradas em zonas de rifte, não uma rede uniforme
    float zone = smoothstep(-0.15, 0.3, gnoise(q * 0.55 + 50.0) * 2.0 + (uP.y - 0.75));
    float crack = max(noiseLine(c1, 0.035 * uP.y, fq * 2.2) * (0.2 + 0.8 * zone), 0.7 * noiseLine(c2, 0.025 * uP.y, fq * 5.2) * zone);
    float lakeLvl = -0.3 + 0.16 * uP.x;
    float lake = 1.0 - smoothstep(lakeLvl - 0.03, lakeLvl + 0.03, hd.x);
    // lago com casca: placas escurecendo e costuras quentes; a margem brilha mais
    vec4 sk = noised(q * 7.0 + 31.0 + vec3(flow * 2.0));
    float seam = noiseLine(sk, 0.12, fq * 7.0);
    float shore = 1.0 - smoothstep(0.0, 0.05, lakeLvl - hd.x);
    float lava = max(crack, lake * max(0.22 + 0.78 * seam, shore));
    vec3 crust = mix(uC0, uC1, smoothstep(-0.3, 0.5, fbm(q * 3.0 + 5.0, oct - 1, fq * 3.0) * 3.0));
    albedo = mix(crust, uC3 * 0.25, lava);
    float heat = lava * (0.7 + 0.3 * clamp(gnoise(q * 3.5 + vec3(uTime * 0.12)) * 2.0 + 0.5, 0.0, 1.0));
    emit = mix(uC3, uC2, smoothstep(0.5, 1.1, heat)) * heat * uP.z * 1.3 * (0.92 + 0.08 * uPulse * sin(uTime * 1.3 + hd.x * 12.0));
    grad = hd.yzw * 1.5 * 0.6;
    bump = 0.6 * (1.0 - max(crack, lake));
    wrap = 0.05;
  }

  // ---- iluminação
  vec3 nObj = p;
  if (bump > 0.0) {
    vec3 gt = grad - dot(grad, p) * p;
    nObj = normalize(p - bump * gt);
  }
  vec3 Nb = normalize(nObj.x * vAx + nObj.y * vAy + nObj.z * vAz);
  float NdLg = dot(Ng, L);
  float NdV = max(dot(Ng, V), 0.0);
  float term = smoothstep(-0.07 - 0.3 * wrap, 0.14, NdLg);
  float diff = clamp((dot(Nb, L) + wrap) / (1.0 + wrap), 0.0, 1.0) * term;
  if (limb > 0.0) diff *= pow(max(NdV, 0.02), 0.45 * limb);

  // sombra do anel
  float rs = 1.0;
  if (uRingOn > 0.5) {
    float dn = dot(L, uRingNormal);
    if (abs(dn) > 1e-4) {
      float tr = dot(C - hit, uRingNormal) / dn;
      if (tr > 0.0) {
        float rr = length(hit + L * tr - C) / R;
        float x = (rr - uRing.x) / (uRing.y - uRing.x);
        if (x > 0.0 && x < 1.0) rs = 1.0 - 0.8 * ringDensity(x, uRing.z, uRing.w, 0.006);
      }
    }
  }
  // sombra das nuvens: a mesma camada deslocada na direção da luz
  float csh = 1.0;
  if (variant < 1.5 && uOctaves > 3.5 && NdLg > -0.1) {
    vec3 ps = normalize(p + (Lo - dot(Lo, p) * p) * 0.025);
    csh = 1.0 - 0.6 * cloudLayer(ps, off, oct - 2, fw, variant > 0.5);
  }

  // luz do disco, menos saturada que a cor do disco (mostra a cor real do planeta)
  vec3 Lc = mix(vec3(1.0, 0.93, 0.85), uLightColor, 0.2) * (0.6 + 0.35 * uLightIntensity);
  vec3 tint = mix(vec3(1.0, 0.75, 0.6), vec3(1.0), smoothstep(-0.02, 0.12, NdLg));
  vec3 sun = Lc * rs * mix(vec3(1.0), tint, uAtmo.w);
  vec3 amb = vec3(0.012, 0.014, 0.02);
  vec3 col = albedo * (amb + sun * diff * csh);
  if (spec > 0.0) {
    vec3 H = normalize(L + V);
    float nh = max(dot(Ng, H), 0.0);
    float fres = 0.04 + 0.96 * pow(1.0 - max(dot(H, V), 0.0), 5.0);
    col += sun * csh * spec * term * pow(nh, shin) * (shin + 2.0) * 0.035 * (0.3 + fres);
  }
  if (cloud > 0.001) {
    float cd = clamp((NdLg + 0.15) / 1.15, 0.0, 1.0) * smoothstep(-0.15, 0.08, NdLg);
    col = mix(col, cloudCol * (amb + sun * cd), clamp(cloud, 0.0, 1.0));
  }
  // atmosfera vista de lado: escurece a superfície e deixa um véu da cor do céu no lado do dia
  float rim = pow(1.0 - NdV, 2.5);
  col *= 1.0 - uAtmo.w * 0.4 * rim;
  col += uAtmo.rgb * uAtmo.w * 0.18 * rim * sun * smoothstep(-0.1, 0.3, NdLg);
  col = col / (1.0 + 0.15 * col);
  col += emit * (1.0 - 0.75 * clamp(cloud, 0.0, 1.0));

  col *= uBright;
  col = mix(col, col * vec3(1.0, 0.18, 0.15) + vec3(0.55, 0.03, 0.02), uError);
  gl_FragColor = vec4(col, uAlpha);
}
