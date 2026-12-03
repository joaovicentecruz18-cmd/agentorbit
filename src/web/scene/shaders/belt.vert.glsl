// Corpos do cinturão (InstancedMesh): mesma superfície do planeta, parâmetros por instância.
// Os varyings têm os nomes dos uniforms do planet.frag (que é reaproveitado por troca de texto).
attribute vec3 aC0;
attribute vec3 aC1;
attribute vec3 aC2;
attribute float aKind;
attribute float aSeed;

varying vec3 uC0;
varying vec3 uC1;
varying vec3 uC2;
varying float uKind;
varying float uSeed;
varying vec3 vObj;
varying vec3 vNormalW;
varying vec3 vWorldPos;

void main() {
  uC0 = aC0;
  uC1 = aC1;
  uC2 = aC2;
  uKind = aKind;
  uSeed = aSeed;
  vObj = position;
  mat4 m = modelMatrix * instanceMatrix;
  vNormalW = normalize(mat3(m) * normal);
  vec4 wp = m * vec4(position, 1.0);
  // Piso de tamanho na tela: na visão geral o corpo não vira um ponto invisível (~4 px de raio).
  vec3 center = m[3].xyz;
  float w = max(0.001, -(viewMatrix * vec4(center, 1.0)).z);
  float r = length(m[0].xyz);
  float grow = max(1.0, 0.0095 * w / (max(r, 0.001) * projectionMatrix[1][1]));
  wp.xyz = center + (wp.xyz - center) * grow;
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
