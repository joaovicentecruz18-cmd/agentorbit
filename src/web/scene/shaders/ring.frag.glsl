// Anéis: perfil de densidade (ringprofile.glsl), cor variando com o raio, sombra do planeta,
// face iluminada × face de trás (luz atravessando as partes finas, mais forte contra a luz).
// Precisa de noise.glsl e ringprofile.glsl antes (planet.ts junta).
uniform vec3 uRingC0;
uniform vec3 uRingC1;
uniform float uInner;
uniform float uOuter;
uniform float uSeed;
uniform float uStyle;
/** Raio do planeta nas unidades do anel. */
uniform float uPlanetR;
uniform float uAlpha;
uniform float uBright;
uniform vec3 uLightColor;
uniform float uLightIntensity;

varying vec2 vLocal;
varying vec3 vNormalW;
varying vec3 vWorldPos;
varying vec4 vCS;

void main() {
  float r = length(vLocal);
  float x = (r - uInner) / (uOuter - uInner);
  float fw = fwidth(x);
  if (x < 0.0 || x > 1.0) discard;
  float d = ringDensity(x, uSeed, uStyle, fw);
  if (d < 0.002) discard;

  vec3 P = vWorldPos;
  vec3 C = vCS.xyz;
  float Rp = uPlanetR * vCS.w;
  vec3 L = normalize(-P);
  // sombra do planeta: o raio até a luz passa perto do centro?
  vec3 oc = P - C;
  float bb = dot(oc, L);
  float sh = 1.0;
  if (bb < 0.0) {
    float dist = sqrt(max(dot(oc, oc) - bb * bb, 0.0));
    sh = smoothstep(Rp * 0.97, Rp * 1.05, dist);
  }

  vec3 N = normalize(vNormalW);
  vec3 V = normalize(cameraPosition - P);
  float nl = dot(N, L);
  float nv = dot(N, V);
  float same = step(0.0, nl * nv);
  float fwd = pow(max(dot(-V, L), 0.0), 6.0);
  float refl = same * (0.12 + 0.88 * abs(nl));
  float trans = (1.0 - same) * (1.0 - d) * (0.35 + 2.2 * fwd);

  float cv = smoothstep(0.1, 0.7, x + 0.2 * (ringNoise(x * 7.0 + uSeed) - 0.5));
  vec3 base = mix(uRingC1, uRingC0, cv);
  float grain = 1.0 - smoothstep(0.3, 0.6, 40.0 * fw);
  base *= 1.0 + 0.25 * grain * (ringNoise(x * 40.0 + uSeed * 3.0) - 0.5);
  vec3 Lc = mix(vec3(1.0, 0.93, 0.85), uLightColor, 0.2) * (0.6 + 0.35 * uLightIntensity);
  vec3 col = base * (Lc * (refl + trans) * sh + vec3(0.01, 0.012, 0.016));
  col = col / (1.0 + 0.15 * col);
  gl_FragColor = vec4(col * uBright, min(1.0, d * 0.95) * uAlpha);
}
