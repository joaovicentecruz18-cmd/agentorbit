// Esfera unitária escalada pelo raio. O fragmento refaz a esfera exata por interseção do raio de
// visão (silhueta e sombreamento lisos em qualquer resolução da malha); para isso recebe o centro,
// o raio no mundo e os eixos do objeto (a superfície gira com o planeta).
varying vec3 vWorldPos;
varying vec4 vCR;
varying vec3 vAx;
varying vec3 vAy;
varying vec3 vAz;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  float r = length(modelMatrix[0].xyz);
  vCR = vec4(modelMatrix[3].xyz, r);
  vAx = modelMatrix[0].xyz / r;
  vAy = modelMatrix[1].xyz / r;
  vAz = modelMatrix[2].xyz / r;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
