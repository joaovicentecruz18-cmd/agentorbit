// Casca da atmosfera: esfera um pouco maior que o planeta, mesmo centro.
varying vec3 vWorldPos;
varying vec4 vCR;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vCR = vec4(modelMatrix[3].xyz, length(modelMatrix[0].xyz));
  gl_Position = projectionMatrix * viewMatrix * wp;
}
