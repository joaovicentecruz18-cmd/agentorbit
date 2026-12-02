// Drenagem do spool (~/.agentorbit/spool): eventos gravados pelo hook com o
// servidor fora do ar. Ordem pelo nome (<ts>-<uid>.json), grava em lote numa
// transação e só apaga os arquivos depois do commit. Reenvio é seguro: o
// event_uid UNIQUE descarta duplicatas.
import { readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { transaction, type Db } from './db.ts';
import { applyEvent, type ApplyResult } from './ingest.ts';
import { applyStrict } from './strict.ts';

export const SPOOL_FILE = /^\d{13}-[A-Za-z0-9_.:-]+\.json$/;

export type DrainResult = { applied: number; duplicates: number; invalid: number };

export type DrainOptions = {
  batchSize?: number;
  now?: () => number;
  /** Chamado para cada evento novo (para o stream ao vivo). */
  onApplied?: (result: ApplyResult) => void;
  /** Só para testes: substitui applyEvent. */
  apply?: typeof applyEvent;
  /** Consultado a cada drenagem: se verdadeiro, descarta target/description antes de gravar. */
  strict?: () => boolean;
};

export function listSpool(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => SPOOL_FILE.test(name)).sort();
  } catch {
    return [];
  }
}

export function spoolStats(dir: string): { files: number; bytes: number } {
  let bytes = 0;
  const files = listSpool(dir);
  for (const name of files) {
    try {
      bytes += statSync(join(dir, name)).size;
    } catch {
      // apagado no meio da contagem
    }
  }
  return { files: files.length, bytes };
}

export function drainSpool(db: Db, dir: string, opts: DrainOptions = {}): DrainResult {
  const batchSize = opts.batchSize ?? 500;
  const apply = opts.apply ?? applyEvent;
  const now = opts.now ?? Date.now;
  const strict = opts.strict?.() ?? false;
  const result: DrainResult = { applied: 0, duplicates: 0, invalid: 0 };
  const files = listSpool(dir);

  for (let i = 0; i < files.length; i += batchSize) {
    const batch = files.slice(i, i + batchSize);
    const applied: ApplyResult[] = [];
    const done: string[] = [];
    transaction(db, () => {
      for (const name of batch) {
        let payload: unknown;
        try {
          payload = JSON.parse(readFileSync(join(dir, name), 'utf8'));
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue; // outro processo já drenou
          payload = null; // corrompido: descartado
        }
        const res = payload === null ? null : apply(db, strict ? applyStrict(payload) : payload, now());
        if (!res) result.invalid++;
        else if (res.duplicate) result.duplicates++;
        else {
          result.applied++;
          applied.push(res);
        }
        done.push(name);
      }
    });
    // Commit feito: agora sim apaga.
    for (const name of done) {
      try {
        unlinkSync(join(dir, name));
      } catch {
        // já apagado
      }
    }
    if (opts.onApplied) for (const res of applied) opts.onApplied(res);
  }
  return result;
}
