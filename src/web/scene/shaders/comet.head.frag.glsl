uniform float uAlpha;
uniform vec3 uColor;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float d = length(p) * 2.0;
  if (d > 1.0) discard;
  float core = exp(-d * d * 9.0);
  float halo = exp(-d * d * 2.5) * 0.35;
  gl_FragColor = vec4(uColor * (core * 3.0 + halo), (core + halo) * uAlpha);
}
