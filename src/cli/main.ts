// CLI do AgentOrbit: agentorbit install | uninstall | start | status | drain
// Opções: --dry-run, --port <n>, --simulate, --profile, --dev, --settings <caminho> (padrão ~/.claude/settings.json)
import { existsSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { HOOK_EVENTS } from '../../hook/sanitize.mjs';
import { openDb } from '../core/db.ts';
import { resolvePaths } from '../core/paths.ts';
import { drainSpool, spoolStats } from '../core/spool.ts';
import { install, uninstall } from './install.ts';
import { isOurHandler, isObject, parseSettings } from './settings.ts';

export const HOOK_PATH = resolve(import.meta.dirname, '../../hook/agentorbit-hook.mjs');
const DEFAULT_PORT = 4747;

const HELP = `AgentOrbit — observatório 3D dos agentes do Claude Code

Uso: agentorbit <comando> [opções]

Comandos:
  install     instala os hooks no settings.json do Claude Code (com backup)
  uninstall   remove os hooks e restaura o settings.json original
  status      servidor, hooks, spool e eventos por minuto
  drain       grava no banco os eventos guardados no spool
  start       sobe o servidor (HTTP + WebSocket) em 127.0.0.1

Opções:
  --dry-run          mostra o diff sem gravar nada
  --port <n>         porta do servidor (padrão 4747)
  --simulate         usa o banco de simulação (~/.agentorbit/simulate.db)
  --profile <p>      perfil do simulador: normal | carga (só com --simulate)
  --dev              (start) aceita o servidor de desenvolvimento do Vite (porta 5173)
  --settings <arq>   settings.json alternativo (padrão ~/.claude/settings.json)
`;

export async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      'dry-run': { type: 'boolean', default: false },
      simulate: { type: 'boolean', default: false },
      port: { type: 'string' },
      dev: { type: 'boolean', default: false },
      profile: { type: 'string' },
      settings: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const command = positionals[0];
  const paths = resolvePaths({ simulate: values.simulate });
  const settingsPath = values.settings ? resolve(values.settings) : join(homedir(), '.claude', 'settings.json');
  const port = values.port ? Number(values.port) : readPort(paths.config);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`Porta inválida: ${values.port}`);
    return 2;
  }

  switch (command) {
    case 'install': {
      if (!existsSync(HOOK_PATH)) {
        console.error(`Script do hook não encontrado: ${HOOK_PATH}`);
        return 1;
      }
      const r = install({ settingsPath, nodePath: process.execPath, hookPath: HOOK_PATH, backupsDir: paths.backups, dryRun: values['dry-run'] });
      return report(r.status, r.diff, values['dry-run'], settingsPath, r.backupPath);
    }
    case 'uninstall': {
      const r = uninstall({ settingsPath, backupsDir: paths.backups, dryRun: values['dry-run'] });
      const code = report(r.status, r.diff, values['dry-run'], settingsPath, r.backupPath);
      if (r.restoredFrom) console.log(`Restaurado byte a byte de: ${r.restoredFrom}`);
      return code;
    }
    case 'start':
      return start({ port, simulate: values.simulate, dev: values.dev, profile: values.profile, paths });
    case 'status':
      return status(settingsPath, port, paths);
    case 'drain': {
      const db = openDb(paths.db);
      try {
        const { loadConfig } = await import('../server/config.ts');
        const cfg = loadConfig(paths.config);
        const r = drainSpool(db, paths.spool, { strict: () => cfg.strict });
        console.log(`Spool drenado: ${r.applied} novos, ${r.duplicates} duplicados, ${r.invalid} inválidos.`);
      } finally {
        db.close();
      }
      return 0;
    }
    case undefined:
    case 'help':
      console.log(HELP);
      return values.help || command === 'help' ? 0 : 2;
    default:
      console.error(`Comando desconhecido: ${command}\n\n${HELP}`);
      return 2;
  }
}

function readPort(configFile: string): number {
  try {
    const cfg: unknown = JSON.parse(readFileSync(configFile, 'utf8'));
    if (isObject(cfg) && Number.isInteger(cfg.port)) return cfg.port as number;
  } catch {
    // sem config: padrão
  }
  return DEFAULT_PORT;
}

function report(status: string, diff: string, dryRun: boolean, settingsPath: string, backupPath?: string): number {
  const labels: Record<string, string> = {
    installed: 'Hooks instalados',
    updated: 'Hooks atualizados',
    unchanged: 'Nada a fazer: hooks já instalados e iguais',
    uninstalled: 'Hooks removidos',
    'not-installed': 'Nada a fazer: hooks do AgentOrbit não estão instalados',
  };
  const label = labels[status] ?? status;
  if (dryRun) {
    console.log(`[dry-run] ${settingsPath}\n`);
    console.log(diff || '(sem mudanças)');
    console.log(`\n[dry-run] ${label.replace(/^Hooks /, 'Hooks seriam ')}. Nada foi gravado.`);
  } else {
    console.log(`${label}: ${settingsPath}`);
    if (backupPath) console.log(`Backup: ${backupPath}`);
  }
  return 0;
}

type HookCheck = { events: number; missing: string[]; nodeOk: boolean; hookOk: boolean; error?: string };

export function checkHooks(settingsPath: string): HookCheck {
  const res: HookCheck = { events: 0, missing: [], nodeOk: true, hookOk: true };
  let value: Record<string, unknown>;
  try {
    value = existsSync(settingsPath) ? parseSettings(readFileSync(settingsPath, 'utf8')).value : {};
  } catch (err) {
    return { ...res, missing: [...HOOK_EVENTS], error: (err as Error).message };
  }
  const hooks = isObject(value.hooks) ? value.hooks : {};
  for (const event of HOOK_EVENTS) {
    const groups = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : [];
    const ours = groups
      .flatMap((g) => (isObject(g) && Array.isArray(g.hooks) ? (g.hooks as unknown[]) : []))
      .find((h) => isOurHandler(h));
    if (!ours || !isObject(ours)) {
      res.missing.push(event);
      continue;
    }
    res.events++;
    if (typeof ours.command !== 'string' || !existsSync(ours.command)) res.nodeOk = false;
    const args = Array.isArray(ours.args) ? ours.args : [];
    if (!args.some((a) => typeof a === 'string' && existsSync(a))) res.hookOk = false;
  }
  return res;
}

async function probe(port: number): Promise<'agentorbit' | 'other' | 'free'> {
  return new Promise((done) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 1000 }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => {
        try {
          done((JSON.parse(body) as { app?: unknown }).app === 'agentorbit' ? 'agentorbit' : 'other');
        } catch {
          done('other');
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      done('other');
    });
    req.on('error', (err) => done((err as NodeJS.ErrnoException).code === 'ECONNREFUSED' ? 'free' : 'other'));
  });
}

type StartOptions = { port: number; simulate: boolean; dev: boolean; profile: string | undefined; paths: ReturnType<typeof resolvePaths> };

async function start(o: StartOptions): Promise<number> {
  const url = `http://127.0.0.1:${o.port}`;
  const found = await probe(o.port);
  if (found === 'agentorbit') {
    console.log(`AgentOrbit já está rodando em ${url}`);
    return 0;
  }
  if (found === 'other') {
    console.error(`A porta ${o.port} está ocupada por outro programa. Use --port <n> ou libere a porta.`);
    return 1;
  }
  if (o.profile !== undefined && o.profile !== 'normal' && o.profile !== 'carga') {
    console.error(`Perfil inválido: ${o.profile} (use normal ou carga)`);
    return 2;
  }
  if (o.simulate) resetSimulateDb(o.paths.db);
  // Import dinâmico: os outros comandos não precisam carregar o Fastify.
  const { loadConfig } = await import('../server/config.ts');
  const { createServer } = await import('../server/server.ts');
  const server = createServer({
    paths: o.paths,
    port: o.port,
    simulate: o.simulate,
    config: loadConfig(o.paths.config),
    devOrigins: o.dev ? ['http://127.0.0.1:5173', 'http://localhost:5173'] : undefined,
    simProfile: o.profile as 'normal' | 'carga' | undefined,
  });
  try {
    await server.listen();
  } catch (err) {
    await server.close();
    console.error((err as NodeJS.ErrnoException).code === 'EADDRINUSE' ? `A porta ${o.port} está ocupada por outro programa.` : `Falha ao subir o servidor: ${(err as Error).message}`);
    return 1;
  }
  console.log(`AgentOrbit rodando em ${url}`);
  if (o.simulate) console.log('MODO SIMULAÇÃO — banco separado');
  await new Promise<void>((done) => {
    const stop = () => done();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  await server.close();
  return 0;
}

function ping(port: number): Promise<boolean> {
  return new Promise((done) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 300 }, (res) => {
      res.resume();
      done(res.statusCode === 200);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => done(false));
  });
}

async function status(settingsPath: string, port: number, paths: ReturnType<typeof resolvePaths>): Promise<number> {
  const online = await ping(port);
  const hooks = checkHooks(settingsPath);
  const spool = spoolStats(paths.spool);
  console.log(`Servidor   ${online ? `no ar em http://127.0.0.1:${port}` : `fora do ar (porta ${port})`}`);
  if (hooks.error) console.log(`Hooks      erro ao ler ${settingsPath}: ${hooks.error}`);
  else if (hooks.events === 0) console.log(`Hooks      não instalados (${settingsPath})`);
  else {
    const partial = hooks.missing.length ? `; faltando: ${hooks.missing.join(', ')}` : '';
    console.log(`Hooks      ${hooks.events}/${HOOK_EVENTS.length} eventos${partial}`);
    if (!hooks.nodeOk) console.log('           ATENÇÃO: o node.exe configurado não existe mais. Rode install de novo.');
    if (!hooks.hookOk) console.log('           ATENÇÃO: o script do hook não existe mais nesse caminho. Rode install de novo.');
  }
  console.log(`Spool      ${spool.files} evento(s), ${(spool.bytes / 1024).toFixed(1)} KB`);
  if (existsSync(paths.db)) {
    const db = openDb(paths.db);
    try {
      const since = Date.now() - 5 * 60_000;
      const recent = (db.prepare('SELECT COUNT(*) AS n FROM events WHERE ts >= ?').get(since) as { n: number }).n;
      const total = (db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n;
      const agents = (db.prepare('SELECT COUNT(*) AS n FROM agents').get() as { n: number }).n;
      console.log(`Eventos    ${(recent / 5).toFixed(1)}/min (últimos 5 min), ${total} no total; ${agents} planeta(s)`);
    } finally {
      db.close();
    }
  } else {
    console.log(`Banco      ainda não criado (${paths.db})`);
  }
  return 0;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`Erro: ${(err as Error).message}`);
      process.exit(1);
    },
  );
}

/**
 * A simulação começa do zero a cada `start --simulate`: tarefas que ficaram "em execução"
 * numa simulação anterior virariam luas paradas. Só apaga um arquivo chamado simulate.db
 * (e o -wal/-shm dele); o banco real nunca passa por aqui. Arquivo em uso: segue com ele.
 */
export function resetSimulateDb(file: string): void {
  if (basename(file) !== 'simulate.db') return;
  for (const f of [file, `${file}-wal`, `${file}-shm`]) {
    try {
      rmSync(f, { force: true });
    } catch {
      // aberto por outro processo (outra simulação): reaproveita
    }
  }
}
