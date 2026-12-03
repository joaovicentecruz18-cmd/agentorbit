uniform float uAlpha;
uniform vec3 uColor;
varying float vS;
varying float vSide;
varying float vNear;
void main() {
  float soft = 1.0 - smoothstep(0.25, 1.0, abs(vSide));
  float a = pow(max(1.0 - vS, 0.0), 1.8) * soft * uAlpha * vNear;
  // branco-dourado perto da cabeça, esfriando para azul-acinzentado na ponta
  vec3 col = mix(uColor, vec3(0.62, 0.72, 0.9), smoothstep(0.1, 1.0, vS));
  gl_FragColor = vec4(col * 1.6, a);
}
