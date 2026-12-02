// Abertura do SQLite (node:sqlite, embutido no Node 24) com WAL e migrações.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from './migrations.ts';

export type Db = DatabaseSync;

export function openDb(file: string, migrations: readonly string[] = MIGRATIONS): Db {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  migrate(db, migrations);
  return db;
}

export function schemaVersion(db: Db): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  return row?.user_version ?? 0;
}

export function migrate(db: Db, migrations: readonly string[] = MIGRATIONS): void {
  const current = schemaVersion(db);
  if (current > migrations.length) {
    throw new Error(`Banco na versão ${current}, mais nova que este código (${migrations.length}). Atualize o AgentOrbit.`);
  }
  for (let v = current; v < migrations.length; v++) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(migrations[v] as string);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

/** Transação aninhável (SAVEPOINT). Desfaz tudo se fn lançar. */
export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('SAVEPOINT ao_tx');
  try {
    const result = fn();
    db.exec('RELEASE ao_tx');
    return result;
  } catch (err) {
    db.exec('ROLLBACK TO ao_tx');
    db.exec('RELEASE ao_tx');
    throw err;
  }
}
