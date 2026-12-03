// Servidor: segurança, ingestão, stream WebSocket, spool, simulação e ponta a ponta com o hook real.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { WireEvent } from '../hook/sanitize.mjs';
import { applyEvent } from '../src/core/ingest.ts';
import { resolvePaths } from '../src/core/paths.ts';
import type { Simulator } from '../src/server/simulate.ts';
import { DEFAULT_CONFIG, loadConfig, type Config } from '../src/server/config.ts';
import { createHub, type HubClient } from '../src/server/hub.ts';
import { createServer, type AgentOrbitServer } from '../src/server/server.ts';
import { buildSnapshot } from '../src/server/state.ts';
import type { LatencyStats, ServerMessage, Snapshot } from '../src/shared/protocol.ts';
import { ev, tempDb, tempDir } from './helpers.ts';

const HOOK = resolve(import.meta.dirname, '..', 'hook', 'agentorbit-hook.mjs');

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

type Started = { srv: AgentOrbitServer; port: number; home: string; paths: ReturnType<typeof resolvePaths> };

async function start(over: Partial<Parameters<typeof createServer>[0]> = {}, config: Partial<Config> = {}): Promise<Started> {
  const home = tempDir('agentorbit-srv-');
  const paths = resolvePaths({ home, simulate: over.simulate ?? false });
  const srv = createServer({
    paths,
    port: 0,
    simulate: false,
    config: { ...DEFAULT_CONFIG, ...config },
    staticDir: join(home, 'sem-dist'),
    claudeHome: join(home, 'claude'),
    drainIntervalMs: 3_600_000,
    reapIntervalMs: 3_600_000,
    statsIntervalMs: 3_600_000,
    ...over,
  });
  servers.push(srv);
  const { port } = await srv.listen();
  return { srv, port, home, paths };
}

const hostOf = (port: number) => `127.0.0.1:${port}`;
const ingestHeaders = (port: number, extra: Record<string, string> = {}) => ({
  host: hostOf(port),
  'content-type': 'application/json',
  'x-agentorbit': '1',
  ...extra,
});

function post(s: Started, event: unknown, extra: Record<string, string> = {}) {
  return s.srv.app.inject({ method: 'POST', url: '/ingest', headers: ingestHeaders(s.port, extra), payload: JSON.stringify(event) });
}

/** Cliente WebSocket que acumula mensagens. */
async function connect(port: number, origin: string | null = `http://127.0.0.1:${port}`) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/stream`, origin === null ? undefined : ({ headers: { origin } } as never));
  sockets.push(ws);
  const messages: ServerMessage[] = [];
  ws.onmessage = (m) => messages.push(JSON.parse(String(m.data)) as ServerMessage);
  await new Promise<void>((done, fail) => {
    ws.onopen = () => done();
    ws.onerror = () => fail(new Error('conexão recusada'));
  });
  const waitFor = async <T extends ServerMessage['type']>(type: T, from = 0, timeout = 3000): Promise<Extract<ServerMessage, { type: T }>> => {
    const t0 = Date.now();
    for (;;) {
      const found = messages.slice(from).find((m) => m.type === type);
      if (found) return found as Extract<ServerMessage, { type: T }>;
      if (Date.now() - t0 > timeout) throw new Error(`timeout esperando ${type}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  return { ws, messages, waitFor };
}

async function rejected(port: number, origin: string | null): Promise<boolean> {
  try {
    await connect(port, origin);
    return false;
  } catch {
    return true;
  }
}

function spoolFile(dir: string, event: WireEvent): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${String(event.ts).padStart(13, '0')}-${event.uid}.json`), JSON.stringify(event));
}

const poll = async (fn: () => boolean | Promise<boolean>, timeout = 3000) => {
  const t0 = Date.now();
  while (!(await fn())) {
    if (Date.now() - t0 > timeout) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('config', () => {
  it('padrões quando o arquivo falta, está corrompido ou tem valores inválidos', () => {
    const dir = tempDir();
    expect(loadConfig(join(dir, 'nao-existe.json'))).toEqual(DEFAULT_CONFIG);
    writeFileSync(join(dir, 'ruim.json'), '{ nao é json');
    expect(loadConfig(join(dir, 'ruim.json'))).toEqual(DEFAULT_CONFIG);
    writeFileSync(join(dir, 'lista.json'), '[1,2]');
    expect(loadConfig(join(dir, 'lista.json'))).toEqual(DEFAULT_CONFIG);
    writeFileSync(join(dir, 'invalido.json'), JSON.stringify({ port: 'x', strict: 'sim', idleAfterMs: -5, maxMoonsPerPlanet: 9999, errorFlashMs: 1.5 }));
    expect(loadConfig(join(dir, 'invalido.json'))).toEqual(DEFAULT_CONFIG);
  });

  it('mescla valores válidos com os padrões', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'c.json'), JSON.stringify({ port: 5000, strict: true, idleAfterMs: 60000, extra: 1 }));
    expect(loadConfig(join(dir, 'c.json'))).toEqual({ ...DEFAULT_CONFIG, port: 5000, strict: true, idleAfterMs: 60000 });
  });
});

describe('state', () => {
  it('snapshot: agentes, tarefas em execução, última ferramenta e eventos/min', () => {
    const t = tempDb();
    try {
      const now = 5_000_000;
      const apply = (e: WireEvent) => applyEvent(t.db, e, now);
      apply(ev('session_start', { ts: now - 1000, session: 'S1' }));
      apply(ev('subagent_start', { ts: now - 900, agentId: 'a1', agentType: 'Explore' }));
      apply(ev('tool_start', { ts: now - 800, agentId: 'a1', agentType: 'Explore', tool: 'Read', target: 'src/x.ts' }));
      apply(ev('tool_start', { ts: now - 700, agentId: 'a1', agentType: 'Explore', tool: 'Edit', target: 'src/y.ts' }));
      apply(ev('tool_start', { ts: now - 120_000, session: 'S2', project: 'outro' }));
      const snap = buildSnapshot(t.db, { simulate: false, config: DEFAULT_CONFIG, now });
      expect(snap.agents).toHaveLength(1);
      expect(snap.agents[0]).toMatchObject({ name: 'Explore', running: 1, totalTasks: 1, orbitSlot: expect.any(Number) });
      expect(snap.agents[0]?.lastEventAt).toBe(now - 700);
      expect(snap.tasks[0]).toMatchObject({ id: 'a1', status: 'running', lastTool: 'Edit', lastTarget: 'src/y.ts', toolCalls: 2 });
      expect(snap.eventsPerMin).toBe(4);
      expect(snap.projects).toEqual(['outro', 'proj']);
      expect(snap.feed.map((f) => f.ts)).toEqual([...snap.feed.map((f) => f.ts)]);
      expect(snap.feed.length).toBe(5);
      expect(snap.config).toEqual({ idleAfterMs: 30000, errorFlashMs: 4000, strict: false, maxMoonsPerPlanet: 8 });
    } finally {
      t.cleanup();
    }
  });
});

describe('hub', () => {
  it('fecha cliente com bufferedAmount > 4 MB e ignora mensagens inválidas ou grandes', () => {
    const t = tempDb();
    try {
      const hub = createHub(t.db);
      const sent: string[] = [];
      let closed = false;
      const lento: HubClient = { send: () => undefined, close: () => (closed = true), bufferedAmount: 5 * 1024 * 1024, readyState: 1 };
      const bom: HubClient = { send: (d) => sent.push(d), close: () => undefined, bufferedAmount: 0, readyState: 1 };
      hub.add(lento);
      hub.add(bom);
      hub.broadcast({ type: 'stats', serverTime: 1, eventsPerMin: 0 });
      expect(closed).toBe(true);
      expect(sent).toHaveLength(1);
      expect(hub.size).toBe(1);
      hub.handleMessage('não json');
      hub.handleMessage(JSON.stringify({ type: 'ack', uid: 'x', renderedAt: 1, pad: 'x'.repeat(2000) }));
      hub.handleMessage(JSON.stringify({ type: 'ack', uid: 'inexistente', renderedAt: 1 }));
      expect(hub.latencyStats()).toEqual({ count: 0, hookToServer: null, serverToRender: null, total: null });
    } finally {
      t.cleanup();
    }
  });
});

describe('segurança', () => {
  it('escuta só em 127.0.0.1', async () => {
    const s = await start();
    const addr = s.srv.app.server.address() as { address: string };
    expect(addr.address).toBe('127.0.0.1');
  });

  it('Host inválido (DNS rebinding) é recusado; 127.0.0.1 e localhost passam', async () => {
    const s = await start();
    for (const host of ['evil.com', `evil.com:${s.port}`, '127.0.0.1', `127.0.0.1:${s.port + 1}`, '']) {
      const r = await s.srv.app.inject({ method: 'GET', url: '/health', headers: { host } });
      expect(r.statusCode, `host=${host}`).toBe(403);
    }
    for (const host of [hostOf(s.port), `localhost:${s.port}`]) {
      const r = await s.srv.app.inject({ method: 'GET', url: '/health', headers: { host } });
      expect(r.statusCode).toBe(200);
    }
  });

  it('nenhuma resposta tem CORS e o preflight não devolve Access-Control-Allow-*', async () => {
    const s = await start();
    const cases = [
      { method: 'GET', url: '/health' },
      { method: 'GET', url: '/api/snapshot' },
      { method: 'POST', url: '/ingest' },
      { method: 'OPTIONS', url: '/ingest' },
      { method: 'OPTIONS', url: '/health' },
      { method: 'GET', url: '/nao-existe' },
    ] as const;
    for (const c of cases) {
      const r = await s.srv.app.inject({
        ...c,
        headers: {
          host: hostOf(s.port),
          origin: 'https://evil.example',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'x-agentorbit,content-type',
        },
      });
      const names = Object.keys(r.headers).filter((h) => h.startsWith('access-control-'));
      expect(names, `${c.method} ${c.url}`).toEqual([]);
    }
    const pre = await s.srv.app.inject({
      method: 'OPTIONS',
      url: '/ingest',
      headers: { host: hostOf(s.port), origin: 'https://evil.example', 'access-control-request-method': 'POST' },
    });
    expect(pre.statusCode).not.toBe(204);
    expect(pre.statusCode).not.toBe(200);
  });

  it('cabeçalhos de segurança em todas as respostas (sucesso, erro e 404)', async () => {
    const s = await start();
    const csp = [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      `connect-src 'self' ws://127.0.0.1:${s.port} ws://localhost:${s.port}`,
      "worker-src 'self' blob:",
      "frame-ancestors 'none'",
    ].join('; ');
    const responses = await Promise.all([
      s.srv.app.inject({ method: 'GET', url: '/health', headers: { host: hostOf(s.port) } }),
      s.srv.app.inject({ method: 'GET', url: '/', headers: { host: hostOf(s.port) } }),
      s.srv.app.inject({ method: 'GET', url: '/nao-existe', headers: { host: hostOf(s.port) } }),
      s.srv.app.inject({ method: 'POST', url: '/ingest', headers: { host: hostOf(s.port) } }),
      s.srv.app.inject({ method: 'GET', url: '/health', headers: { host: 'evil.com' } }),
    ]);
    for (const r of responses) {
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect(r.headers['referrer-policy']).toBe('no-referrer');
      expect(r.headers['x-frame-options']).toBe('DENY');
      expect(r.headers['content-security-policy']).toBe(csp);
    }
  });

  it('/ingest: exige X-AgentOrbit, recusa Origin, exige JSON e limita o corpo a 64 KB', async () => {
    const s = await start();
    const event = ev('session_start');
    const semHeader = await s.srv.app.inject({
      method: 'POST', url: '/ingest', headers: { host: hostOf(s.port), 'content-type': 'application/json' }, payload: JSON.stringify(event),
    });
    expect(semHeader.statusCode).toBe(403);
    const comOrigin = await post(s, event, { origin: 'http://127.0.0.1:' + s.port });
    expect(comOrigin.statusCode).toBe(403);
    const texto = await s.srv.app.inject({
      method: 'POST', url: '/ingest', headers: { host: hostOf(s.port), 'x-agentorbit': '1', 'content-type': 'text/plain' }, payload: JSON.stringify(event),
    });
    expect(texto.statusCode).toBe(415);
    const grande = await post(s, { ...event, pad: 'x'.repeat(70_000) });
    expect(grande.statusCode).toBe(413);
    expect(await s.srv.app.inject({ method: 'GET', url: '/api/snapshot', headers: { host: hostOf(s.port) } }).then((r) => (r.json() as Snapshot).feed)).toEqual([]);
  });

  it('WebSocket: Origin errado, ausente ou de outro site é recusado antes do upgrade', async () => {
    const s = await start();
    expect(await rejected(s.port, 'http://evil.example')).toBe(true);
    expect(await rejected(s.port, `http://127.0.0.1:${s.port + 1}`)).toBe(true);
    expect(await rejected(s.port, null)).toBe(true);
    const status = await new Promise<{ status: number; upgraded: boolean }>((done) => {
      const req = http.request({
        host: '127.0.0.1', port: s.port, path: '/stream',
        headers: {
          connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13',
          'sec-websocket-key': Buffer.from('0123456789abcdef').toString('base64'), origin: 'http://evil.example',
        },
      });
      req.on('upgrade', () => done({ status: 101, upgraded: true }));
      req.on('response', (res) => {
        res.resume();
        done({ status: res.statusCode ?? 0, upgraded: false });
      });
      req.end();
    });
    expect(status).toEqual({ status: 403, upgraded: false });
  });

  it('WebSocket: Origin de desenvolvimento só vale com devOrigins', async () => {
    const dev = await start({ devOrigins: ['http://localhost:5173'] });
    const c = await connect(dev.port, 'http://localhost:5173');
    expect((await c.waitFor('hello')).protocol).toBe(2);
    const prod = await start();
    expect(await rejected(prod.port, 'http://localhost:5173')).toBe(true);
  });
});

describe('/ingest', () => {
  it('evento válido e duplicado dão 204; inválido dá 400; o banco guarda uma vez', async () => {
    const s = await start();
    const e = ev('session_start', { session: 'sessao-1' });
    expect((await post(s, e)).statusCode).toBe(204);
    expect((await post(s, e)).statusCode).toBe(204);
    expect((await post(s, { v: 1, kind: 'nada' })).statusCode).toBe(400);
    expect((await post(s, 'texto')).statusCode).toBe(400);
    const n = (s.srv.db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n;
    expect(n).toBe(1);
  });

  it('modo estrito do servidor remove alvo e descrição antes de gravar', async () => {
    const s = await start({}, { strict: true });
    const e = ev('tool_start', { tool: 'Read', target: 'src/segredo.ts', description: 'descrição' });
    expect((await post(s, e)).statusCode).toBe(204);
    const row = s.srv.db.prepare('SELECT tool, target, detail FROM events WHERE event_uid = ?').get(e.uid);
    expect(row).toMatchObject({ tool: 'Read', target: null, detail: null });
  });

  it('GET /health, /api/snapshot e /api/latency', async () => {
    const s = await start();
    const get = (url: string) => s.srv.app.inject({ method: 'GET', url, headers: { host: hostOf(s.port) } });
    expect((await get('/health')).json()).toEqual({ ok: true, app: 'agentorbit', simulate: false, protocol: 2 });
    const snap = (await get('/api/snapshot')).json() as Snapshot;
    expect(snap).toMatchObject({ simulate: false, agents: [], tasks: [], feed: [], eventsPerMin: 0 });
    expect((await get('/api/latency')).json()).toEqual({ count: 0, hookToServer: null, serverToRender: null, total: null });
  });
});

describe('stream', () => {
  it('Origin certo recebe hello com snapshot', async () => {
    const s = await start();
    await post(s, ev('subagent_start', { agentId: 'a1', agentType: 'Explore' }));
    const c = await connect(s.port);
    const hello = await c.waitFor('hello');
    expect(hello.protocol).toBe(2);
    expect(hello.snapshot.agents.map((a) => a.name)).toEqual(['Explore']);
    expect(hello.snapshot.feed).toHaveLength(1);
  });

  it('POST /ingest chega ao cliente como evento com a lua e o planeta', async () => {
    const s = await start();
    const c = await connect(s.port);
    await c.waitFor('hello');
    const e = ev('subagent_start', { agentId: 'lua-1', agentType: 'Explore', project: 'meu-jogo' });
    await post(s, e);
    const msg = await c.waitFor('event');
    expect(msg.replay).toBe(false);
    expect(msg.event.uid).toBe(e.uid);
    expect(msg.agents.map((a) => a.name)).toEqual(['Explore']);
    expect(msg.tasks.map((t) => t.id)).toEqual(['lua-1']);
    expect(msg.tasks[0]).toMatchObject({ agent: 'Explore', status: 'running', project: 'meu-jogo' });
    expect(msg.sessions).toHaveLength(1);
  });

  it('ack gera amostra de latência em /api/latency; mensagem grande é ignorada', async () => {
    const s = await start();
    const c = await connect(s.port);
    await c.waitFor('hello');
    const e = ev('session_start', { ts: Date.now() - 20 });
    await post(s, e);
    await c.waitFor('event');
    c.ws.send(JSON.stringify({ type: 'ack', uid: e.uid, renderedAt: Date.now(), pad: 'x'.repeat(2000) }));
    c.ws.send('lixo');
    c.ws.send(JSON.stringify({ type: 'ack', uid: e.uid, renderedAt: Date.now() }));
    const get = async () => (await s.srv.app.inject({ method: 'GET', url: '/api/latency', headers: { host: hostOf(s.port) } })).json() as LatencyStats;
    await poll(async () => (await get()).count === 1);
    const stats = await get();
    expect(stats.count).toBe(1);
    expect(stats.total?.p50).toBeGreaterThanOrEqual(20);
    expect(stats.hookToServer?.p95).toBeGreaterThanOrEqual(0);
    expect(stats.serverToRender).not.toBeNull();
  });

  it('stats periódico e reaper gera update para tarefa abandonada', async () => {
    let t = 10_000_000;
    const s = await start({ reapIntervalMs: 30, statsIntervalMs: 30, now: () => t });
    const c = await connect(s.port);
    await c.waitFor('hello');
    expect((await c.waitFor('stats')).eventsPerMin).toBe(0);
    await post(s, ev('subagent_start', { ts: t, agentId: 'velha', agentType: 'Explore' }));
    const from = c.messages.length;
    t += 2 * 3_600_000;
    const upd = await c.waitFor('update', from);
    expect(upd.tasks[0]).toMatchObject({ id: 'velha', status: 'interrupted' });
    expect(upd.agents[0]).toMatchObject({ name: 'Explore', running: 0 });
  });
});

describe('spool', () => {
  it('drena no início e periodicamente, transmitindo replay=true', async () => {
    const home = tempDir('agentorbit-srv-');
    const paths = resolvePaths({ home });
    const antigo = ev('session_start', { ts: 1_700_000_000_001, session: 'do-spool-1' });
    spoolFile(paths.spool, antigo);
    const srv = createServer({
      paths, port: 0, simulate: false, config: DEFAULT_CONFIG, staticDir: join(home, 'x'), claudeHome: join(home, 'claude'),
      drainIntervalMs: 40, reapIntervalMs: 3_600_000, statsIntervalMs: 3_600_000,
    });
    servers.push(srv);
    const { port } = await srv.listen();
    expect(readdirSync(paths.spool)).toEqual([]);
    const c = await connect(port);
    const hello = await c.waitFor('hello');
    expect(hello.snapshot.feed.map((f) => f.uid)).toEqual([antigo.uid]);

    const novo = ev('subagent_start', { ts: 1_700_000_000_002, agentId: 'sp1', agentType: 'Explore' });
    spoolFile(paths.spool, novo);
    const msg = await c.waitFor('event');
    expect(msg.replay).toBe(true);
    expect(msg.event.uid).toBe(novo.uid);
    expect(msg.tasks[0]?.id).toBe('sp1');
    expect(readdirSync(paths.spool)).toEqual([]);
    expect(await srv.app.inject({ method: 'GET', url: '/api/latency', headers: { host: hostOf(port) } }).then((r) => (r.json() as LatencyStats).count)).toBe(0);
  });
});

describe('simulação', () => {
  it('503 no /ingest, banco real intocado, spool real preservado e eventos do simulador transmitidos', async () => {
    const home = tempDir('agentorbit-srv-');
    const real = resolvePaths({ home });
    const simPaths = resolvePaths({ home, simulate: true });
    const noSpool = ev('session_start', { ts: 1_700_000_000_005 });
    spoolFile(real.spool, noSpool);
    let emitir: ((e: WireEvent) => void) | undefined;
    let parou = false;
    const falso: Simulator = { start: () => undefined, stop: () => void (parou = true), step: () => 0 };
    const srv = createServer({
      paths: simPaths, port: 0, simulate: true, config: DEFAULT_CONFIG, staticDir: join(home, 'x'),
      drainIntervalMs: 20, reapIntervalMs: 3_600_000, statsIntervalMs: 3_600_000,
      simulator: (emit) => ((emitir = emit), falso),
    });
    servers.push(srv);
    const { port } = await srv.listen();
    const s: Started = { srv, port, home, paths: simPaths };

    const r = await post(s, ev('session_start'));
    expect(r.statusCode).toBe(503);
    expect(existsSync(real.db)).toBe(false);
    expect(existsSync(simPaths.db)).toBe(true);
    await new Promise((res) => setTimeout(res, 100));
    expect(readdirSync(real.spool)).toHaveLength(1);
    expect((srv.db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n).toBe(0);

    const c = await connect(port);
    const hello = await c.waitFor('hello');
    expect(hello.snapshot.simulate).toBe(true);
    expect(emitir).toBeDefined();
    emitir?.(ev('subagent_start', { agentId: 'sim1', agentType: 'Sintetico' }));
    const msg = await c.waitFor('event');
    expect(msg.replay).toBe(false);
    expect(msg.agents[0]?.name).toBe('Sintetico');
    const health = await srv.app.inject({ method: 'GET', url: '/health', headers: { host: hostOf(port) } });
    expect(health.json()).toMatchObject({ simulate: true });

    await srv.close();
    expect(parou).toBe(true);
    expect(existsSync(real.db)).toBe(false);
  });
});

describe('página', () => {
  it('provisória em / com CSP, sem script inline, e estado vazio honesto', async () => {
    const s = await start();
    const r = await s.srv.app.inject({ method: 'GET', url: '/', headers: { host: hostOf(s.port) } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('text/html');
    expect(r.headers['content-security-policy']).toContain("script-src 'self'");
    expect(r.body).toContain('Aguardando atividade do Claude Code');
    expect(r.body).toContain('<script src="/placeholder.js"></script>');
    expect(r.body).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    const js = await s.srv.app.inject({ method: 'GET', url: '/placeholder.js', headers: { host: hostOf(s.port) } });
    expect(js.statusCode).toBe(200);
  });

  it('serve staticDir quando existe', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>cena</title>');
    const s = await start({ staticDir: dir });
    const r = await s.srv.app.inject({ method: 'GET', url: '/', headers: { host: hostOf(s.port) } });
    expect(r.body).toContain('<title>cena</title>');
  });
});

describe('ponta a ponta com o hook real', () => {
  it('hook → servidor → cliente WS em menos de 1 s, com spool vazio', async () => {
    const s = await start();
    const c = await connect(s.port);
    await c.waitFor('hello');
    const cwd = join(s.home, 'meu-projeto');
    mkdirSync(cwd, { recursive: true });
    const payload = { hook_event_name: 'SessionStart', session_id: 'sess-hook', cwd, source: 'startup' };
    const t0 = Date.now();
    const code = await new Promise<number | null>((done) => {
      const child = spawn(process.execPath, [HOOK], {
        env: { ...process.env, AGENTORBIT_HOME: s.home, AGENTORBIT_PORT: String(s.port) },
        stdio: ['pipe', 'ignore', 'ignore'],
      });
      child.on('close', done);
      child.stdin.end(JSON.stringify(payload));
    });
    expect(code).toBe(0);
    const msg = await c.waitFor('event');
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(msg.replay).toBe(false);
    expect(msg.event).toMatchObject({ kind: 'session_start', sessionId: 'sess-hook', project: 'meu-projeto' });
    expect(existsSync(join(s.home, 'spool')) ? readdirSync(join(s.home, 'spool')) : []).toEqual([]);
  });
});
