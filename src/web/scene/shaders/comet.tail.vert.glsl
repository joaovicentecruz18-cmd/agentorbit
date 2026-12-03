// Cauda do cometa: fita em arco sobre a órbita circular inclinada, com largura constante em pixels.
// A posição é calculada aqui a partir dos parâmetros orbitais (igual a orbitPosition em layout.ts).
attribute float aS;     // 0 na cabeça, 1 na ponta da cauda
attribute float aSide;  // -1 / +1
uniform float uR;
uniform float uInc;
uniform float uNode;
uniform float uTheta;   // ângulo da cabeça
uniform float uDir;     // sentido (+1 / -1)
uniform float uArc;     // arco da cauda (rad)
uniform float uWidth;   // largura na cabeça (px do buffer)
uniform vec2 uRes;      // tamanho do buffer (px)
varying float vS;
varying float vSide;
varying float vNear;

vec3 orbPos(float th) {
  float x0 = cos(th) * uR;
  float z0 = sin(th) * uR;
  float y1 = -z0 * sin(uInc);
  float z1 = z0 * cos(uInc);
  float cn = cos(uNode);
  float sn = sin(uNode);
  return vec3(x0 * cn - z1 * sn, y1, x0 * sn + z1 * cn);
}

void main() {
  float th = uTheta - uDir * aS * uArc;
  float th2 = th - uDir * 0.02 * uArc;
  mat4 vp = projectionMatrix * viewMatrix;
  vec3 wp = orbPos(th);
  // some perto da câmera: a cauda nunca risca a vista por cima do sistema (foco de planeta)
  vNear = smoothstep(8.0, 40.0, distance(wp, cameraPosition));
  vec4 c0 = vp * vec4(wp, 1.0);
  vec4 c1 = vp * vec4(orbPos(th2), 1.0);
  vec2 d = (c1.xy / c1.w - c0.xy / c0.w) * uRes;
  float l = length(d);
  d = l > 1e-5 ? d / l : vec2(1.0, 0.0);
  vec2 nrm = vec2(-d.y, d.x);
  float w = uWidth * (1.0 - 0.7 * aS);
  c0.xy += nrm * aSide * (w / uRes) * c0.w;
  gl_Position = c0;
  vS = aS;
  vSide = aSide;
}
