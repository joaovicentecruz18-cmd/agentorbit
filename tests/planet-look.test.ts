import { existsSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fnv1a32 } from '../src/core/seed.ts';
import { planetParams } from '../src/web/scene/layout.ts';
import {
  PLANET_KINDS,
  PLANET_VARIANTS,
  RING_CHANCE,
  VARIANT_ID,
  VARIANT_LABEL,
  hsl,
  pickVariant,
  planetLook,
  type PlanetVariant,
} from '../src/web/scene/planet-look.ts';

const ALL: PlanetVariant[] = PLANET_KINDS.flatMap((k) => [...PLANET_VARIANTS[k]]);

describe('hsl', () => {
  it('converte as cores primárias e os extremos', () => {
    expect(hsl(0, 1, 0.5)).toBe(0xff0000);
    expect(hsl(120, 1, 0.5)).toBe(0x00ff00);
    expect(hsl(240, 1, 0.5)).toBe(0x0000ff);
    expect(hsl(0, 0, 1)).toBe(0xffffff);
    expect(hsl(77, 0.4, 0)).toBe(0x000000);
  });

  it('dá a volta no matiz e limita s e l', () => {
    expect(hsl(-120, 1, 0.5)).toBe(hsl(240, 1, 0.5));
    expect(hsl(480, 1, 0.5)).toBe(hsl(120, 1, 0.5));
    expect(hsl(30, 2, 0.5)).toBe(hsl(30, 1, 0.5));
    expect(hsl(30, 0.5, -1)).toBe(0);
  });
});

describe('variantes', () => {
  it('ids 0..10 sem repetição, na ordem da lista (o shader compara por faixa)', () => {
    expect(ALL.map((v) => VARIANT_ID[v])).toEqual(ALL.map((_, i) => i));
    for (const v of ALL) {
      expect(VARIANT_LABEL[v].length).toBeGreaterThan(0);
      expect(RING_CHANCE[v]).toBeGreaterThan(0);
      expect(RING_CHANCE[v]).toBeLessThan(1);
    }
  });

  it('pickVariant cobre a lista toda do tipo, inclusive nas bordas do sorteio', () => {
    for (const kind of PLANET_KINDS) {
      const list = PLANET_VARIANTS[kind];
      expect(pickVariant(kind, 0)).toBe(list[0]);
      expect(pickVariant(kind, 0.999999)).toBe(list[list.length - 1]);
      expect(pickVariant(kind, 1)).toBe(list[list.length - 1]);
      const seen = new Set(Array.from({ length: 100 }, (_, i) => pickVariant(kind, i / 100)));
      expect(seen.size).toBe(list.length);
    }
  });

  it('planetParams alcança as 11 variantes e cada uma pertence ao próprio tipo', () => {
    const seen = new Set<PlanetVariant>();
    for (let i = 0; i < 600; i++) {
      const p = planetParams({ seed: fnv1a32(`agente-${i}`), orbitSlot: i % 10, model: 'sonnet' });
      expect(PLANET_VARIANTS[p.kind]).toContain(p.variant);
      seen.add(p.variant);
    }
    expect([...seen].sort()).toEqual([...ALL].sort());
  });

  it('anéis aparecem mais nos gigantes do que nos rochosos', () => {
    expect(RING_CHANCE.joviano).toBeGreaterThan(RING_CHANCE.terrestre);
    expect(RING_CHANCE.netuniano).toBeGreaterThan(RING_CHANCE.crateras);
  });
});

describe('planetLook', () => {
  it('é determinístico pela seed de aparência', () => {
    for (const v of ALL) expect(planetLook(v, 1234)).toEqual(planetLook(v, 1234));
  });

  it('seeds diferentes dão aparências diferentes dentro da mesma variante', () => {
    for (const v of ALL) {
      const sigs = new Set(Array.from({ length: 20 }, (_, i) => JSON.stringify(planetLook(v, 1000 + i * 7919).palette)));
      expect(sigs.size).toBeGreaterThanOrEqual(18);
    }
  });

  it('valores dentro dos limites que o shader espera', () => {
    const hex = (n: number) => Number.isInteger(n) && n >= 0 && n <= 0xffffff;
    for (const v of ALL) {
      for (let s = 0; s < 200; s++) {
        const L = planetLook(v, s * 2654435761 >>> 0);
        expect(L.variant).toBe(v);
        expect(L.palette).toHaveLength(4);
        for (const c of [...L.palette, L.atmosphere, L.sunset, L.ringColor, L.ringColor2]) expect(hex(c)).toBe(true);
        for (const x of [...L.surface, ...L.surface2]) expect(Number.isFinite(x)).toBe(true);
        expect(L.surface).toHaveLength(4);
        expect(L.surface2).toHaveLength(4);
        expect(L.atmosphereStrength).toBeGreaterThanOrEqual(0);
        expect(L.atmosphereStrength).toBeLessThanOrEqual(1);
        expect(L.atmosphereHeight).toBeGreaterThanOrEqual(0);
        expect(L.atmosphereHeight).toBeLessThanOrEqual(0.1);
        expect([0, 1]).toContain(L.ringStyle);
        expect(L.ringSeed).toBeGreaterThanOrEqual(0);
        expect(L.ringSeed).toBeLessThan(100);
      }
    }
  });

  it('sem ar: corpos de crateras não têm atmosfera', () => {
    for (let s = 0; s < 50; s++) expect(planetLook('crateras', s).atmosphereHeight).toBe(0);
  });
});

describe('shaders em sincronia com o cinturão', () => {
  const read = (p: string) => readFileSync(new URL(`../src/web/scene/${p}`, import.meta.url), 'utf8');
  const frag = read('shaders/planet.frag.glsl');
  const beltVert = read('shaders/belt.vert.glsl');
  const belt = read('belt.ts');
  const decls = [...belt.matchAll(/'uniform (vec\d|float) (u\w+);'/g)];

  it('cada uniform por corpo que o cinturão troca existe no planet.frag e chega como varying', () => {
    expect(decls.length).toBe(8);
    for (const [line, type, name] of decls) {
      expect(frag).toContain(line.slice(1, -1));
      expect(beltVert).toMatch(new RegExp(`varying ${type} ${name};`));
    }
  });

  it('nenhuma palavra reservada do GLSL usada como nome de variável', () => {
    const reserved = ['active', 'input', 'output', 'filter', 'sample', 'common', 'partition', 'noinline', 'public', 'static', 'extern', 'external', 'interface', 'long', 'short', 'half', 'fixed', 'unsigned', 'superp', 'namespace', 'using', 'cast', 'sizeof', 'union', 'enum', 'typedef', 'template', 'this', 'packed', 'goto', 'inline', 'class', 'asm', 'volatile'];
    for (const f of ['planet.frag.glsl', 'noise.glsl', 'ringprofile.glsl', 'ring.frag.glsl', 'moon.frag.glsl', 'atmosphere.frag.glsl', 'blackhole.lens.frag.glsl', 'sky.pano.frag.glsl']) {
      const src = read(`shaders/${f}`);
      for (const w of reserved) expect(src, `${f}: ${w}`).not.toMatch(new RegExp(`\\b(bool|float|int|vec[234]|mat[234])\\s+${w}\\b`));
    }
  });
});

describe('céu do Blender', () => {
  it('a panorâmica existe e o shader lê com a convenção medida (atan(x, -z))', () => {
    const url = new URL('../src/web/public/ceu.webp', import.meta.url);
    expect(existsSync(url)).toBe(true);
    expect(statSync(url).size).toBeGreaterThan(50_000);
    const pano = readFileSync(new URL('../src/web/scene/shaders/sky.pano.frag.glsl', import.meta.url), 'utf8');
    expect(pano).toContain('atan(d.x, -d.z)');
    const script = readFileSync(new URL('../scripts/blender/ceu.py', import.meta.url), 'utf8');
    expect(script).toContain('atan(d.x, -d.z)');
  });
});
