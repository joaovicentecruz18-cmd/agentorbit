import { describe, expect, it } from 'vitest';
import { AutoQuality, QUALITY_LEVELS, QUALITY_PRESETS, type QualityLevel } from '../src/web/scene/quality.ts';

/** Alimenta quadros a um FPS constante; devolve as mudanças de nível com o instante. */
function run(aq: AutoQuality, fps: number, fromMs: number, toMs: number): Array<{ at: number; level: QualityLevel }> {
  const changes: Array<{ at: number; level: QualityLevel }> = [];
  const frame = 1000 / fps;
  for (let t = fromMs + frame; t <= toMs; t += frame) {
    const level = aq.sample(frame, t);
    if (level) changes.push({ at: t, level });
  }
  return changes;
}

describe('presets de qualidade', () => {
  it('cada nível custa menos que o de cima', () => {
    const [baixa, media, alta] = QUALITY_LEVELS.map((l) => QUALITY_PRESETS[l]);
    for (const [lo, hi] of [[baixa, media], [media, alta]] as const) {
      expect(lo!.lensSteps).toBeLessThan(hi!.lensSteps);
      expect(lo!.lensScale).toBeLessThan(hi!.lensScale);
      expect(lo!.starCount).toBeLessThan(hi!.starCount);
      expect(lo!.maxPixelRatio).toBeLessThan(hi!.maxPixelRatio);
      expect(lo!.noiseOctaves).toBeLessThan(hi!.noiseOctaves);
    }
    expect(baixa!.bloom).toBe(false);
    // o halo do disco soma trabalho em cada passo da lente: fica de fora na baixa
    expect(baixa!.diskHaze).toBe(false);
    expect(alta!.diskHaze).toBe(true);
  });
});

describe('AutoQuality', () => {
  it('a 60 FPS fica em alta', () => {
    const aq = new AutoQuality('alta');
    expect(run(aq, 60, 0, 120_000)).toEqual([]);
    expect(aq.level).toBe('alta');
  });

  it('abaixo de 50 FPS sustentado desce um nível por vez até baixa', () => {
    const aq = new AutoQuality('alta');
    const changes = run(aq, 40, 0, 20_000);
    expect(changes.map((c) => c.level)).toEqual(['media', 'baixa']);
    expect(changes[0]!.at).toBeGreaterThan(2500);
    expect(changes[0]!.at).toBeLessThan(3500);
    // respeita o intervalo mínimo entre mudanças
    expect(changes[1]!.at - changes[0]!.at).toBeGreaterThanOrEqual(5000);
    expect(aq.level).toBe('baixa');
  });

  it('um quadro lento isolado não derruba a qualidade', () => {
    const aq = new AutoQuality('alta');
    let t = 0;
    for (let i = 0; i < 600; i++) {
      t += i === 300 ? 250 : 1000 / 60;
      expect(aq.sample(i === 300 ? 250 : 1000 / 60, t)).toBeNull();
    }
    expect(aq.level).toBe('alta');
  });

  it('histerese: não volta ao nível que falhou antes de retryMs', () => {
    const aq = new AutoQuality('alta');
    const down = run(aq, 40, 0, 4000);
    expect(down.map((c) => c.level)).toEqual(['media']);
    const failedAt = down[0]!.at;
    // FPS volta a 60: dentro de 60 s do erro continua em media
    expect(run(aq, 60, 4000, failedAt + 59_000)).toEqual([]);
    expect(aq.level).toBe('media');
    // depois de retryMs pode tentar de novo
    const up = run(aq, 60, failedAt + 59_000, failedAt + 80_000);
    expect(up.map((c) => c.level)).toEqual(['alta']);
  });

  it('nível que nunca falhou sobe depois da janela de subida', () => {
    const aq = new AutoQuality('alta', { retryMs: 0 });
    run(aq, 40, 0, 4000); // → media
    const up = run(aq, 60, 4000, 40_000);
    expect(up.map((c) => c.level)).toEqual(['alta']);
  });

  it('nunca passa do máximo pedido', () => {
    const aq = new AutoQuality('media');
    expect(aq.level).toBe('media');
    expect(run(aq, 60, 0, 120_000)).toEqual([]);
    expect(aq.level).toBe('media');
  });

  it('ignora amostras inválidas e reset limpa a janela', () => {
    const aq = new AutoQuality('alta');
    expect(aq.sample(Number.NaN, 10)).toBeNull();
    expect(aq.sample(-5, 20)).toBeNull();
    expect(aq.sample(Infinity, 30)).toBeNull();
    run(aq, 40, 0, 2000);
    aq.reset(2000);
    // depois do reset a janela recomeça: 2 s a 40 FPS não bastam
    expect(run(aq, 40, 2000, 4000)).toEqual([]);
    expect(aq.level).toBe('alta');
  });
});
