// Níveis de qualidade e modo automático com histerese (FPS < 50 → reduz).
// Puro: testado em tests/quality.test.ts.

export type QualityLevel = 'alta' | 'media' | 'baixa';
export type QualityMode = QualityLevel | 'auto';
export const QUALITY_LEVELS: readonly QualityLevel[] = ['baixa', 'media', 'alta'];

export type QualitySettings = {
  level: QualityLevel;
  /** Limite do devicePixelRatio. */
  maxPixelRatio: number;
  /** Escala de resolução do passe do buraco negro (lente). */
  lensScale: number;
  /** Passos do ray marching da lente. */
  lensSteps: number;
  bloom: boolean;
  bloomStrength: number;
  starCount: number;
  /** Oitavas de ruído (disco, nebulosa, superfícies). */
  noiseOctaves: number;
  nebula: boolean;
  /** Poeira em anéis: 0 simples (só anéis), 1 média, 2 completa (granulado e brilho). */
  dustDetail: 0 | 1 | 2;
  /** Rastro horizontal anamórfico: 0 desligado; senão a intensidade (1 = alta). */
  streak: number;
  /** Anel de fótons extra na lente. */
  photonRing: boolean;
  /** Halo de gás acima e abaixo do disco (espessura), integrado a cada passo da lente. */
  diskHaze: boolean;
};

export const QUALITY_PRESETS: Readonly<Record<QualityLevel, QualitySettings>> = {
  alta: { level: 'alta', maxPixelRatio: 2, lensScale: 1, lensSteps: 160, bloom: true, bloomStrength: 0.6, starCount: 9000, noiseOctaves: 5, nebula: true, dustDetail: 2, streak: 26, photonRing: true, diskHaze: true },
  media: { level: 'media', maxPixelRatio: 1.5, lensScale: 0.75, lensSteps: 100, bloom: true, bloomStrength: 0.45, starCount: 6000, noiseOctaves: 4, nebula: true, dustDetail: 1, streak: 15, photonRing: true, diskHaze: true },
  baixa: { level: 'baixa', maxPixelRatio: 1, lensScale: 0.5, lensSteps: 60, bloom: false, bloomStrength: 0, starCount: 3000, noiseOctaves: 3, nebula: false, dustDetail: 0, streak: 0, photonRing: false, diskHaze: false },
};

export type AutoQualityOptions = {
  /** Abaixo disso (média da janela), desce um nível. */
  lowFps: number;
  /** Acima disso, pode subir. Fica abaixo de 60 porque o rAF limita a 60 Hz em monitores comuns. */
  highFps: number;
  /** Janela para descer (ms). */
  downWindowMs: number;
  /** Janela para subir (ms). */
  upWindowMs: number;
  /** Intervalo mínimo entre mudanças (ms). */
  cooldownMs: number;
  /** Depois de descer de um nível, esperar isso antes de tentar voltar a ele (ms). */
  retryMs: number;
};

export const AUTO_DEFAULTS: AutoQualityOptions = {
  lowFps: 50,
  highFps: 57,
  downWindowMs: 3000,
  upWindowMs: 15000,
  cooldownMs: 5000,
  retryMs: 60000,
};

/**
 * Ajuste automático: desce quando a média de FPS fica abaixo de lowFps por
 * downWindowMs; sobe quando fica acima de highFps por upWindowMs. Não volta a
 * um nível que falhou antes de retryMs (evita oscilar).
 */
export class AutoQuality {
  level: QualityLevel;
  readonly max: QualityLevel;
  private readonly opts: AutoQualityOptions;
  private samples: Array<{ at: number; ms: number }> = [];
  private lastChange = -Infinity;
  private failedAt = new Map<QualityLevel, number>();

  constructor(max: QualityLevel = 'alta', opts: Partial<AutoQualityOptions> = {}) {
    this.max = max;
    this.level = max;
    this.opts = { ...AUTO_DEFAULTS, ...opts };
  }

  /** Registra um quadro (duração em ms). Devolve o novo nível quando muda; senão null. */
  sample(frameMs: number, now: number): QualityLevel | null {
    if (!(frameMs > 0) || !Number.isFinite(frameMs)) return null;
    this.samples.push({ at: now, ms: frameMs });
    const keep = Math.max(this.opts.downWindowMs, this.opts.upWindowMs);
    while (this.samples.length && (this.samples[0] as { at: number }).at < now - keep) this.samples.shift();
    if (now - this.lastChange < this.opts.cooldownMs) return null;

    const idx = QUALITY_LEVELS.indexOf(this.level);
    const down = this.fps(now, this.opts.downWindowMs);
    if (idx > 0 && down !== null && down < this.opts.lowFps) {
      this.failedAt.set(this.level, now);
      return this.change(QUALITY_LEVELS[idx - 1] as QualityLevel, now);
    }
    const up = this.fps(now, this.opts.upWindowMs);
    if (idx < QUALITY_LEVELS.indexOf(this.max) && up !== null && up > this.opts.highFps) {
      const next = QUALITY_LEVELS[idx + 1] as QualityLevel;
      const failed = this.failedAt.get(next);
      if (failed !== undefined && now - failed < this.opts.retryMs) return null;
      return this.change(next, now);
    }
    return null;
  }

  /** Esquece as amostras (ex.: depois de pausar ou de a aba ficar oculta). */
  reset(now: number): void {
    this.samples = [];
    this.lastChange = now;
  }

  /** FPS médio na janela, ou null se a janela ainda não está cheia. */
  private fps(now: number, windowMs: number): number | null {
    const first = this.samples[0];
    if (!first || now - first.at < windowMs * 0.95) return null;
    let total = 0;
    let n = 0;
    for (const s of this.samples) {
      if (s.at >= now - windowMs) {
        total += s.ms;
        n++;
      }
    }
    return n === 0 ? null : 1000 / (total / n);
  }

  private change(level: QualityLevel, now: number): QualityLevel {
    this.level = level;
    this.samples = [];
    this.lastChange = now;
    return level;
  }
}
