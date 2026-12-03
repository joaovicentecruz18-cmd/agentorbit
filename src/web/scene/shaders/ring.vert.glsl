varying vec2 vLocal;
varying vec3 vNormalW;
varying vec3 vWorldPos;
varying vec4 vCS;

void main() {
  vLocal = position.xy;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  // centro do planeta e escala do grupo (o anel tem escala 1 dentro do planeta)
  vCS = vec4(modelMatrix[3].xyz, length(modelMatrix[0].xyz));
  gl_Position = projectionMatrix * viewMatrix * wp;
}
