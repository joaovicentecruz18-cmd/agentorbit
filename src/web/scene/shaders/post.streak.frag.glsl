// Rastro anamórfico: extrai só as partes mais brilhantes perto do buraco negro, borra na horizontal
// em passes de passo crescente (kernel de 3 taps, 3^k) e soma de volta com tom quente.
uniform sampler2D tSrc;
uniform vec2 uTexel;     // 1 / tamanho do alvo de origem
uniform vec2 uDir;       // (passo em uv, 0) para o borrão; (0,0) para a extração
uniform float uMode;     // 0 extrai, 1 borra, 2 compõe
uniform float uThreshold;
uniform vec2 uCenter;    // buraco negro em uv
uniform float uRadius;   // raio da máscara (uv de altura)
uniform float uAspect;
uniform float uStrength;
varying vec2 vUv;

void main() {
  if (uMode < 0.5) {
    // Janela vertical em torno da linha do buraco negro (junta o que está acima e abaixo numa linha só),
    // simétrica na horizontal (o lado que se afasta é mais escuro pelo Doppler). Limiar por amostra.
    vec2 mUv = vec2(2.0 * uCenter.x - vUv.x, vUv.y);
    vec3 acc = vec3(0.0);
    for (int i = -4; i <= 4; i++) {
      float oy = float(i) * uRadius * 0.012;
      vec3 c0 = texture2D(tSrc, vUv + vec2(0.0, oy)).rgb;
      vec3 c1 = texture2D(tSrc, mUv + vec2(0.0, oy)).rgb;
      float l0 = max(c0.r, max(c0.g, c0.b));
      float l1 = max(c1.r, max(c1.g, c1.b));
      acc += c0 * (max(l0 - uThreshold, 0.0) / max(l0, 1e-4)) + c1 * (max(l1 - uThreshold, 0.0) / max(l1, 1e-4));
    }
    acc *= 1.0 / 18.0;
    vec2 d = vec2((vUv.x - uCenter.x) * uAspect, vUv.y - uCenter.y) / uRadius;
    float m = exp(-(d.x * d.x * 0.5 + d.y * d.y * 60.0));
    gl_FragColor = vec4(min(acc, vec3(6.0)) * m, 1.0);
  } else if (uMode < 1.5) {
    vec3 c = texture2D(tSrc, vUv).rgb * 0.5;
    c += texture2D(tSrc, vUv + uDir).rgb * 0.25;
    c += texture2D(tSrc, vUv - uDir).rgb * 0.25;
    gl_FragColor = vec4(c, 1.0);
  }
}
