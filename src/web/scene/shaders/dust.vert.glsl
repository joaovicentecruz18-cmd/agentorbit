// Poeira rasterizada (r >= 14): quad no plano y = 0; o fragment descarta fora do anel.
varying vec2 vXZ;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vXZ = w.xz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
