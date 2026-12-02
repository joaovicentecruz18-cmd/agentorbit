varying vec3 vCol;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float a = clamp(1.0 - d, 0.0, 1.0);
  a *= a;
  gl_FragColor = vec4(vCol * a, 1.0);
}
