uniform vec3 uColor;
uniform vec3 uTint;
uniform float uTintAmt;
uniform float uAlpha;
uniform vec3 uLightColor;
uniform float uLightIntensity;

varying vec3 vNormalW;
varying vec3 vWorldPos;

void main() {
  vec3 N = normalize(vNormalW);
  vec3 L = normalize(-vWorldPos);
  float diff = smoothstep(-0.1, 0.5, dot(N, L));
  vec3 col = uColor * (0.09 + uLightColor * uLightIntensity * 0.75 * diff);
  col = col / (1.0 + 0.18 * col);
  col = mix(col, uTint, uTintAmt);
  gl_FragColor = vec4(col, uAlpha);
}
