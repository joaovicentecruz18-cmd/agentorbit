// Catálogo de agentes instalados: leitura, slots estáveis, privacidade, servidor e migração v1 -> v2.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { catalogViews, readCatalogDir, readCatalogFile, syncCatalog } from '../src/core/catalog.ts';
import { openDb, schemaVersion } from '../src/core/db.ts';
import { MIGRATIONS } from '../src/core/migrations.ts';
import { resolvePaths } from '../src/core/paths.ts';
import { fnv1a32 } from '../src/core/seed.ts';
import { DEFAULT_CONFIG } from '../src/server/config.ts';
import { createServer, type AgentOrbitServer } from '../src/server/server.ts';
import type { ServerMessage } from '../src/shared/protocol.ts';
import { row, tempDb, tempDir } from './helpers.ts';

const CANARY = 'CANARIO_SECRETO_CORPO_9f3a';
const DESC_CANARY = 'Descricao em memoria 7c1e';

function agentsDir(): string {
  const dir = join(tempDir('agentorbit-cat-'), 'agents');
  mkdirSync(dir, { recursive: true });
  return dir;
}

function put(dir: string, file: string, text: string): void {
  writeFileSync(join(dir, file), text);
}

describe('leitura do frontmatter', () => {
  const read = (text: string, file = 'arq.md') => {
    const dir = agentsDir();
    put(dir, file, text);
    return readCatalogFile(join(dir, file), file.replace(/\.md$/, ''));
  };

  it('aceita aspas, CRLF e BOM', () => {
    expect(read('---\nname: "Meu Agente"\nmodel: \'sonnet\'\n---\ncorpo')).toEqual({ name: 'Meu Agente', model: 'sonnet', description: null });
    expect(read('---\r\nname: crlf\r\nmodel: haiku\r\n---\r\n')).toEqual({ name: 'crlf', model: 'haiku', description: null });
    expect(read('﻿---\nname: bom\nmodel: opus\n---\n')).toEqual({ name: 'bom', model: 'opus', description: null });
  });

  it('sem frontmatter ou sem name usa o nome do arquivo', () => {
    expect(read('só texto', 'solto.md')).toEqual({ name: 'solto', model: null, description: null });
    expect(read('---\nmodel: haiku\n---\n', 'sem-nome.md')).toEqual({ name: 'sem-nome', model: 'haiku', description: null });
  });

  it('modelo: inherit, ausente e desconhecido = null; id completo vira família', () => {
    expect(read('---\nname: a\nmodel: inherit\n---\n')?.model).toBeNull();
    expect(read('---\nname: a\n---\n')?.model).toBeNull();
    expect(read('---\nname: a\nmodel: gpt-9\n---\n')?.model).toBeNull();
    expect(read('---\nname: a\nmodel: claude-opus-5-5\n---\n')?.model).toBe('opus');
  });

  it('nome inválido ignora o arquivo', () => {
    expect(read('---\nname: "a<b>;rm"\n---\n')).toBeNull();
    expect(read('---\nname: sk-abcdefghijk123\n---\n')).toBeNull();
  });

  it('arquivo grande: lê só o início e ignora o que passa de 4 KB', () => {
    const big = `---\nname: grande\nmodel: haiku\n---\n${'x'.repeat(2_000_000)}`;
    expect(read(big)).toEqual({ name: 'grande', model: 'haiku', description: null });
    // bloco que só fecharia depois de 4 KB: model além do limite não é lido
    const late = `---\nname: tarde\n${'# c\n'.repeat(1500)}model: opus\n---\n`;
    expect(read(late)?.model).toBeNull();
  });

  it('pasta: ausente = vazio, só .md, duplicata de nome fica com a primeira', () => {
    expect(readCatalogDir(join(tempDir(), 'nao-existe'))).toEqual([]);
    const dir = agentsDir();
    put(dir, 'b.md', '---\nname: dup\nmodel: haiku\n---\n');
    put(dir, 'a.md', '---\nname: dup\nmodel: opus\n---\n');
    put(dir, 'nota.txt', '---\nname: txt\n---\n');
    expect(readCatalogDir(dir)).toEqual([{ name: 'dup', model: 'opus', description: null }]);
  });
});

describe('syncCatalog', () => {
  it('slots em ordem alfabética entre os novos, seed igual à do planeta', () => {
    const t = tempDb();
    try {
      expect(syncCatalog(t.db, [{ name: 'zeta', model: null }, { name: 'alfa', model: 'haiku' }], 10)).toBe(true);
      expect(catalogViews(t.db)).toEqual([
        { name: 'alfa', model: 'haiku', description: null, seed: fnv1a32('alfa'), beltSlot: 0 },
        { name: 'zeta', model: null, description: null, seed: fnv1a32('zeta'), beltSlot: 1 },
      ]);
      expect(syncCatalog(t.db, [{ name: 'zeta', model: null }, { name: 'alfa', model: 'haiku' }, { name: 'beta', model: null }], 20)).toBe(true);
      expect(catalogViews(t.db).map((c) => [c.name, c.beltSlot])).toEqual([['alfa', 0], ['zeta', 1], ['beta', 2]]);
    } finally {
      t.cleanup();
    }
  });

  it('removido some e reinstalado volta ao mesmo slot; sem mudança devolve false', () => {
    const t = tempDb();
    try {
      const all = [{ name: 'a', model: null }, { name: 'b', model: null }, { name: 'c', model: null }] as const;
      syncCatalog(t.db, all, 1);
      expect(syncCatalog(t.db, all, 2)).toBe(false);
      expect(syncCatalog(t.db, [all[0], all[2]], 3)).toBe(true);
      expect(catalogViews(t.db).map((c) => c.name)).toEqual(['a', 'c']);
      expect(row<{ present: number }>(t.db, `SELECT present FROM catalog WHERE name = 'b'`).present).toBe(0);
      syncCatalog(t.db, [...all, { name: 'd', model: null }], 4);
      expect(catalogViews(t.db).map((c) => [c.name, c.beltSlot])).toEqual([['a', 0], ['b', 1], ['c', 2], ['d', 3]]);
      expect(syncCatalog(t.db, [], 5)).toBe(true);
      expect(catalogViews(t.db)).toEqual([]);
    } finally {
      t.cleanup();
    }
  });

  it('atualiza o modelo', () => {
    const t = tempDb();
    try {
      syncCatalog(t.db, [{ name: 'a', model: null }], 1);
      expect(syncCatalog(t.db, [{ name: 'a', model: 'opus' }], 2)).toBe(true);
      expect(catalogViews(t.db)[0]?.model).toBe('opus');
    } finally {
      t.cleanup();
    }
  });
});

describe('privacidade', () => {
  it('a descrição fica só em memória (nunca no banco) e o corpo nunca é lido', () => {
    const dir = agentsDir();
    put(dir, 'x.md', `---\nname: x\ndescription: ${DESC_CANARY}\nmodel: sonnet\n---\n${CANARY} corpo\n`);
    const t = tempDb();
    try {
      syncCatalog(t.db, readCatalogDir(dir) ?? [], 1);
      t.db.exec('PRAGMA wal_checkpoint(FULL)');
      const base = t.dir;
      for (const f of readdirSync(base)) {
        const bytes = readFileSync(join(base, f));
        expect(bytes.includes(CANARY)).toBe(false);
        expect(bytes.includes(DESC_CANARY)).toBe(false);
      }
      expect(catalogViews(t.db)[0]?.description).toBe(DESC_CANARY);
      expect(JSON.stringify(catalogViews(t.db))).not.toContain(CANARY);
    } finally {
      t.cleanup();
    }
  });
});

describe('migração v1 -> v2', () => {
  it('preserva os dados e cria a tabela catalog', () => {
    const file = join(tempDir(), 'v1.db');
    const raw = new DatabaseSync(file);
    raw.exec(MIGRATIONS[0] as string);
    raw.exec('PRAGMA user_version = 1');
    raw.exec(`INSERT INTO agents (name, seed, orbit_slot, first_seen, last_seen) VALUES ('Explore', 1, 0, 1, 1)`);
    raw.exec(`INSERT INTO sessions (id, started_at, last_event_at) VALUES ('s', 1, 1)`);
    raw.close();
    const db = openDb(file);
    try {
      expect(schemaVersion(db)).toBe(MIGRATIONS.length);
      expect(MIGRATIONS.length).toBeGreaterThanOrEqual(2);
      expect(row<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM agents').n).toBe(1);
      expect(row<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM sessions').n).toBe(1);
      expect(syncCatalog(db, [{ name: 'Explore', model: null }], 5)).toBe(true);
      expect(catalogViews(db)[0]?.beltSlot).toBe(0);
    } finally {
      db.close();
    }
  });
});

describe('servidor', () => {
  const servers: AgentOrbitServer[] = [];
  const sockets: WebSocket[] = [];
  afterEach(async () => {
    for (const s of sockets.splice(0)) s.close();
    for (const s of servers.splice(0)) await s.close();
  });

  async function boot(simulate: boolean, claudeHome: string, catalogIntervalMs = 30) {
    const home = tempDir('agentorbit-srv-');
    const srv = createServer({
      paths: resolvePaths({ home, simulate }),
      port: 0,
      simulate,
      config: { ...DEFAULT_CONFIG },
      staticDir: join(home, 'sem-dist'),
      claudeHome,
      catalogIntervalMs,
      drainIntervalMs: 3_600_000,
      reapIntervalMs: 3_600_000,
      statsIntervalMs: 3_600_000,
      simulator: (_emit) => ({ start: () => undefined, stop: () => undefined, step: () => 0 }),
    });
    servers.push(srv);
    const { port } = await srv.listen();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/stream`, { headers: { origin: `http://127.0.0.1:${port}` } } as never);
    sockets.push(ws);
    const messages: ServerMessage[] = [];
    ws.onmessage = (m) => messages.push(JSON.parse(String(m.data)) as ServerMessage);
    await new Promise<void>((done, fail) => {
      ws.onopen = () => done();
      ws.onerror = () => fail(new Error('conexão recusada'));
    });
    const waitFor = async <T extends ServerMessage['type']>(type: T): Promise<Extract<ServerMessage, { type: T }>> => {
      const t0 = Date.now();
      for (;;) {
        const found = messages.find((m) => m.type === type);
        if (found) return found as Extract<ServerMessage, { type: T }>;
        if (Date.now() - t0 > 3000) throw new Error(`timeout esperando ${type}`);
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    return { srv, messages, waitFor };
  }

  it('hello traz o catálogo e arquivo novo gera a mensagem catalog', async () => {
    const claude = tempDir('agentorbit-claude-');
    const dir = join(claude, 'agents');
    mkdirSync(dir);
    put(dir, 'um.md', `---\nname: um\ndescription: ${DESC_CANARY}\nmodel: haiku\n---\n${CANARY}\n`);
    const c = await boot(false, claude);
    const hello = await c.waitFor('hello');
    expect(hello.protocol).toBe(4);
    expect(hello.snapshot.catalog).toEqual([{ name: 'um', model: 'haiku', description: DESC_CANARY, seed: fnv1a32('um'), beltSlot: 0 }]);
    expect(JSON.stringify(hello)).not.toContain(CANARY);
    put(dir, 'dois.md', '---\nname: dois\n---\n');
    const msg = await c.waitFor('catalog');
    expect(msg.catalog.map((e) => [e.name, e.beltSlot])).toEqual([['um', 0], ['dois', 1]]);
    rmSync(join(dir, 'um.md'));
    await new Promise((r) => setTimeout(r, 150));
    expect(catalogViews(c.srv.db).map((e) => e.name)).toEqual(['dois']);
  });

  it('pasta ausente = catálogo vazio, sem erro', async () => {
    const c = await boot(false, join(tempDir('agentorbit-claude-'), 'nada'));
    expect((await c.waitFor('hello')).snapshot.catalog).toEqual([]);
  });

  it('simulação: catálogo vazio e a pasta nunca é lida', async () => {
    const claude = tempDir('agentorbit-claude-');
    mkdirSync(join(claude, 'agents'));
    put(join(claude, 'agents'), 'real.md', '---\nname: real\n---\n');
    const c = await boot(true, claude, 20);
    expect((await c.waitFor('hello')).snapshot.catalog).toEqual([]);
    await new Promise((r) => setTimeout(r, 120));
    expect(c.messages.some((m) => m.type === 'catalog')).toBe(false);
    expect(row<{ n: number }>(c.srv.db, 'SELECT COUNT(*) AS n FROM catalog').n).toBe(0);
  });
});
