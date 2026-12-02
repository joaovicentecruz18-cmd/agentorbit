import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WireEvent } from '../hook/sanitize.mjs';
import { applyEvent } from '../src/core/ingest.ts';
import { drainSpool, listSpool, spoolStats } from '../src/core/spool.ts';
import { ev, row, tempDb, tempDir } from './helpers.ts';

let t: ReturnType<typeof tempDb>;
let spool: string;
beforeEach(() => {
  t = tempDb();
  spool = tempDir('agentorbit-spool-');
});
afterEach(() => t.cleanup());

function put(e: WireEvent | string, name?: string): string {
  const file = name ?? `${String(typeof e === 'string' ? 1 : e.ts).padStart(13, '0')}-${typeof e === 'string' ? 'x' : e.uid}.json`;
  writeFileSync(join(spool, file), typeof e === 'string' ? e : JSON.stringify(e));
  return file;
}
const count = (table: string) => row<{ n: number }>(t.db, `SELECT COUNT(*) AS n FROM ${table}`).n;

describe('drainSpool', () => {
  it('aplica em ordem de ts e apaga só os arquivos processados', () => {
    // gravados fora de ordem; nomes ordenam pelo ts
    put(ev('subagent_stop', { agentId: 'A1', agentType: 'Explore', ts: 3000 }));
    put(ev('subagent_start', { agentId: 'A1', agentType: 'Explore', ts: 1000 }));
    put(ev('tool_start', { tool: 'Read', agentId: 'A1', agentType: 'Explore', ts: 2000 }));
    writeFileSync(join(spool, '.tmp-em-escrita'), '{');
    const order: number[] = [];
    const res = drainSpool(t.db, spool, { onApplied: (r) => order.push(r.event.ts) });
    expect(res).toEqual({ applied: 3, duplicates: 0, invalid: 0 });
    expect(order).toEqual([1000, 2000, 3000]);
    expect(readdirSync(spool)).toEqual(['.tmp-em-escrita']); // tmp do hook não é tocado
    expect(row<{ status: string; tool_calls: number }>(t.db, 'SELECT status, tool_calls FROM tasks WHERE id = ?', 'A1')).toEqual({ status: 'completed', tool_calls: 1 });
  });

  it('dedupe: evento que já está no banco é apagado sem duplicar', () => {
    const e = ev('tool_start', { tool: 'Bash' });
    applyEvent(t.db, e); // chegou ao vivo e também foi para o spool
    put(e);
    expect(drainSpool(t.db, spool)).toEqual({ applied: 0, duplicates: 1, invalid: 0 });
    expect(count('events')).toBe(1);
    expect(listSpool(spool)).toEqual([]);
  });

  it('drenar duas vezes não duplica nada', () => {
    const e = ev('tool_start', { tool: 'Bash' });
    put(e);
    drainSpool(t.db, spool);
    put(e); // reenvio
    drainSpool(t.db, spool);
    expect(count('events')).toBe(1);
  });

  it('arquivo corrompido ou inválido é descartado e contado', () => {
    put('{ não é json', '0000000000001-a.json');
    put(JSON.stringify({ v: 1, kind: 'tool_start' }), '0000000000002-b.json');
    put(ev('prompt'));
    expect(drainSpool(t.db, spool)).toEqual({ applied: 1, duplicates: 0, invalid: 2 });
    expect(listSpool(spool)).toEqual([]);
  });

  it('se o lote falhar, nada é gravado e nenhum arquivo é apagado', () => {
    const a = ev('tool_start', { tool: 'Bash' });
    const b = ev('tool_start', { tool: 'Read' });
    put(a);
    put(b);
    const failing: typeof applyEvent = (db, input, now) => {
      if ((input as WireEvent).uid === b.uid) throw new Error('disco cheio');
      return applyEvent(db, input, now);
    };
    expect(() => drainSpool(t.db, spool, { apply: failing })).toThrow('disco cheio');
    expect(count('events')).toBe(0);
    expect(listSpool(spool)).toHaveLength(2);
    // depois que o problema passa, drena normalmente
    expect(drainSpool(t.db, spool).applied).toBe(2);
  });

  it('lotes: cada lote é confirmado e apagado antes do próximo', () => {
    for (let i = 0; i < 7; i++) put(ev('tool_start', { tool: 'Bash' }));
    expect(drainSpool(t.db, spool, { batchSize: 3 }).applied).toBe(7);
    expect(count('events')).toBe(7);
  });

  it('pasta inexistente = nada a fazer', () => {
    expect(drainSpool(t.db, join(spool, 'nao-existe'))).toEqual({ applied: 0, duplicates: 0, invalid: 0 });
    expect(spoolStats(join(spool, 'nao-existe'))).toEqual({ files: 0, bytes: 0 });
  });

  it('spoolStats conta só arquivos de evento', () => {
    put(ev('prompt'));
    writeFileSync(join(spool, 'outro.txt'), 'x');
    const s = spoolStats(spool);
    expect(s.files).toBe(1);
    expect(s.bytes).toBeGreaterThan(10);
  });
});
