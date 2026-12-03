// Céu do Blender (panorâmica equiretangular, scripts/blender/ceu.py) gravado no cubemap.
// Convenção medida na imagem gerada (o bojo cai na direção do centro galáctico do script):
// u = 0,5 + atan(x, -z) / 2π, v = 0,5 + asin(y) / π, com d na base do three.js.
// Sem mipmaps: a costura do atan não escolhe um nível borrado.
uniform sampler2D tPano;
uniform float uGain;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  vec2 uv = vec2(0.5 + atan(d.x, -d.z) * 0.15915494, 0.5 + asin(clamp(d.y, -1.0, 1.0)) * 0.31830989);
  gl_FragColor = vec4(texture2D(tPano, uv).rgb * uGain, 1.0);
}
