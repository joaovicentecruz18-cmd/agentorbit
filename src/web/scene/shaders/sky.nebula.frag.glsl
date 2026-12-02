// Nebulosa procedural escura e sutil, gravada uma vez num cubemap.
varying vec3 vDir;
float hash31(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float vnoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  float a = mix(mix(hash31(i), hash31(i + vec3(1, 0, 0)), f.x), mix(hash31(i + vec3(0, 1, 0)), hash31(i + vec3(1, 1, 0)), f.x), f.y);
  float b = mix(mix(hash31(i + vec3(0, 0, 1)), hash31(i + vec3(1, 0, 1)), f.x), mix(hash31(i + vec3(0, 1, 1)), hash31(i + vec3(1, 1, 1)), f.x), f.y);
  return mix(a, b, f.z);
}
float fbm(vec3 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 6; i++) {
    s += a * vnoise(p);
    p = p * 2.02 + vec3(3.1, 1.3, 7.7);
    a *= 0.5;
  }
  return s;
}
void main() {
  vec3 d = normalize(vDir);
  float n1 = fbm(d * 1.7 + 11.0);
  float n2 = fbm(d * 2.6 + 41.0);
  float n3 = fbm(d * 5.0 + 3.0);
  vec3 bandN = normalize(vec3(0.3, 0.9, 0.35));
  float band = exp(-pow(dot(d, bandN), 2.0) / 0.1);
  float cold = smoothstep(0.42, 0.85, n1) * (0.35 + 0.65 * band);
  float warm = smoothstep(0.5, 0.9, n2) * (0.2 + 0.8 * band);
  vec3 col = vec3(0.012, 0.02, 0.05) * (0.3 + 0.7 * band);
  col += vec3(0.02, 0.03, 0.085) * cold * (0.6 + 0.8 * n3);
  col += vec3(0.07, 0.022, 0.03) * warm * (0.5 + 0.8 * n3);
  gl_FragColor = vec4(col, 1.0);
}
