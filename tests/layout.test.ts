import { describe, expect, it } from 'vitest';
import { fnv1a32 } from '../src/core/seed.ts';
import type { TaskView } from '../src/shared/protocol.ts';
import {
  BELT_HALF_WIDTH,
  BELT_MARGIN,
  BELT_PERIOD,
  BLACK_HOLE,
  GOLDEN_ANGLE,
  MAX_INCLINATION,
  MAX_MOONS,
  MAX_PLANET_RADIUS,
  MOON_SIZE,
  ORBIT_GAP,
  PLANET_KINDS,
  beltBody,
  beltBodyRadius,
  beltPosition,
  beltRadius,
  COMET_MARGIN,
  COMET_MAX_INCLINATION,
  COMET_SPREAD,
  DUST_GAP_SLOTS,
  FIRST_ORBIT,
  beltRotation,
  cometOrbit,
  dustGapRadii,
  dustGapStrengths,
  dustOuterRadius,
  gapSlotOf,
  moonOrbit,
  moonOrbitRadius,
  orbitPosition,
  orbitRadius,
  orbitalPeriod,
  planetExtent,
  planetParams,
  planetRadius,
  visibleMoons,
} from '../src/web/scene/layout.ts';

const agent = (name: string, slot: number, model: 'haiku' | 'sonnet' | 'opus' | 'fable' | null = 'sonnet') => ({
  seed: fnv1a32(name),
  orbitSlot: slot,
  model,
});

function task(id: string, startedAt: number): TaskView {
  return {
    id, sessionId: 'S', agent: 'a', project: 'p', description: null, model: null, status: 'running',
    startedAt, endedAt: null, durationMs: null, toolCalls: 0, lastEventAt: startedAt, lastTool: null, lastTarget: null,
  };
}

describe('planetParams', () => {
  it('é determinístico: mesmo agente → mesmo planeta', () => {
    expect(planetParams(agent('Explore', 2))).toEqual(planetParams(agent('Explore', 2)));
  });

  it('seeds diferentes geram planetas diferentes', () => {
    const names = ['Explore', 'general-purpose', 'backend', 'cena-3d', 'hud', 'verificador', 'Plan', 'claude'];
    const sigs = new Set(names.map((n) => JSON.stringify(planetParams(agent(n, 0)))));
    expect(sigs.size).toBe(names.length);
  });

  it('cobre os quatro tipos de planeta numa amostra grande', () => {
    const kinds = new Set<string>();
    for (let i = 0; i < 200; i++) kinds.add(planetParams(agent(`agente-${i}`, 0)).kind);
    expect([...kinds].sort()).toEqual([...PLANET_KINDS].sort());
  });

  it('tamanho vem do modelo: haiku < sonnet < opus; desconhecido = médio', () => {
    expect(planetRadius('haiku')).toBeLessThan(planetRadius('sonnet'));
    expect(planetRadius('sonnet')).toBeLessThan(planetRadius('opus'));
    expect(planetRadius(null)).toBe(planetRadius('sonnet'));
    expect(planetRadius('fable')).toBe(planetRadius('sonnet'));
    expect(planetParams(agent('x', 0, 'opus')).radius).toBe(MAX_PLANET_RADIUS);
  });

  it('o modelo muda o tamanho, mas não o tipo nem a órbita', () => {
    const a = planetParams(agent('Explore', 3, 'haiku'));
    const b = planetParams(agent('Explore', 3, 'opus'));
    expect(a.kind).toBe(b.kind);
    expect(a.orbitRadius).toBe(b.orbitRadius);
    expect(a.inclination).toBe(b.inclination);
    expect(a.radius).toBeLessThan(b.radius);
  });

  it('inclinação, anéis e rotação ficam nos limites', () => {
    for (let i = 0; i < 300; i++) {
      const p = planetParams(agent(`a${i}`, i % 12, (['haiku', 'sonnet', 'opus', null] as const)[i % 4]));
      expect(Math.abs(p.inclination)).toBeLessThanOrEqual(MAX_INCLINATION);
      expect(p.ringOuter).toBeLessThanOrEqual(planetExtent(p.radius));
      expect(p.ringInner).toBeGreaterThan(p.radius);
      expect(Math.abs(p.rotationPeriod)).toBeGreaterThanOrEqual(12);
      expect(p.noiseSeed).toBeGreaterThanOrEqual(0);
      expect(p.noiseSeed).toBeLessThan(1000);
    }
  });
});

describe('órbitas', () => {
  it('a posição de um planeta depende só do próprio slot e seed', () => {
    const before = planetParams(agent('backend', 4));
    for (let i = 0; i < 20; i++) planetParams(agent(`outro-${i}`, i));
    expect(planetParams(agent('backend', 4))).toEqual(before);
  });

  it('sistemas vizinhos nunca se tocam (pior caso: dois Opus com 8 luas)', () => {
    const ext = planetExtent(MAX_PLANET_RADIUS);
    for (let s = 0; s < 30; s++) {
      // círculos concêntricos: a distância mínima entre pontos é a diferença de raios
      expect(orbitRadius(s + 1) - orbitRadius(s)).toBeGreaterThan(2 * ext + 0.5);
    }
    expect(ORBIT_GAP).toBeGreaterThan(2 * ext);
  });

  it('a primeira órbita fica fora do disco de acreção', () => {
    expect(orbitRadius(0) - planetExtent(MAX_PLANET_RADIUS)).toBeGreaterThan(BLACK_HOLE.diskOuter + 2);
  });

  it('segue Kepler: período ∝ r^1.5', () => {
    expect(orbitalPeriod(orbitRadius(0) * 4) / orbitalPeriod(orbitRadius(0))).toBeCloseTo(8, 6);
  });

  it('orbitPosition fica no círculo e respeita a inclinação', () => {
    for (let k = 0; k < 64; k++) {
      const theta = (k / 64) * Math.PI * 2;
      const [x, y, z] = orbitPosition(20, 0.15, 1.1, theta);
      expect(Math.hypot(x, y, z)).toBeCloseTo(20, 9);
      expect(Math.abs(y)).toBeLessThanOrEqual(20 * Math.sin(0.15) + 1e-9);
    }
    const [, y0] = orbitPosition(20, 0, 2, 1.3);
    expect(y0).toBeCloseTo(0, 12);
  });
});

describe('luas', () => {
  it('órbitas das luas ficam fora do planeta e crescem com o índice', () => {
    for (const R of [0.5, 0.75, 1]) {
      expect(moonOrbitRadius(0, R)).toBeGreaterThan(R + MOON_SIZE);
      for (let i = 1; i < MAX_MOONS; i++) expect(moonOrbitRadius(i, R)).toBeGreaterThan(moonOrbitRadius(i - 1, R));
    }
  });

  it('moonOrbit é determinística pela seed da tarefa', () => {
    expect(moonOrbit(3, 0.75, fnv1a32('t1'))).toEqual(moonOrbit(3, 0.75, fnv1a32('t1')));
    expect(moonOrbit(3, 0.75, fnv1a32('t1')).radius).toBe(moonOrbitRadius(3, 0.75));
  });

  it('no máximo 8 visíveis; o excesso vira +N', () => {
    const running = Array.from({ length: 11 }, (_, i) => task(`t${i}`, 1000 + i));
    const { visible, overflow } = visibleMoons(running);
    expect(visible).toHaveLength(MAX_MOONS);
    expect(overflow).toBe(3);
    expect(visible.map((t) => t.id)).toEqual(['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7']);
  });

  it('as luas visíveis são estáveis: uma nova não tira uma antiga da tela', () => {
    const running = Array.from({ length: 8 }, (_, i) => task(`t${i}`, 1000 + i));
    const before = visibleMoons(running).visible.map((t) => t.id);
    const after = visibleMoons([task('nova', 5000), ...running]).visible.map((t) => t.id);
    expect(after).toEqual(before);
  });

  it('sem tarefas: nenhuma lua, sem +N', () => {
    expect(visibleMoons([])).toEqual({ visible: [], overflow: 0 });
  });
});

describe('cinturão externo', () => {
  const entry = (name: string, slot: number, model: 'haiku' | 'sonnet' | 'opus' | null = 'sonnet') => ({
    beltSlot: slot,
    seed: fnv1a32(name),
    model,
  });
  const pos = (slot: number, r: number, name = `agente-${slot}`) => beltPosition(beltBody(entry(name, slot)), r);

  it('raio do cinturão fica fora da última órbita, com folga para o maior planeta', () => {
    for (let s = 0; s < 64; s++) {
      const inner = beltRadius(s) - BELT_HALF_WIDTH;
      expect(inner).toBeGreaterThanOrEqual(orbitRadius(s) + planetExtent(MAX_PLANET_RADIUS) + BELT_MARGIN - 1e-9);
      expect(beltRadius(s + 1)).toBeGreaterThan(beltRadius(s));
    }
    expect(beltRadius(null) - BELT_HALF_WIDTH).toBeGreaterThan(BLACK_HOLE.diskOuter);
    expect(beltRadius(0)).toBeGreaterThan(beltRadius(null));
  });

  it('todo corpo, a qualquer distância 3D da origem, fica fora da última órbita', () => {
    for (const last of [null, 0, 4, 9, 63]) {
      const r = beltRadius(last);
      const lastR = last === null ? 0 : orbitRadius(last);
      for (let s = 0; s < 200; s++) {
        const [x, y, z] = pos(s, r);
        expect(Math.hypot(x, y, z)).toBeGreaterThan(lastR + planetExtent(MAX_PLANET_RADIUS));
      }
    }
  });

  it('posição estável: depende só do slot e da seed, não de outros corpos', () => {
    const a = pos(7, 80, 'revisor');
    for (let s = 0; s < 100; s++) pos(s, 80); // entram outros slots
    expect(pos(7, 80, 'revisor')).toEqual(a);
    expect(beltBody(entry('x', 3))).toEqual(beltBody(entry('x', 3)));
    // o raio só desloca o corpo radialmente: o ângulo e a altura não mudam
    const b = beltBody(entry('x', 3));
    expect(beltPosition(b, 50)[1]).toBe(beltPosition(b, 90)[1]);
  });

  it('ângulo = beltSlot × ângulo de ouro', () => {
    for (const s of [0, 1, 5, 40]) {
      const a = beltBody(entry('n', s)).angle;
      const want = (s * GOLDEN_ANGLE) % (Math.PI * 2);
      expect(a).toBeCloseTo(want, 9);
    }
  });

  it('corpos nunca se tocam (slots 0..199, qualquer raio, modelos misturados)', () => {
    const models = ['haiku', 'sonnet', 'opus', null] as const;
    for (const last of [null, 0, 9, 63]) {
      const r = beltRadius(last);
      const bodies = Array.from({ length: 200 }, (_, s) => {
        const b = beltBody(entry(`agente-${s}`, s, models[s % 4]));
        return { p: beltPosition(b, r), r: b.radius };
      });
      let worst = Infinity;
      for (let i = 0; i < bodies.length; i++) {
        for (let j = i + 1; j < bodies.length; j++) {
          const a = bodies[i]!;
          const b = bodies[j]!;
          const d = Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1], a.p[2] - b.p[2]);
          worst = Math.min(worst, d - (a.r + b.r));
        }
      }
      expect(worst).toBeGreaterThan(0.1);
    }
  });

  it('raio do corpo pelo modelo, menor que o do planeta', () => {
    expect(beltBodyRadius('haiku')).toBe(0.28);
    expect(beltBodyRadius('sonnet')).toBe(0.36);
    expect(beltBodyRadius('opus')).toBe(0.45);
    expect(beltBodyRadius(null)).toBe(0.36);
    expect(beltBodyRadius('fable')).toBe(0.36);
    for (const m of ['haiku', 'sonnet', 'opus', null] as const) expect(beltBodyRadius(m)).toBeLessThan(planetRadius(m));
  });

  it('gira rígido, ~10 min por volta', () => {
    expect(BELT_PERIOD).toBe(600);
    expect(beltRotation(0)).toBe(0);
    expect(beltRotation(BELT_PERIOD)).toBeCloseTo(Math.PI * 2, 12);
    expect(beltRotation(150)).toBeCloseTo(Math.PI / 2, 12);
  });
});

describe('poeira: lacunas e limite externo', () => {
  it('o raio da lacuna é o raio da órbita do slot', () => {
    expect(dustGapRadii([0, 2, 1])).toEqual([orbitRadius(0), orbitRadius(1), orbitRadius(2)]);
    expect(dustGapRadii([1, 1, 1])).toEqual([orbitRadius(1)]);
  });

  it('ignora slots inválidos ou além do limite do shader', () => {
    expect(dustGapRadii([-1, DUST_GAP_SLOTS, 1.5, 3])).toEqual([orbitRadius(3)]);
  });

  it('gapSlotOf inverte orbitRadius', () => {
    for (let k = 0; k < DUST_GAP_SLOTS; k++) expect(gapSlotOf(orbitRadius(k))).toBe(k);
  });

  it('a força da lacuna acompanha o fade de entrada do planeta, por slot', () => {
    const out = dustGapStrengths([
      { orbitRadius: orbitRadius(0), appear: 1 },
      { orbitRadius: orbitRadius(2), appear: 0.4 },
      { orbitRadius: orbitRadius(40), appear: 1 },
    ]);
    expect(out.length).toBe(DUST_GAP_SLOTS);
    expect(out[0]).toBe(1);
    expect(out[1]).toBe(0);
    expect(out[2]).toBeCloseTo(0.4, 6);
  });

  it('o limite externo é o cinturão quando há; senão a última órbita com folga', () => {
    expect(dustOuterRadius(2, 70)).toBe(70);
    expect(dustOuterRadius(2, null)).toBeGreaterThan(orbitRadius(2));
    expect(dustOuterRadius(null, null)).toBeGreaterThan(FIRST_ORBIT);
  });
});

describe('cometOrbit', () => {
  it('é determinístico pelo id da sessão', () => {
    expect(cometOrbit('sessao-1', 60)).toEqual(cometOrbit('sessao-1', 60));
    expect(cometOrbit('sessao-1', 60)).not.toEqual(cometOrbit('sessao-2', 60));
  });

  it('fica fora do sistema, com inclinação limitada e sentido ±1', () => {
    const seen = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const o = cometOrbit(`s${i}`, 60);
      expect(o.radius).toBeGreaterThanOrEqual(60 + COMET_MARGIN);
      expect(o.radius).toBeLessThan(60 + COMET_MARGIN + COMET_SPREAD);
      expect(Math.abs(o.inclination)).toBeLessThanOrEqual(COMET_MAX_INCLINATION);
      expect(o.node).toBeGreaterThanOrEqual(0);
      expect(o.node).toBeLessThan(Math.PI * 2);
      seen.add(o.direction);
    }
    expect([...seen].sort()).toEqual([-1, 1]);
  });

  it('o raio acompanha a borda do sistema, sem mudar o resto', () => {
    const a = cometOrbit('x', 40);
    const b = cometOrbit('x', 80);
    expect(b.radius - a.radius).toBeCloseTo(40, 9);
    expect({ ...b, radius: 0 }).toEqual({ ...a, radius: 0 });
  });
});

import {
  SKILL_ARC,
  SKILL_ARC_MAX,
  skillArcCenterX,
  skillArcIndex,
  skillArcLanes,
  skillArcMaxX,
  skillLaneSpans,
  skillLocalPosition,
  skillOverviewFit,
  skillRecency,
} from '../src/web/scene/layout.ts';

describe('arco de skills', () => {
  it('o slot 0 fica no meio e os seguintes se alternam sem repetir lugar', () => {
    expect(skillArcIndex(0)).toEqual({ lane: 0, m: 0 });
    expect(skillArcIndex(1)).toEqual({ lane: 0, m: 1 });
    expect(skillArcIndex(2)).toEqual({ lane: 0, m: -1 });
    const seen = new Set<string>();
    for (let s = 0; s < SKILL_ARC_MAX; s++) {
      const k = skillArcIndex(s);
      expect(k).not.toBeNull();
      seen.add(`${k?.lane}:${k?.m}`);
    }
    expect(seen.size).toBe(SKILL_ARC_MAX);
    expect(skillArcIndex(SKILL_ARC_MAX)).toBeNull();
    expect(skillArcIndex(-1)).toBeNull();
  });

  it('o lugar depende só do slot e os nós ficam num plano z = 0 sobre o círculo da faixa', () => {
    for (const s of [0, 1, 2, 16, 17, 60]) {
      const p = skillLocalPosition(s);
      expect(p).toEqual(skillLocalPosition(s));
      const k = skillArcIndex(s) as { lane: number };
      expect(p?.[2]).toBe(0);
      expect(Math.hypot(p?.[0] ?? 0, p?.[1] ?? 0)).toBeCloseTo(SKILL_ARC.radius + k.lane * SKILL_ARC.laneGap, 9);
    }
    expect(skillLocalPosition(SKILL_ARC_MAX)).toBeNull();
  });

  it('nós vizinhos na mesma faixa não se sobrepõem', () => {
    const a = skillLocalPosition(1) as number[];
    const b = skillLocalPosition(3) as number[];
    expect(Math.hypot((a[0] ?? 0) - (b[0] ?? 0), (a[1] ?? 0) - (b[1] ?? 0))).toBeGreaterThan(3);
  });

  it('faixas: 0 sem skills, uma a cada SKILL_ARC.cap, máximo SKILL_ARC.maxLanes', () => {
    expect(skillArcLanes(0)).toBe(0);
    expect(skillArcLanes(1)).toBe(1);
    expect(skillArcLanes(SKILL_ARC.cap)).toBe(1);
    expect(skillArcLanes(SKILL_ARC.cap + 1)).toBe(2);
    expect(skillArcLanes(10_000)).toBe(SKILL_ARC.maxLanes);
    expect(skillLaneSpans(3)).toEqual([{ lane: 0, min: -1, max: 1 }]);
    expect(skillLaneSpans(0)).toEqual([]);
  });

  it('o arco fica além da borda do sistema (nenhum nó invade o cinturão)', () => {
    for (const outer of [15, 40, 80]) {
      const cx = skillArcCenterX(outer);
      let minX = Infinity;
      for (let s = 0; s < SKILL_ARC_MAX; s++) minX = Math.min(minX, cx + (skillLocalPosition(s)?.[0] ?? 0));
      expect(minX).toBeGreaterThanOrEqual(outer + SKILL_ARC.margin - 1e-9);
      expect(skillArcMaxX(outer, 1)).toBeGreaterThan(outer + SKILL_ARC.margin);
    }
  });

  it('enquadramento: cabe na faixa livre e não aproxima além do mínimo', () => {
    const base = { maxR: 50, arcMaxX: 64, viewportW: 1600, tanV: Math.tan((50 * Math.PI) / 360), aspect: 16 / 9, leftPx: 310, rightPx: 330, labelPx: 120 };
    const fit = skillOverviewFit({ ...base, minDist: 10 });
    const ppu = 800 / (fit.dist * base.tanV * base.aspect);
    const leftPx = 800 - (fit.targetX + base.maxR * 1.08) * ppu;
    const rightPx = 800 + (base.arcMaxX - fit.targetX) * ppu + base.labelPx;
    expect(leftPx).toBeGreaterThanOrEqual(310 - 1e-6);
    expect(rightPx).toBeLessThanOrEqual(1600 - 330 + 1e-6);
    // distância mínima maior vence (conteúdo mais estreito e centrado na faixa)
    expect(skillOverviewFit({ ...base, minDist: 1e4 }).dist).toBe(1e4);
  });

  it('recência: 1 agora, decai e nunca cai abaixo de 0.3; nunca usada = 0', () => {
    expect(skillRecency(null, 1000)).toBe(0);
    expect(skillRecency(1000, 1000)).toBeCloseTo(1, 9);
    expect(skillRecency(0, 25 * 60_000)).toBeCloseTo(0.65, 9);
    expect(skillRecency(0, 1e12)).toBeGreaterThanOrEqual(0.3);
  });
});
