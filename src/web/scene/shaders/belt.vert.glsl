// Corpos do cinturão (InstancedMesh): mesma superfície do planeta, parâmetros por instância.
// Os varyings têm os nomes dos uniforms "por corpo" do planet.frag (reaproveitado por troca de texto).
attribute vec3 aC0;
attribute vec3 aC1;
attribute vec3 aC2;
attribute vec3 aC3;
attribute vec2 aVS;
attribute vec4 aP;
attribute vec4 aQ;
attribute vec4 aAtmo;

varying vec3 uC0;
varying vec3 uC1;
varying vec3 uC2;
varying vec3 uC3;
varying vec2 uVS;
varying vec4 uP;
varying vec4 uQ;
varying vec4 uAtmo;
varying vec3 vWorldPos;
varying vec4 vCR;
varying vec3 vAx;
varying vec3 vAy;
varying vec3 vAz;

void main() {
  uC0 = aC0;
  uC1 = aC1;
  uC2 = aC2;
  uC3 = aC3;
  uVS = aVS;
  uP = aP;
  uQ = aQ;
  uAtmo = aAtmo;
  mat4 m = modelMatrix * instanceMatrix;
  vec4 wp = m * vec4(position, 1.0);
  // Piso de tamanho na tela: na visão geral o corpo não vira um ponto invisível (~4 px de raio).
  vec3 center = m[3].xyz;
  float w = max(0.001, -(viewMatrix * vec4(center, 1.0)).z);
  float r = length(m[0].xyz);
  float grow = max(1.0, 0.0095 * w / (max(r, 0.001) * projectionMatrix[1][1]));
  wp.xyz = center + (wp.xyz - center) * grow;
  vWorldPos = wp.xyz;
  vCR = vec4(center, r * grow);
  vAx = m[0].xyz / r;
  vAy = m[1].xyz / r;
  vAz = m[2].xyz / r;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
