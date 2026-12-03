// Atmosfera por espalhamento simples: integra a densidade (exponencial com a altura) ao longo do
// raio de visão dentro da casca, até tocar o planeta. Só a parte iluminada espalha; perto da
// borda dia/noite a cor vai para a do pôr do sol; olhando contra a luz, o espalhamento para a
// frente acende um anel fino em volta do lado escuro. Mistura aditiva.
uniform vec3 uColor;
uniform vec3 uSunset;
uniform float uStrength;
/** Raio do planeta / raio da casca. */
uniform float uPlanetFrac;
uniform float uAlpha;
uniform float uBright;
uniform vec3 uLightColor;
uniform float uLightIntensity;
/** Passos da integração: oitavas + 3 (8 na alta, 6 na baixa). */
uniform float uOctaves;

varying vec3 vWorldPos;
varying vec4 vCR;

vec2 sphereHit(vec3 ro, vec3 rd, vec3 c, float r) {
  vec3 oc = ro - c;
  float b = dot(oc, rd);
  vec3 q = oc - b * rd;
  float h = r * r - dot(q, q);
  if (h < 0.0) return vec2(-1.0);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}

void main() {
  vec3 C = vCR.xyz;
  float Ra = vCR.w;
  float Rp = Ra * uPlanetFrac;
  vec3 ro = cameraPosition;
  vec3 rd = normalize(vWorldPos - ro);
  vec2 ta = sphereHit(ro, rd, C, Ra);
  if (ta.y <= 0.0) discard;
  float t0 = max(ta.x, 0.0);
  float t1 = ta.y;
  vec2 tp = sphereHit(ro, rd, C, Rp);
  if (tp.x > 0.0) t1 = min(t1, tp.x);
  float thick = Ra - Rp;
  float H = thick * 0.3;
  vec3 L = normalize(-C);
  float n = uOctaves + 3.0;
  float dt = (t1 - t0) / n;
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 12; i++) {
    if (float(i) >= n) break;
    vec3 P = ro + rd * (t0 + (float(i) + 0.5) * dt);
    vec3 d = P - C;
    float r = length(d);
    float dens = exp(-max(r - Rp, 0.0) / H);
    float mu = dot(d / r, L);
    float lit = smoothstep(-0.22, 0.08, mu);
    // faixa estreita do pôr do sol na borda dia/noite, mais fraca que o céu do dia
    vec3 tint = mix(uSunset * 0.3, uColor, smoothstep(-0.1, 0.16, mu));
    acc += tint * (dens * lit * dt);
  }
  acc /= thick;
  float cosT = dot(rd, L);
  float phaseR = 0.75 * (1.0 + cosT * cosT);
  float g = 0.72;
  float phaseM = (1.0 - g * g) / pow(max(1.0 + g * g - 2.0 * g * cosT, 1e-3), 1.5) * 0.08;
  vec3 Lc = mix(vec3(1.0, 0.93, 0.85), uLightColor, 0.2) * (0.6 + 0.35 * uLightIntensity);
  vec3 scat = acc * (phaseR * 0.55 + phaseM) * uStrength * 0.4;
  // satura suave (a borda não estoura)
  vec3 col = (1.0 - exp(-scat * 1.6)) * Lc;
  gl_FragColor = vec4(col * uAlpha * uBright, 1.0);
}
