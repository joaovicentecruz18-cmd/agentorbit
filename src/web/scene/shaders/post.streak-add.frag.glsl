// Soma o rastro anamórfico (já borrado) no quadro, com tom quente: âmbar nas pontas, branco-dourado no núcleo.
uniform sampler2D tStreak;
uniform float uStreak;
varying vec2 vUv;
void main() {
  float s = dot(texture2D(tStreak, vUv).rgb, vec3(0.33));
  vec3 tint = mix(vec3(1.0, 0.5, 0.18), vec3(1.0, 0.84, 0.58), clamp(s * 3.0, 0.0, 1.0));
  // teto de brilho: o lado que se aproxima não estoura em branco
  gl_FragColor = vec4(tint * min(s * uStreak, 0.9), 1.0);
}
