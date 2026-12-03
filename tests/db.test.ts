import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { migrate, openDb, schemaVersion, transaction } from '../src/core/db.ts';
import { MIGRATIONS } from '../src/core/migrations.ts';
import { row, tempDir } from './helpers.ts';

const opened: Array<{ close: () => void }> = [];
afterEach(() => {
  while (opened.length) opened.pop()?.close();
});

describe('migrações', () => {
  it('banco novo chega na última versão com WAL', () => {
    const dir = tempDir();
    const db = openDb(join(dir, 'a.db'));
    opened.push(db);
    expect(schemaVersion(db)).toBe(MIGRATIONS.length);
    expect(row<{ journal_mode: string }>(db, 'PRAGMA journal_mode').journal_mode).toBe('wal');
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as { name: string }[];
    expect(tables.map((t) => t.name)).toEqual(['agents', 'catalog', 'events', 'sessions', 'skills', 'spawns', 'tasks']);
  });

  it('reabrir não reaplica nem perde dados', () => {
    const file = join(tempDir(), 'b.db');
    const db1 = openDb(file);
    db1.prepare(`INSERT INTO sessions (id, started_at, last_event_at) VALUES ('s', 1, 1)`).run();
    db1.close();
    const db2 = openDb(file);
    opened.push(db2);
    expect(schemaVersion(db2)).toBe(MIGRATIONS.length);
    expect(row<{ n: number }>(db2, 'SELECT COUNT(*) AS n FROM sessions').n).toBe(1);
  });

  it('aplica migrações novas em ordem a partir da versão atual', () => {
    const file = join(tempDir(), 'c.db');
    openDb(file).close();
    const extra = [...MIGRATIONS, 'CREATE TABLE extra (x INTEGER);', 'INSERT INTO extra VALUES (42);'];
    const db = openDb(file, extra);
    opened.push(db);
    expect(schemaVersion(db)).toBe(MIGRATIONS.length + 2);
    expect(row<{ x: number }>(db, 'SELECT x FROM extra').x).toBe(42);
  });

  it('migração com erro é desfeita e a versão não avança', () => {
    const file = join(tempDir(), 'd.db');
    openDb(file).close();
    expect(() => openDb(file, [...MIGRATIONS, 'CREATE TABLE ok1 (x); SELECT * FROM tabela_inexistente;'])).toThrow();
    const db = openDb(file);
    opened.push(db);
    expect(schemaVersion(db)).toBe(MIGRATIONS.length);
    expect(row<{ n: number }>(db, `SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'ok1'`).n).toBe(0);
  });

  it('recusa banco mais novo que o código', () => {
    const file = join(tempDir(), 'e.db');
    const db = openDb(file);
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 5}`);
    expect(() => migrate(db)).toThrow(/mais nova/);
    db.close();
  });

  it('cria a pasta do banco se faltar', () => {
    const file = join(tempDir(), 'sub', 'pasta', 'f.db');
    const db = openDb(file);
    opened.push(db);
    expect(existsSync(file)).toBe(true);
  });
});

describe('transaction', () => {
  it('desfaz tudo quando lança, inclusive aninhada', () => {
    const db = openDb(join(tempDir(), 'g.db'));
    opened.push(db);
    expect(() =>
      transaction(db, () => {
        db.prepare(`INSERT INTO sessions (id, started_at, last_event_at) VALUES ('x', 1, 1)`).run();
        transaction(db, () => db.prepare(`INSERT INTO sessions (id, started_at, last_event_at) VALUES ('y', 1, 1)`).run());
        throw new Error('falha');
      }),
    ).toThrow('falha');
    expect(row<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM sessions').n).toBe(0);
  });
});
