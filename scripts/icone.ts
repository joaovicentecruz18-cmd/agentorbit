// Gera o ícone do AgentOrbit sem dependências: desenha por pixel (com supersampling) um
// buraco negro com disco de acreção, uma órbita e um planeta, e grava PNG (node:zlib) e ICO.
//
//   node scripts/icone.ts            → app/agentorbit.ico e src/web/public/icone-*.png
//
// O ICO leva cada tamanho desenhado à parte (16 a 256), para o ícone pequeno não sair borrado.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

type Vec3 = [number, number, number];

const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
/** Tamanhos gravados como PNG dentro do ICO; os menores vão como bitmap (compatível com tudo). */
const PNG_IN_ICO_MIN = 256;

const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
const gauss = (x: number, w: number) => Math.exp(-((x / w) ** 2));

// Geometria em unidades do ícone (centro em 0, lado 1).
const BG_R = 0.49; // fundo circular
const SHADOW_R = 0.105; // sombra do buraco negro
const TILT = 0.3; // achatamento do disco (inclinação)
const DISK_IN = 0.15;
const DISK_OUT = 0.36;
const ORBIT_A = 0.43;
const ORBIT_TILT = 0.36;
const PLANET_ANGLE = (25 * Math.PI) / 180;
const PLANET_R = 0.042;
const EXPOSURE = 1.35;

const HOT: Vec3 = [1.0, 0.95, 0.86];
const WARM: Vec3 = [1.0, 0.6, 0.2];
const COOL: Vec3 = [0.72, 0.17, 0.06];

function diskEmission(u: number, v: number): Vec3 {
  const d = Math.hypot(u, v / TILT);
  if (d < DISK_IN || d > DISK_OUT) return [0, 0, 0];
  const t = (d - DISK_IN) / (DISK_OUT - DISK_IN);
  const color = t < 0.3 ? mix(HOT, WARM, t / 0.3) : mix(WARM, COOL, (t - 0.3) / 0.7);
  const doppler = 1 + 0.6 * (-u / d); // lado que vem na nossa direção (esquerda) brilha mais
  const intensity = (1 - t) ** 1.4 * smooth(0, 0.03, d - DISK_IN) * doppler * 2.1;
  return [color[0] * intensity, color[1] * intensity, color[2] * intensity];
}

type Detail = { zoom: number; orbit: boolean };

/** Nos tamanhos pequenos o buraco negro é ampliado e a órbita some (viraria ruído). */
export function detailFor(size: number): Detail {
  if (size <= 24) return { zoom: 1.35, orbit: false };
  if (size <= 48) return { zoom: 1.12, orbit: true };
  return { zoom: 1, orbit: true };
}

function sample(su: number, sv: number, detail: Detail): [number, number, number, number] {
  const sr = Math.hypot(su, sv);
  if (sr > BG_R) return [0, 0, 0, 0];
  // Buraco negro em coordenadas ampliadas; fundo, órbita e planeta nas da tela.
  const u = su / detail.zoom;
  const v = sv / detail.zoom;
  const r = Math.hypot(u, v);
  // Fundo: azul-noite com uma borda fria para se destacar em barras de tarefas escuras.
  let c: Vec3 = mix([0.05, 0.065, 0.15], [0.012, 0.016, 0.045], sr / BG_R);
  const rim = gauss(sr - (BG_R - 0.012), 0.012) * 0.55;
  c = [c[0] + 0.16 * rim, c[1] + 0.24 * rim, c[2] + 0.55 * rim];

  // Órbita (anel fino) e o disco de trás, atrás da sombra.
  const orbitD = Math.hypot(su, sv / ORBIT_TILT);
  const orbit = detail.orbit ? gauss(orbitD - ORBIT_A, 0.0055) * 0.5 : 0;
  const add = (e: Vec3, k = 1) => {
    c = [c[0] + e[0] * k, c[1] + e[1] * k, c[2] + e[2] * k];
  };
  if (sv < 0) add([0.3, 0.45, 0.9], orbit);
  // Imagem do disco de trás curvada pela lente: um halo em volta da sombra, mais forte em cima.
  if (r > SHADOW_R) {
    const top = 0.5 + 0.5 * Math.max(0, -v / r);
    add([1.0, 0.68, 0.32], gauss(r - SHADOW_R - 0.02, 0.022) * 1.5 * top);
  }
  if (v < 0) add(diskEmission(u, v));

  // Sombra e anel de fótons.
  if (r < SHADOW_R) c = [0, 0, 0];
  add([1.0, 0.86, 0.62], gauss(r - SHADOW_R, 0.005) * 1.6);

  // Metade da frente do disco e da órbita, por cima da sombra.
  if (v >= 0) add(diskEmission(u, v));
  if (sv >= 0) add([0.3, 0.45, 0.9], orbit);

  // Planeta na órbita, iluminado pelo disco (luz vindo da esquerda).
  const pu = ORBIT_A * Math.cos(PLANET_ANGLE);
  const pv = ORBIT_A * ORBIT_TILT * Math.sin(PLANET_ANGLE);
  const pr = Math.hypot(su - pu, sv - pv);
  if (detail.orbit && pr < PLANET_R) {
    const nx = (su - pu) / PLANET_R;
    const ny = (sv - pv) / PLANET_R;
    const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
    const lambert = Math.max(0, -0.85 * nx - 0.25 * ny + 0.46 * nz);
    const base: Vec3 = [0.2, 0.62, 1.0];
    c = [base[0] * (0.08 + 1.25 * lambert), base[1] * (0.08 + 1.25 * lambert), base[2] * (0.08 + 1.25 * lambert)];
  }
  return [c[0], c[1], c[2], 1];
}

/** RGBA 8 bits (não pré-multiplicado), linha a linha de cima para baixo. */
export function renderIcon(size: number, ss = 5): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  const n = ss * ss;
  const detail = detailFor(size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let j = 0; j < ss; j++) {
        for (let i = 0; i < ss; i++) {
          const s = sample((x + (i + 0.5) / ss) / size - 0.5, (y + (j + 0.5) / ss) / size - 0.5, detail);
          // tone mapping por amostra, depois média (cobertura antisserrilhada)
          r += (1 - Math.exp(-s[0] * EXPOSURE)) * s[3];
          g += (1 - Math.exp(-s[1] * EXPOSURE)) * s[3];
          b += (1 - Math.exp(-s[2] * EXPOSURE)) * s[3];
          a += s[3];
        }
      }
      const o = (y * size + x) * 4;
      const cov = a / n;
      out[o] = a ? Math.round(clamp01(r / a) * 255) : 0;
      out[o + 1] = a ? Math.round(clamp01(g / a) * 255) : 0;
      out[o + 2] = a ? Math.round(clamp01(b / a) * 255) : 0;
      out[o + 3] = Math.round(cov * 255);
    }
  }
  return out;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

export function encodePng(size: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bits por canal
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filtro "nenhum"
    Buffer.from(rgba.buffer, rgba.byteOffset + y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Bitmap de ícone (BITMAPINFOHEADER + BGRA de baixo para cima + máscara AND de 1 bit). */
function encodeDib(size: number, rgba: Uint8Array): Buffer {
  const maskStride = Math.ceil(size / 32) * 4;
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8); // cor + máscara
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(size * size * 4 + maskStride * size, 20);
  const pixels = Buffer.alloc(size * size * 4);
  const mask = Buffer.alloc(maskStride * size);
  for (let y = 0; y < size; y++) {
    const row = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const s = (y * size + x) * 4;
      const d = (row * size + x) * 4;
      pixels[d] = rgba[s + 2] as number;
      pixels[d + 1] = rgba[s + 1] as number;
      pixels[d + 2] = rgba[s] as number;
      pixels[d + 3] = rgba[s + 3] as number;
      if (rgba[s + 3] === 0) mask[row * maskStride + (x >> 3)]! |= 0x80 >> (x & 7);
    }
  }
  return Buffer.concat([header, pixels, mask]);
}

export function encodeIco(images: { size: number; rgba: Uint8Array }[]): Buffer {
  const datas = images.map(({ size, rgba }) => (size >= PNG_IN_ICO_MIN ? encodePng(size, rgba) : encodeDib(size, rgba)));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // tipo: ícone
  header.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  let offset = 6 + dir.length;
  images.forEach(({ size }, i) => {
    const e = i * 16;
    dir[e] = size >= 256 ? 0 : size; // 0 = 256
    dir[e + 1] = size >= 256 ? 0 : size;
    dir.writeUInt16LE(1, e + 4); // planos
    dir.writeUInt16LE(32, e + 6); // bits por pixel
    dir.writeUInt32LE(datas[i]!.length, e + 8);
    dir.writeUInt32LE(offset, e + 12);
    offset += datas[i]!.length;
  });
  return Buffer.concat([header, dir, ...datas]);
}

if (import.meta.main) {
  const root = path.resolve(import.meta.dirname, '..');
  const images = ICO_SIZES.map((size) => ({ size, rgba: renderIcon(size) }));
  const bySize = new Map(images.map((i) => [i.size, i.rgba]));
  mkdirSync(path.join(root, 'app'), { recursive: true });
  mkdirSync(path.join(root, 'src/web/public'), { recursive: true });
  const ico = encodeIco(images);
  writeFileSync(path.join(root, 'app/agentorbit.ico'), ico);
  writeFileSync(path.join(root, 'src/web/public/icone-32.png'), encodePng(32, bySize.get(32)!));
  writeFileSync(path.join(root, 'src/web/public/icone-256.png'), encodePng(256, bySize.get(256)!));
  console.log(`app/agentorbit.ico (${ICO_SIZES.join(', ')} px, ${(ico.length / 1024).toFixed(0)} KB)`);
  console.log('src/web/public/icone-32.png e icone-256.png');
}
