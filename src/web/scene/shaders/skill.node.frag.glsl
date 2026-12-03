uniform float uTime;
uniform float uReduced;
uniform float uDetail; // 0 baixa, 1 média, 2 alta
varying vec2 vUv;
varying vec4 vState;
varying vec3 vExtra;
varying float vFlash;

void main() {
  float r = length(vUv);
  float fill = vState.x;
  float glow = vState.y;
  float plug = vState.z;
  float err = vState.w;
  float hi = vExtra.y;
  float running = vExtra.z;

  vec3 gold = vec3(0.92, 0.58, 0.18);
  vec3 plugTone = vec3(0.97, 0.88, 0.62);
  vec3 col = mix(gold, plugTone, plug);
  col = mix(col, vec3(1.0, 0.28, 0.24), err);

  float pulse = mix(0.85 + 0.15 * sin(uTime * 5.0), 1.0, uReduced);
  float lvl = fill > 0.5 ? (0.45 + 0.55 * glow) : 0.0;
  lvl = max(lvl, err);
  lvl = mix(lvl, max(lvl, 0.95) * pulse, running);

  // contorno (sempre visível, apagado quando nunca usada)
  float ringA = mix(0.42, 0.95, step(0.5, fill + err + running));
  ringA = max(ringA, hi);
  float ringW = 0.15 + 0.07 * hi;
  float ring = 1.0 - smoothstep(ringW * 0.45, ringW, abs(r - 1.0));
  // miolo
  float core = (1.0 - smoothstep(0.55, 0.72, r)) * lvl;
  // halo suave pela recência
  float halo = uDetail > 0.5 ? exp(-max(r - 0.8, 0.0) * 2.4) * lvl * 0.34 : 0.0;
  // clarão de uso: núcleo branco e onda que se abre
  float fl = vFlash;
  float shock = 0.0;
  if (uDetail > 1.5 && uReduced < 0.5) {
    float rr = 1.0 + (1.0 - fl) * 1.3;
    shock = exp(-pow((r - rr) / 0.14, 2.0)) * fl;
  }
  float flashCore = (1.0 - smoothstep(0.0, 1.15, r)) * fl;

  vec3 rgb = col * (ring * ringA * 0.9 + core * 0.5 + halo * 0.8) + vec3(1.0, 0.94, 0.8) * (flashCore * 1.1 + hi * ring * 0.25) + col * shock;
  float a = ring * ringA + core + halo + flashCore + shock;
  if (a < 0.003) discard;
  gl_FragColor = vec4(rgb / max(a, 1.0), clamp(a, 0.0, 1.0));
}
