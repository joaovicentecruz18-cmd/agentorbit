// Comando `app`: abre o AgentOrbit como um aplicativo do PC.
// 1. Se ninguém subiu o servidor, sobe aqui mesmo (este processo vira o "dono").
// 2. Abre a janela própria (Chrome ou Edge em modo --app, com perfil separado).
// 3. O dono encerra o servidor quando a janela fecha e nenhuma aba ficou conectada.
// Sem servidor no ar os hooks continuam gravando no spool, que é drenado na próxima abertura.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Paths } from '../core/paths.ts';
import { appWindowArgs, findBrowser } from './browser.ts';
import { probe, type ProbeResult } from './probe.ts';

export type BrowserProc = {
  once(event: 'spawn', fn: () => void): unknown;
  once(event: 'error', fn: (err: Error) => void): unknown;
  once(event: 'exit', fn: (code: number | null) => void): unknown;
  unref?(): void;
};

export type OwnedServer = { clients(): number; close(): Promise<void> };

export type AppOptions = {
  port: number;
  uiBuilt: boolean;
  windowProfile: string;
  probe: (port: number) => Promise<ProbeResult>;
  startServer: () => Promise<OwnedServer | 'in-use'>;
  findBrowser: () => string | null;
  launch: (exe: string, args: string[]) => BrowserProc;
  log: (msg: string) => void;
  /** Quanto tempo sem nenhuma aba conectada, depois de a janela fechar, até desligar. */
  idleMs?: number;
  tickMs?: number;
  signal?: AbortSignal;
};

export type AppResult = { code: number; message?: string; owner: boolean };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runApp(o: AppOptions): Promise<AppResult> {
  const url = `http://127.0.0.1:${o.port}`;
  if (!o.uiBuilt) return fail('A interface não está compilada. Na pasta do AgentOrbit, rode: npm run build');
  const exe = o.findBrowser();
  if (!exe) return fail('Chrome ou Edge não encontrado. Instale um deles ou aponte AGENTORBIT_BROWSER para o executável.');

  let server: OwnedServer | null = null;
  let found = await o.probe(o.port);
  if (found === 'free') {
    const started = await o.startServer();
    if (started === 'in-use') found = await o.probe(o.port); // outra abertura ganhou a corrida
    else server = started;
  }
  if (!server && found !== 'agentorbit') {
    return fail(`A porta ${o.port} está ocupada por outro programa. Troque a porta em ~/.agentorbit/config.json ({"port": 4748}).`);
  }
  o.log(server ? `servidor iniciado em ${url}` : `servidor já estava no ar em ${url}`);

  const firstRun = !existsSync(o.windowProfile);
  const browser = o.launch(exe, appWindowArgs(url, o.windowProfile, firstRun));
  const exited = new Promise<void>((done) => browser.once('exit', () => done()));
  const spawnError = await new Promise<Error | null>((done) => {
    browser.once('spawn', () => done(null));
    browser.once('error', (err) => done(err));
  });
  if (spawnError) {
    await server?.close();
    return fail(`Não consegui abrir ${exe}: ${spawnError.message}`, !!server);
  }
  o.log(`janela aberta (${exe}${firstRun ? ', primeira vez' : ''})`);

  if (!server) {
    browser.unref?.();
    return { code: 0, owner: false };
  }

  // Dono do servidor: espera a janela fechar e as abas desconectarem.
  const aborted = new Promise<void>((done) => o.signal?.addEventListener('abort', () => done(), { once: true }));
  await Promise.race([exited, aborted]);
  if (!o.signal?.aborted) o.log('janela fechada');
  const idleMs = o.idleMs ?? 10_000;
  const tickMs = o.tickMs ?? 1000;
  let idleSince = Date.now();
  while (!o.signal?.aborted) {
    if (server.clients() > 0) idleSince = Date.now();
    else if (Date.now() - idleSince >= idleMs) break;
    await Promise.race([sleep(tickMs), aborted]);
  }
  await server.close();
  o.log('servidor encerrado');
  return { code: 0, owner: true };

  function fail(message: string, owner = false): AppResult {
    o.log(`erro: ${message}`);
    return { code: 1, message, owner };
  }
}

// ---------- ligação com o sistema real ----------

const ROOT = resolve(import.meta.dirname, '../..');
const LOG_MAX = 512 * 1024;

/** Pasta do perfil da janela (cache do navegador, tamanho e posição da janela). */
export function windowProfileDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.LOCALAPPDATA ?? join(env.USERPROFILE ?? '.', 'AppData', 'Local');
  return join(base, 'AgentOrbit', 'janela');
}

function fileLogger(file: string, echo: boolean): (msg: string) => void {
  return (msg) => {
    if (echo) console.log(msg);
    try {
      mkdirSync(dirname(file), { recursive: true });
      if (existsSync(file) && statSync(file).size > LOG_MAX) renameSync(file, `${file}.1`);
      appendFileSync(file, `${new Date().toISOString()} ${msg}\n`);
    } catch {
      // log é só diagnóstico: nunca derruba o app
    }
  };
}

export async function runAppCli(opts: { port: number; paths: Paths }): Promise<number> {
  const log = fileLogger(join(opts.paths.home, 'app.log'), process.stdout.isTTY === true);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const result = await runApp({
    port: opts.port,
    uiBuilt: existsSync(join(ROOT, 'dist', 'index.html')),
    windowProfile: windowProfileDir(),
    probe,
    findBrowser: () => findBrowser(),
    launch: (exe, args) => spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false }),
    log,
    signal: controller.signal,
    startServer: async () => {
      const { loadConfig } = await import('../server/config.ts');
      const { createServer } = await import('../server/server.ts');
      const server = createServer({ paths: opts.paths, port: opts.port, simulate: false, config: loadConfig(opts.paths.config) });
      try {
        await server.listen();
      } catch (err) {
        await server.close();
        if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') return 'in-use';
        throw err;
      }
      return { clients: () => server.hub.size, close: () => server.close() };
    },
  });
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
  if (result.message) console.error(result.message);
  return result.code;
}
