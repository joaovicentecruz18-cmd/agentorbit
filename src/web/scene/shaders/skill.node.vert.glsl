// Nós do arco de skills: um quad por skill (instanciado), sempre voltado para a câmera, com raio
// mínimo em pixels para continuar legível de longe. O clarão de uso sai do tempo (aExtra.x).
attribute vec3 aPos;    // posição no referencial do arco
attribute vec4 aState;  // x: preenchimento (já usada), y: brilho de recência, z: 1 = fora de ~/.claude/skills, w: erro recente
attribute vec3 aExtra;  // x: instante do último uso (relógio da animação), y: destaque (hover/foco), z: em execução
uniform vec2 uRes;      // tamanho do buffer (px)
uniform float uPx;      // devicePixelRatio
uniform float uWorld;   // raio do nó em unidades da cena
uniform float uMinPx;   // raio mínimo (px CSS)
uniform float uMaxPx;   // raio máximo (px CSS): de perto o nó não vira um disco enorme
uniform float uTime;
uniform float uReduced;
varying vec2 vUv;
varying vec4 vState;
varying vec3 vExtra;
varying float vFlash;

void main() {
  vec4 c = projectionMatrix * viewMatrix * modelMatrix * vec4(aPos, 1.0);
  float age = uTime - aExtra.x;
  float flash = age >= 0.0 ? exp(-age * 2.2) : 0.0;
  flash *= mix(1.0, 0.35, uReduced);
  float rPx = clamp(uWorld * projectionMatrix[1][1] / max(c.w, 0.001) * uRes.y * 0.5, uMinPx * uPx, uMaxPx * uPx);
  rPx *= 1.0 + 0.55 * aExtra.y + 0.6 * flash;
  const float REACH = 2.6; // o quad cobre REACH raios (halo e onda do clarão)
  c.xy += position.xy * (rPx * REACH) * 2.0 / uRes * c.w;
  gl_Position = c;
  vUv = position.xy * REACH;
  vState = aState;
  vExtra = aExtra;
  vFlash = flash;
}
