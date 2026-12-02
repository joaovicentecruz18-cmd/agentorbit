// Anéis: faixas concêntricas com lacunas e transparência.
uniform vec3 uColor;
uniform float uInner;
uniform float uOuter;
uniform float uSeed;
uniform float uAlpha;
uniform float uBright;
uniform vec3 uLightColor;
uniform float uLightIntensity;

varying vec2 vLocal;
varying vec3 vNormalW;
varying vec3 vWorldPos;

void main() {
  float r = (length(vLocal) - uInner) / (uOuter - uInner);
  float bands = 0.5 + 0.5 * sin(r * 60.0 + 3.0 * sin(r * 17.0 + uSeed));
  float fine = 0.5 + 0.5 * sin(r * 190.0 + uSeed * 2.0);
  float gap = 1.0 - 0.85 * (1.0 - smoothstep(0.0, 0.04, abs(r - 0.62)));
  float edge = smoothstep(0.0, 0.06, r) * (1.0 - smoothstep(0.9, 1.0, r));
  float a = edge * gap * (0.2 + 0.5 * bands) * (0.7 + 0.3 * fine);

  vec3 N = normalize(vNormalW);
  vec3 L = normalize(-vWorldPos);
  float lit = 0.12 + 0.88 * (0.35 + 0.65 * abs(dot(N, L)));
  vec3 col = uColor * (0.6 + 0.4 * bands) * uLightColor * uLightIntensity * 0.6 * lit;
  col = col / (1.0 + 0.18 * col);
  gl_FragColor = vec4(col * uBright, a * uAlpha);
}
