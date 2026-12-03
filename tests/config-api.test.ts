// POST /api/config: segurança, validação, persistência atômica, simulação, broadcast e modo estrito na drenagem.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolvePaths } from '../src/core/paths.ts';
import { drainSpool } from '../src/core/spool.ts';
import { DEFAULT_CONFIG, type Config } from '../src/server/config.ts';
import { createServer, type AgentOrbitServer } from '../src/server/server.ts';
import type { ConfigResponse, ServerMessage } from '../src/shared/protocol.ts';
import { ev, tempDb, tempDir } from './helpers.ts';

const servers: AgentOrbitServer[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const s of sockets.splice(0)) {
    try {
      s.close();
    } catch {
      // já fechado
    }
  }
  for (const s of servers.splice(0)) await s.close();
});

type Started = { srv: AgentOrbitServer; port: number; paths: ReturnType<typeof resolvePaths> };

async function start(over: { simulate?: boolean; devOrigins?: string[] } = {}, config: Partial<Config> = {}): Promise<Started> {
  const home = tempDir('agentorbit-cfg-');
  const paths = resolvePaths({ home, simulate: over.simulate ?? false });
  const srv = createServer({
    paths,
    port: 0,
    simulate: false,
    claudeHome: join(paths.home, 'claude'),
    config: { ...DEFAULT_CONFIG, ...config },
    staticDir: join(home, 'sem-dist'),
    drainIntervalMs: 3_600_000,
    reapIntervalMs: 3_600_000,
    statsIntervalMs: 3_600_000,
    ...over,
  });
  servers.push(srv);
  const { port } = await srv.listen();
  return { srv, port, paths };
}

function postConfig(s: Started, payload: unknown, headers: Record<string, string | null> = {}) {
  const h: Record<string, string> = {
    host: `127.0.0.1:${s.port}`,
    origin: `http://127.0.0.1:${s.port}`,
    'content-type': 'application/json',
    'x-agentorbit': '1',
  };
  for (const [k, v] of Object.entries(headers)) {
    if (v === null) delete h[k];
    else h[k] = v;
  }
  return s.srv.app.inject({
    method: 'POST',
    url: '/api/config',
    headers: h,
    payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
}

const readCfg = (s: Started) => JSON.parse(readFileSync(s.paths.config, 'utf8')) as Record<string, unknown>;

async function connect(port: number) {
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
  return { messages, waitFor };
}

describe('POST /api/config', () => {
  it('aceita patch válido, aplica em memória e persiste mesclando (port preservado, sem .tmp)', async () => {
    const s = await start();
    mkdirSync(dirname(s.paths.config), { recursive: true });
    writeFileSync(s.paths.config, JSON.stringify({ port: 5555, strict: false, extra: 'x' }));
    const res = await postConfig(s, { strict: true, idleAfterMs: 45_000 });
    expect(res.statusCode).toBe(200);
    const body = res.json() as ConfigResponse;
    expect(body.persisted).toBe(true);
    expect(body.config).toMatchObject({ strict: true, idleAfterMs: 45_000 });
    expect(readCfg(s)).toEqual({ port: 5555, strict: true, extra: 'x', idleAfterMs: 45_000 });
    expect(readdirSync(dirname(s.paths.config)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    // patch parcial mantém a outra chave
    expect((await postConfig(s, { strict: false })).statusCode).toBe(200);
    expect(readCfg(s)).toEqual({ port: 5555, strict: false, extra: 'x', idleAfterMs: 45_000 });
  });

  it('cria o arquivo se ausente', async () => {
    const s = await start();
    expect(existsSync(s.paths.config)).toBe(false);
    expect((await postConfig(s, { idleAfterMs: 2000 })).statusCode).toBe(200);
    expect(readCfg(s)).toEqual({ idleAfterMs: 2000 });
  });

  it('arquivo corrompido: 500 e nada muda', async () => {
    const s = await start();
    mkdirSync(dirname(s.paths.config), { recursive: true });
    writeFileSync(s.paths.config, '{quebrado');
    expect((await postConfig(s, { strict: true })).statusCode).toBe(500);
    expect(readFileSync(s.paths.config, 'utf8')).toBe('{quebrado');
    const snap = (await s.srv.app.inject({ method: 'GET', url: '/api/snapshot', headers: { host: `127.0.0.1:${s.port}` } })).json();
    expect(snap.config.strict).toBe(false);
  });

  it('recusa Origin ausente/estranho, sem X-AgentOrbit e content-type errado', async () => {
    const s = await start();
    expect((await postConfig(s, { strict: true }, { origin: null })).statusCode).toBe(403);
    expect((await postConfig(s, { strict: true }, { origin: 'http://evil.example' })).statusCode).toBe(403);
    expect((await postConfig(s, { strict: true }, { 'x-agentorbit': null })).statusCode).toBe(403);
    expect((await postConfig(s, { strict: true }, { 'content-type': 'text/plain' })).statusCode).toBe(415);
    expect(existsSync(s.paths.config)).toBe(false);
  });

  it('aceita o Origin do Vite só com devOrigins', async () => {
    const dev = 'http://localhost:5173';
    expect((await postConfig(await start(), { strict: true }, { origin: dev })).statusCode).toBe(403);
    expect((await postConfig(await start({ devOrigins: [dev] }), { strict: true }, { origin: dev })).statusCode).toBe(200);
  });

  it('rejeita chaves extras, tipos errados, fora do limite, vazio e corpo grande', async () => {
    const s = await start();
    const bad: unknown[] = [
      {},
      [],
      'texto',
      { strict: 'sim' },
      { strict: true, port: 1234 },
      { foo: 1 },
      { idleAfterMs: 999 },
      { idleAfterMs: 86_400_001 },
      { idleAfterMs: 1500.5 },
      { idleAfterMs: '5000' },
      { strict: true, idleAfterMs: 5 },
    ];
    for (const b of bad) expect((await postConfig(s, b)).statusCode, JSON.stringify(b)).toBe(400);
    expect((await postConfig(s, '{nao json')).statusCode).toBe(400);
    expect((await postConfig(s, { strict: true, pad: 'x'.repeat(5000) })).statusCode).toBe(413);
    expect(existsSync(s.paths.config)).toBe(false);
  });

  it('simulação: só em memória, não grava config.json, persisted false', async () => {
    const s = await start({ simulate: true });
    const res = await postConfig(s, { strict: true, idleAfterMs: 10_000 });
    expect(res.statusCode).toBe(200);
    expect((res.json() as ConfigResponse).persisted).toBe(false);
    expect(existsSync(s.paths.config)).toBe(false);
    const snap = (await s.srv.app.inject({ method: 'GET', url: '/api/snapshot', headers: { host: `127.0.0.1:${s.port}` } })).json();
    expect(snap.config).toMatchObject({ strict: true, idleAfterMs: 10_000 });
  });

  it('transmite config ao WebSocket e o hello seguinte já reflete o valor', async () => {
    const s = await start();
    const a = await connect(s.port);
    await a.waitFor('hello');
    expect((await postConfig(s, { idleAfterMs: 12_345 })).statusCode).toBe(200);
    const msg = await a.waitFor('config');
    expect(msg.persisted).toBe(true);
    expect(msg.config.idleAfterMs).toBe(12_345);
    const b = await connect(s.port);
    const hello = await b.waitFor('hello');
    expect(hello.snapshot.config.idleAfterMs).toBe(12_345);
  });
});

describe('modo estrito', () => {
  it('drenagem do spool em modo estrito não grava target/description', async () => {
    const t = tempDb();
    try {
      const dir = tempDir('agentorbit-spool-');
      const e2 = ev('tool_start', { tool: 'Read', target: 'src/segredo.ts', description: 'descrição' });
      writeFileSync(join(dir, `${String(Date.now()).padStart(13, '0')}-${e2.uid}.json`), JSON.stringify(e2));
      expect(drainSpool(t.db, dir, { strict: () => true }).applied).toBe(1);
      const row = t.db.prepare('SELECT target, detail FROM events WHERE event_uid = ?').get(e2.uid) as { target: unknown; detail: unknown };
      expect(JSON.stringify(row)).not.toMatch(/segredo|descrição/);
    } finally {
      t.cleanup();
    }
  });

  it('drenagem sem modo estrito mantém target (comportamento anterior)', () => {
    const t = tempDb();
    try {
      const dir = tempDir('agentorbit-spool-');
      const e = ev('tool_start', { tool: 'Read', target: 'src/a.ts' });
      writeFileSync(join(dir, `${String(Date.now()).padStart(13, '0')}-${e.uid}.json`), JSON.stringify(e));
      drainSpool(t.db, dir);
      const row = t.db.prepare('SELECT target FROM events WHERE event_uid = ?').get(e.uid) as { target: string | null };
      expect(row.target).toBe('src/a.ts');
    } finally {
      t.cleanup();
    }
  });

  it('servidor em modo estrito drena o spool sem target/description', async () => {
    const home = tempDir('agentorbit-cfg-');
    const paths = resolvePaths({ home, simulate: false });
    mkdirSync(paths.spool, { recursive: true });
    const e = ev('tool_start', { tool: 'Read', target: 'src/segredo.ts', description: 'descrição' });
    writeFileSync(join(paths.spool, `${String(Date.now()).padStart(13, '0')}-${e.uid}.json`), JSON.stringify(e));
    const srv = createServer({
      paths,
      port: 0,
      simulate: false,
      claudeHome: join(paths.home, 'claude'),
      config: { ...DEFAULT_CONFIG, strict: true },
      staticDir: join(home, 'sem-dist'),
      drainIntervalMs: 3_600_000,
      reapIntervalMs: 3_600_000,
      statsIntervalMs: 3_600_000,
    });
    servers.push(srv);
    await srv.listen();
    const row = srv.db.prepare('SELECT target, detail FROM events WHERE event_uid = ?').get(e.uid) as Record<string, unknown> | undefined;
    expect(row).toBeDefined();
    expect(JSON.stringify(row)).not.toMatch(/segredo|descrição/);
  });
});
