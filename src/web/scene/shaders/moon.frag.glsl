// Lua: rocha com crateras e manchas, esfera exata por interseção do raio. Precisa de noise.glsl.
// uTint/uTintAmt pintam a lua nos finais (erro, interrupção, espiral).
uniform vec3 uColor;
uniform vec3 uTint;
uniform float uTintAmt;
uniform float uAlpha;
uniform float uSeed;
uniform float uOctaves;
uniform vec3 uLightColor;
uniform float uLightIntensity;

varying vec3 vWorldPos;
varying vec4 vCR;

void main() {
  vec3 C = vCR.xyz;
  float R = vCR.w;
  vec3 ro = cameraPosition;
  vec3 rd = normalize(vWorldPos - ro);
  vec3 oc = ro - C;
  float bq = dot(oc, rd);
  vec3 qd = oc - bq * rd;
  vec3 hit = ro + rd * (-bq - sqrt(max(R * R - dot(qd, qd), 0.0)));
  vec3 N = normalize(hit - C);
  vec3 L = normalize(-hit);
  float fw = max(length(fwidth(N)), 1e-5);
  vec3 off = fract(uSeed * vec3(0.1373, 0.0719, 0.0437)) * 9.0 + 1.0;
  int oct = int(uOctaves + 0.5);

  float mare = smoothstep(0.0, 0.3, fbm(N * 1.3 + off, 3, fw * 1.3) * 3.0 - 0.2);
  vec3 g = vec3(0.0);
  float ej = 0.0;
  craterLayer(N, 3.0, 0.6, fw, off, g, ej);
  craterLayer(N, 7.0, 0.8, fw, off * 1.4 + 2.0, g, ej);
  vec4 hd = fbmd(N * 3.0 + off, oct, fw * 3.0);
  g += hd.yzw * 3.0 * 0.25;
  vec3 gt = g - dot(g, N) * N;
  vec3 Nb = normalize(N - 0.45 * gt);

  // tom levemente diferente por lua (cinza, bege, azulado)
  vec3 hue = 0.85 + 0.3 * hash33(vec3(uSeed, 1.7, 3.1));
  vec3 alb = uColor * hue * mix(1.0, 0.55, mare);
  alb *= 0.85 + 0.3 * clamp(hd.x * 2.5 + 0.5, 0.0, 1.0);
  alb = mix(alb, uColor * 1.1, ej * 0.6);

  float term = smoothstep(-0.05, 0.1, dot(N, L));
  float diff = max(dot(Nb, L), 0.0) * term;
  vec3 Lc = mix(vec3(1.0, 0.93, 0.85), uLightColor, 0.2) * (0.6 + 0.35 * uLightIntensity);
  vec3 col = alb * (vec3(0.03, 0.034, 0.045) + Lc * diff * 0.9);
  col = col / (1.0 + 0.15 * col);
  col = mix(col, uTint, uTintAmt);
  gl_FragColor = vec4(col, uAlpha);
}
