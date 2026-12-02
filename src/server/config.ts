// Configuração do servidor: padrões mesclados com ~/.agentorbit/config.json.
// Valor inválido cai no padrão; arquivo ausente ou corrompido nunca lança.
import { readFileSync } from 'node:fs';
import { DEFAULT_PORT } from '../shared/protocol.ts';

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
  idleAfterMs: { min: 1_000, max: 86_400_000 },
  errorFlashMs: { min: 0, max: 600_000 },
  staleTaskMs: { min: 60_000, max: 7 * 86_400_000 },
  maxMoonsPerPlanet: { min: 1, max: 64 },
};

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
