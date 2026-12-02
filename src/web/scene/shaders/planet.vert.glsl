// Esfera unitária escalada pelo raio; vObj é a posição no espaço do objeto (gira com o planeta).
varying vec3 vObj;
varying vec3 vNormalW;
varying vec3 vWorldPos;

void main() {
  vObj = position;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
