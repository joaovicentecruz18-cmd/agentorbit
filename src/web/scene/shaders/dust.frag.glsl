// Poeira rasterizada: mesma função da lente (dust.glsl é concatenado antes).
// Este passe roda DEPOIS da lente. Todo pixel cujo raio de visão toca a esfera de influência (r = 14)
// é da lente (poeira à frente, dentro e atrás da esfera, esta última curvada em linha reta a partir
// da saída); aqui descartamos esses pixels, então nunca soma em dobro nem amostra poeira no lugar errado.
uniform sampler2D tDepth;  // profundidade da cena (teste manual: planetas na frente cobrem a poeira)
uniform vec2 uRes;
varying vec2 vXZ;
void main() {
  float r = length(vXZ);
  float fw = fwidth(r);
  if (r < 14.0) discard;
  vec3 p = vec3(vXZ.x, 0.0, vXZ.y);
  vec3 ray = p - cameraPosition;
  float tP = length(ray);
  vec3 dir = ray / tP;
  float b = dot(cameraPosition, dir);
  float disc = b * b - (dot(cameraPosition, cameraPosition) - 14.0 * 14.0);
  if (disc > 0.0 && -b + sqrt(disc) > 0.0) discard;  // raio toca a esfera: é da lente
  if (texture2D(tDepth, gl_FragCoord.xy / uRes).x < gl_FragCoord.z - 1e-6) discard;
  gl_FragColor = vec4(dustEmission(r, atan(vXZ.y, vXZ.x), fw), 1.0);
}
