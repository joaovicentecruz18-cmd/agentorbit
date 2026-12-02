// Configuração do servidor: padrões mesclados com ~/.agentorbit/config.json.
// Valor inválido cai no padrão; arquivo ausente ou corrompido nunca lança.
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_PORT, IDLE_AFTER_LIMITS, type ConfigPatch } from '../shared/protocol.ts';

export type Config = {
  port: number;
  /** Modo estrito: o servidor descarta alvo e descrição de todo evento. */
  strict: boolean;
  idleAfterMs: number;
  errorFlashMs: number;
  staleTaskMs: number;
  maxMoonsPerPlanet: number;
};

export const DEFAULT_CONFIG: Readonly<Config> = Object.freeze({
  port: DEFAULT_PORT,
  strict: false,
  idleAfterMs: 30_000,
  errorFlashMs: 4_000,
  staleTaskMs: 3_600_000,
  maxMoonsPerPlanet: 8,
});

type Limit = { min: number; max: number };
const LIMITS: Record<Exclude<keyof Config, 'strict'>, Limit> = {
  port: { min: 1, max: 65535 },
  idleAfterMs: IDLE_AFTER_LIMITS, // mesma fonte do POST /api/config
  errorFlashMs: { min: 0, max: 600_000 },
  staleTaskMs: { min: 60_000, max: 7 * 86_400_000 },
  maxMoonsPerPlanet: { min: 1, max: 64 },
};

/** Valida o corpo do POST /api/config; null = inválido (chave extra, tipo errado, fora do limite, vazio). */
export function parseConfigPatch(body: unknown): ConfigPatch | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const obj = body as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length === 0 || keys.some((k) => k !== 'strict' && k !== 'idleAfterMs')) return null;
  const patch: ConfigPatch = {};
  if ('strict' in obj) {
    if (typeof obj.strict !== 'boolean') return null;
    patch.strict = obj.strict;
  }
  if ('idleAfterMs' in obj) {
    const v = obj.idleAfterMs;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < IDLE_AFTER_LIMITS.min || v > IDLE_AFTER_LIMITS.max) return null;
    patch.idleAfterMs = v;
  }
  return patch;
}

/**
 * Mescla só as chaves do patch no arquivo (preserva as demais, ex.: port) e grava
 * de forma atômica (tmp + rename). Arquivo ausente: cria. Arquivo corrompido (não é
 * objeto JSON): lança sem tocar nele.
 */
export function persistConfigPatch(file: string, patch: ConfigPatch): void {
  let current: Record<string, unknown> = {};
  let text: string | undefined;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (text !== undefined) {
    const raw: unknown = JSON.parse(text); // lança se corrompido
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('config.json não é um objeto');
    current = raw as Record<string, unknown>;
  }
  const merged = { ...current, ...patch };
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(merged, null, 2) + '\n');
    renameSync(tmp, file);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // nada a limpar
    }
    throw err;
  }
}

export function loadConfig(file: string): Config {
  const cfg: Config = { ...DEFAULT_CONFIG };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return cfg;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return cfg;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.strict === 'boolean') cfg.strict = obj.strict;
  for (const key of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
    const v = obj[key];
    const { min, max } = LIMITS[key];
    if (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max) cfg[key] = v;
  }
  return cfg;
}
