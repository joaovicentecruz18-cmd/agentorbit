// Abertura do SQLite (node:sqlite, embutido no Node 24) com WAL e migrações.
import { existsSync, mkdirSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from './migrations.ts';

export type Db = DatabaseSync;

export function openDb(file: string, migrations: readonly string[] = MIGRATIONS): Db {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  if (file !== ':memory:') backupBeforeMigrate(db, file, migrations.length);
  migrate(db, migrations);
  return db;
}

/**
 * Banco existente com versão menor que a do código: cópia consistente (VACUUM INTO, seguro com WAL aberto)
 * em <pasta do banco>/backups/<nome>-v<atual>-antes-v<alvo>.db. Sempre faz a cópia: se o nome já existe,
 * ganha sufixo de data e hora (nunca sobrescreve). Banco novo (versão 0) não precisa.
 */
function backupBeforeMigrate(db: Db, file: string, target: number): void {
  const current = schemaVersion(db);
  if (current === 0 || current >= target) return;
  const dir = join(dirname(file), 'backups');
  mkdirSync(dir, { recursive: true });
  const dest = freeBackupPath(dir, `${basename(file, extname(file))}-v${current}-antes-v${target}`);
  db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
}

/** Primeiro caminho livre: <base>.db, senão <base>-<AAAAMMDD-HHMMSS>.db, senão com -2, -3… */
function freeBackupPath(dir: string, base: string): string {
  const first = join(dir, `${base}.db`);
  if (!existsSync(first)) return first;
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  for (let i = 1; ; i++) {
    const dest = join(dir, `${base}-${stamp}${i > 1 ? `-${i}` : ''}.db`);
    if (!existsSync(dest)) return dest;
  }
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
