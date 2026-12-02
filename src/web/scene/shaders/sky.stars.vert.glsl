attribute float aSize;
attribute vec3 aColor;
attribute float aPhase;
uniform float uPx;
uniform float uTime;
uniform float uTwinkle;
varying vec3 vCol;
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  float tw = 1.0 + uTwinkle * 0.2 * sin(uTime * (1.2 + aPhase) + aPhase * 40.0);
  gl_PointSize = max(aSize * uPx, 1.5);
  vCol = aColor * tw;
}
