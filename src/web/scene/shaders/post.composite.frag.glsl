// Compõe o resultado da lente (premultiplicado, possivelmente em resolução menor) sobre o raster.
uniform sampler2D tScene;
uniform sampler2D tLens;
uniform float uLensOn;
varying vec2 vUv;
void main() {
  vec3 base = texture2D(tScene, vUv).rgb;
  if (uLensOn < 0.5) { gl_FragColor = vec4(base, 1.0); return; }
  vec4 l = texture2D(tLens, vUv);
  gl_FragColor = vec4(base * (1.0 - l.a) + l.rgb, 1.0);
}
