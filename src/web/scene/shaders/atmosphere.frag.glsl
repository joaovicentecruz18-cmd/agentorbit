// Casca fresnel aditiva: brilha na borda, mais forte no lado iluminado.
uniform vec3 uColor;
uniform float uStrength;
uniform float uAlpha;
uniform float uBright;

varying vec3 vNormalW;
varying vec3 vWorldPos;

void main() {
  vec3 N = normalize(vNormalW);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(-vWorldPos);
  float rim = 1.0 - max(dot(N, V), 0.0);
  float f = pow(rim, 3.0) * (1.0 - smoothstep(0.85, 1.0, rim));
  float lit = 0.2 + 0.8 * smoothstep(-0.3, 0.5, dot(N, L));
  float a = f * uStrength * lit * uAlpha * uBright;
  gl_FragColor = vec4(uColor * a * 1.1, a);
}
