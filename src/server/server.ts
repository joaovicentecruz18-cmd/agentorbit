// Servidor Fastify: /ingest (hook), /stream (WebSocket), /api/*, estáticos.
// Segurança: só 127.0.0.1, checagem de Host e Origin, sem CORS, cabeçalhos restritivos.
import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  agentDescriptions,
  catalogViews,
  readCatalogDir,
  readSkillsDir,
  setAgentDescriptions,
  setSkillDescriptions,
  skillViews,
  syncCatalog,
  syncSkills,
} from '../core/catalog.ts';
import { openDb, type Db } from '../core/db.ts';
import { applyEvent, reapStaleSkills, reapStaleTasks } from '../core/ingest.ts';
import type { Paths } from '../core/paths.ts';
import { drainSpool } from '../core/spool.ts';
import { applyStrict } from '../core/strict.ts';
import type { WireEvent } from '../../hook/sanitize.mjs';
import { PROTOCOL_VERSION, type ConfigResponse, type Snapshot } from '../shared/protocol.ts';
import { parseConfigPatch, persistConfigPatch, type Config } from './config.ts';
import { createHub, type Hub } from './hub.ts';
import type { SimProfile, Simulator } from './simulate.ts';
import { agentViews, buildSnapshot, clientConfig, eventsPerMin, taskViews } from './state.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const PLACEHOLDER_DIR = resolve(import.meta.dirname, 'placeholder');
const INGEST_BODY_LIMIT = 64 * 1024;
const CONFIG_BODY_LIMIT = 4 * 1024;

export type ServerOptions = {
  paths: Paths;
  port: number;
  simulate: boolean;
  config: Config;
  devOrigins?: string[];
  staticDir?: string;
  drainIntervalMs?: number;
  reapIntervalMs?: number;
  statsIntervalMs?: number;
  /** Pasta ~/.claude (padrão: AGENTORBIT_CLAUDE_HOME ou ~/.claude). Os agentes ficam em <claudeHome>/agents. */
  claudeHome?: string;
  catalogIntervalMs?: number;
  simulator?: (emit: (ev: WireEvent) => void) => Simulator;
  simProfile?: SimProfile;
  now?: () => number;
};

export type AgentOrbitServer = {
  app: FastifyInstance;
  db: Db;
  hub: Hub;
  listen(): Promise<{ port: number }>;
  close(): Promise<void>;
};

export function createServer(opts: ServerOptions): AgentOrbitServer {
  const now = opts.now ?? Date.now;
  const { config, simulate } = opts;
  const db = openDb(opts.paths.db);
  const hub = createHub(db);
  const app = Fastify({ logger: false, bodyLimit: INGEST_BODY_LIMIT, forceCloseConnections: true });
  let port = opts.port;
  app.server.on('listening', () => {
    port = (app.server.address() as AddressInfo).port;
  });

  const hosts = () => new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const origins = () => new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`, ...(opts.devOrigins ?? [])]);
  const csp = () =>
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      `connect-src 'self' ws://127.0.0.1:${port} ws://localhost:${port}`,
      "worker-src 'self' blob:",
      "frame-ancestors 'none'",
    ].join('; ');

  // Proteção contra DNS rebinding + regras de /ingest e /stream, antes de qualquer rota.
  app.addHook('onRequest', async (req, reply) => {
    if (!hosts().has(String(req.headers.host ?? '').toLowerCase())) return reply.code(403).send({ error: 'host não permitido' });
    const path = req.url.split('?')[0];
    if (path === '/ingest' && req.method === 'POST') {
      if (req.headers['x-agentorbit'] !== '1') return reply.code(403).send({ error: 'cabeçalho X-AgentOrbit ausente' });
      if (req.headers.origin !== undefined) return reply.code(403).send({ error: 'origem de navegador não permitida' });
      if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
        return reply.code(415).send({ error: 'content-type deve ser application/json' });
      }
    } else if (path === '/api/config' && req.method === 'POST') {
      // vem do HUD no navegador: Origin obrigatório e permitido (sem CORS)
      const origin = req.headers.origin;
      if (typeof origin !== 'string' || !origins().has(origin)) return reply.code(403).send({ error: 'origem não permitida' });
      if (req.headers['x-agentorbit'] !== '1') return reply.code(403).send({ error: 'cabeçalho X-AgentOrbit ausente' });
      if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
        return reply.code(415).send({ error: 'content-type deve ser application/json' });
      }
    } else if (path === '/stream') {
      const origin = req.headers.origin;
      if (typeof origin !== 'string' || !origins().has(origin)) {
        // recusa antes do upgrade: encerra o socket (o plugin de WebSocket só o faz nas rotas que ele alcança)
        reply.raw.once('finish', () => req.raw.socket.destroy());
        return reply.code(403).header('connection', 'close').send({ error: 'origem não permitida' });
      }
    }
  });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    reply.header('content-security-policy', csp());
  });

  const snapshot = (): Snapshot => buildSnapshot(db, { simulate, config, now: now() });

  app.post('/ingest', { bodyLimit: INGEST_BODY_LIMIT }, async (req, reply) => {
    if (simulate) return reply.code(503).send({ error: 'servidor em modo simulação: evento não gravado' });
    const body = config.strict ? applyStrict(req.body) : req.body;
    const result = applyEvent(db, body, now());
    if (!result) return reply.code(400).send({ error: 'evento inválido' });
    if (!result.duplicate) hub.onApplied(result, false);
    return reply.code(204).send();
  });

  // Ajustes do HUD. Persiste primeiro (se falhar, nada muda); na simulação só em memória,
  // porque o config.json é lido pelo hook real.
  app.post('/api/config', { bodyLimit: CONFIG_BODY_LIMIT }, async (req, reply) => {
    const patch = parseConfigPatch(req.body);
    if (!patch) return reply.code(400).send({ error: 'ajuste inválido' });
    if (!simulate) {
      try {
        persistConfigPatch(opts.paths.config, patch);
      } catch {
        return reply.code(500).send({ error: 'não foi possível gravar config.json (arquivo corrompido ou sem permissão)' });
      }
    }
    Object.assign(config, patch);
    const response: ConfigResponse = { config: clientConfig(config), persisted: !simulate };
    hub.broadcast({ type: 'config', ...response });
    return response;
  });

  app.get('/health', async () => ({ ok: true, app: 'agentorbit', simulate, protocol: PROTOCOL_VERSION }));
  app.get('/api/snapshot', async () => snapshot());
  app.get('/api/latency', async () => hub.latencyStats());

  const staticDir = opts.staticDir ?? resolve(ROOT, 'dist');
  const root = existsSync(staticDir) ? staticDir : PLACEHOLDER_DIR;

  let started = false;
  let closed = false;
  let simulator: Simulator | undefined;
  const timers: NodeJS.Timeout[] = [];

  const ready = (async () => {
    await app.register(fastifyWebsocket);
    app.get('/stream', { websocket: true }, (socket) => {
      hub.add(socket);
      socket.on('message', (data: unknown) => hub.handleMessage(data));
      socket.on('close', () => hub.remove(socket));
      socket.on('error', () => hub.remove(socket));
      socket.send(JSON.stringify({ type: 'hello', protocol: PROTOCOL_VERSION, snapshot: snapshot() }));
    });
    await app.register(fastifyStatic, { root });
  })();

  function drain(): void {
    try {
      drainSpool(db, opts.paths.spool, { now, strict: () => config.strict, onApplied: (r) => hub.onApplied(r, true) });
    } catch {
      // spool com problema não derruba o servidor
    }
  }

  // Catálogo dos agentes e das skills instalados (nome, modelo e descrição; a descrição só em memória).
  // Nunca roda na simulação (dados reais fora do simulate.db).
  function refreshCatalog(broadcast = false): void {
    if (simulate || closed) return;
    try {
      const claudeHome = opts.claudeHome ?? (process.env.AGENTORBIT_CLAUDE_HOME || join(homedir(), '.claude'));
      const defs = readCatalogDir(join(claudeHome, 'agents'));
      if (defs) {
        const before = agentDescriptions(db);
        if (syncCatalog(db, defs, now()) && broadcast) {
          hub.broadcast({ type: 'catalog', catalog: catalogViews(db) });
          // planetas cuja descrição mudou: o AgentView carrega a descrição, então também sai de novo
          const after = agentDescriptions(db);
          const changed = [...new Set([...before.keys(), ...after.keys()])].filter((n) => before.get(n) !== after.get(n));
          const planets = agentViews(db, changed);
          if (planets.length > 0) hub.broadcast({ type: 'update', agents: planets, tasks: [] });
        }
      }
      const skills = readSkillsDir(join(claudeHome, 'skills'));
      if (skills && syncSkills(db, skills, now()) && broadcast) hub.broadcast({ type: 'skills', skills: skillViews(db) });
    } catch {
      // tenta de novo no próximo ciclo
    }
  }

  async function listen(): Promise<{ port: number }> {
    await ready;
    if (simulate) {
      // a pasta real nunca é lida na simulação: as descrições vêm dos agentes e skills fictícios
      const sim = await import('./simulate.ts');
      setAgentDescriptions(db, Object.entries(sim.SIM_AGENT_DESCRIPTIONS));
      setSkillDescriptions(db, Object.entries(sim.SIM_SKILL_DESCRIPTIONS));
    }
    await app.listen({ host: '127.0.0.1', port: opts.port });
    started = true;
    if (!simulate) {
      refreshCatalog();
      timers.push(setInterval(() => refreshCatalog(true), opts.catalogIntervalMs ?? 15_000));
      drain();
      timers.push(setInterval(drain, opts.drainIntervalMs ?? 2000));
    } else {
      const emit = (ev: WireEvent): void => {
        const r = applyEvent(db, config.strict ? applyStrict(ev) : ev, now());
        if (r && !r.duplicate) hub.onApplied(r, false);
      };
      if (opts.simulator) simulator = opts.simulator(emit);
      else {
        const { createSimulator } = await import('./simulate.ts');
        simulator = createSimulator({ emit, profile: opts.simProfile });
      }
      simulator.start();
    }
    timers.push(
      setInterval(() => {
        try {
          const stale = reapStaleSkills(db, now(), config.staleTaskMs);
          if (stale.length > 0) hub.broadcast({ type: 'skills', skills: skillViews(db) });
          const ids = reapStaleTasks(db, now(), config.staleTaskMs);
          if (ids.length === 0) return;
          const tasks = taskViews(db, ids);
          hub.broadcast({ type: 'update', agents: agentViews(db, [...new Set(tasks.map((t) => t.agent))]), tasks });
        } catch {
          // tenta de novo no próximo ciclo
        }
      }, opts.reapIntervalMs ?? 60_000),
      setInterval(() => {
        try {
          hub.broadcast({ type: 'stats', serverTime: now(), eventsPerMin: eventsPerMin(db, now()) });
        } catch {
          // idem
        }
      }, opts.statsIntervalMs ?? 1000),
    );
    return { port };
  }

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    for (const t of timers) clearInterval(t);
    simulator?.stop();
    hub.closeAll();
    await ready.catch(() => undefined);
    if (started) await app.close();
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      // melhor esforço
    }
    if (db.isOpen) db.close();
  }

  return { app, db, hub, listen, close };
}
