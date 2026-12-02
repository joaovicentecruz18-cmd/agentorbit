// Utilitários de teste: banco temporário e fábrica de eventos já no formato do fio.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WireEvent } from '../hook/sanitize.mjs';
import { openDb, type Db } from '../src/core/db.ts';

export function tempDir(prefix = 'agentorbit-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function tempDb(): { db: Db; dir: string; file: string; cleanup: () => void } {
  const dir = tempDir();
  const file = join(dir, 'test.db');
  const db = openDb(file);
  return {
    db,
    dir,
    file,
    cleanup: () => {
      if (db.isOpen) db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

let counter = 0;

/** Cria um WireEvent válido. ts padrão crescente. */
export function ev(kind: WireEvent['kind'], fields: Partial<WireEvent> = {}): WireEvent {
  counter++;
  return { v: 1, uid: `uid-${counter}-${Math.random().toString(36).slice(2)}`, ts: 1_000_000 + counter * 10, kind, session: 'S1', project: 'proj', ...fields };
}

export function row<T>(db: Db, sql: string, ...params: (string | number | null)[]): T {
  return db.prepare(sql).get(...params) as T;
}

export function rows<T>(db: Db, sql: string, ...params: (string | number | null)[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}
