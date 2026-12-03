uniform float uTime;
uniform float uReduced;
uniform vec3 uColor;
varying float vU;
varying float vV;
varying float vStart;

const float LIFE = 1.5;

void main() {
  float age = uTime - vStart;
  if (age < 0.0 || age > LIFE) discard;
  float across = exp(-vV * vV * 3.0);
  float env = smoothstep(0.0, 0.06, age) * (1.0 - smoothstep(0.45, LIFE, age));
  float I;
  if (uReduced > 0.5) {
    // sem pulso: linha uniforme que acende e apaga devagar
    I = env * 0.55;
  } else {
    float head = clamp(age / 0.45, 0.0, 1.0);
    float behind = head - vU;
    float trail = behind >= 0.0 ? exp(-behind * 3.2) : 0.0;
    float tip = exp(-pow((vU - head) / 0.03, 2.0)) * (1.0 - step(0.999, head));
    float steady = vU <= head ? 0.22 : 0.0;
    I = env * (steady + trail * 0.55 + tip * 0.9);
  }
  float a = I * across;
  if (a < 0.004) discard;
  gl_FragColor = vec4(uColor * (0.8 + 1.2 * a), clamp(a, 0.0, 1.0));
}
