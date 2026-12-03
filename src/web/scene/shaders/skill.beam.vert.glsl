// Feixe de uso: fita fina entre o nó da skill e o destino (buraco negro ou planeta), com largura
// constante em pixels. Cada instância tem origem, destino, instante de início e cor.
attribute vec3 aA;
attribute vec3 aB;
attribute vec4 aT;   // x: instante de início (relógio da animação)
uniform vec2 uRes;
uniform float uWidth; // px do buffer
varying float vU;
varying float vV;
varying float vStart;

void main() {
  mat4 vp = projectionMatrix * viewMatrix;
  vec4 ca = vp * vec4(aA, 1.0);
  vec4 cb = vp * vec4(aB, 1.0);
  if (ca.w < 0.05 || cb.w < 0.05) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec2 sa = ca.xy / ca.w * uRes * 0.5;
  vec2 sb = cb.xy / cb.w * uRes * 0.5;
  vec2 d = sb - sa;
  float len = length(d);
  d = len > 0.001 ? d / len : vec2(1.0, 0.0);
  vec2 n = vec2(-d.y, d.x);
  vec4 c = mix(ca, cb, position.x);
  c.xy += n * position.y * uWidth * 0.5 * 2.0 / uRes * c.w;
  gl_Position = c;
  vU = position.x;
  vV = position.y;
  vStart = aT.x;
}
