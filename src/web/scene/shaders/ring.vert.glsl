varying vec2 vLocal;
varying vec3 vNormalW;
varying vec3 vWorldPos;

void main() {
  vLocal = position.xy;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
