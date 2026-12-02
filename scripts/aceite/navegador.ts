// Aceite no navegador real (PROMPT.md §7): FPS com a carga simulada e latência evento → tela.
// Abre o Chrome (ou Edge) com perfil temporário e o controla pelo DevTools Protocol, usando
// só fetch/WebSocket nativos do Node. Tudo roda num AGENTORBIT_HOME temporário: o banco real,
// o config real e o ~/.claude ficam intocados.
//
//   node scripts/aceite/navegador.ts fps [--segundos 60] [--janela]
//   node scripts/aceite/navegador.ts latencia [--eventos 60]
//
// A janela precisa ficar visível durante a medição (o navegador para de desenhar abas ocultas).
// Requer `npm run build` antes (o servidor serve dist/).
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(import.meta.dirname, '../..');
const CLI = path.join(ROOT, 'src/cli/main.ts');
const HOOK = path.join(ROOT, 'hook/agentorbit-hook.mjs');
const OUT = path.join(ROOT, 'docs/aceite');

const BROWSERS = [
  path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Google/Chrome/Application/chrome.exe'),
  path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Google/Chrome/Application/chrome.exe'),
  path.join(process.env.LOCALAPPDATA ?? '', 'Google/Chrome/Application/chrome.exe'),
  path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe'),
  path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Microsoft/Edge/Application/msedge.exe'),
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] as number;
}

const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

// ---------- servidor isolado ----------

type Server = { port: number; url: string; proc: ChildProcess; home: string; log: () => string };

export async function startServer(home: string, simulate: boolean): Promise<Server> {
  const port = await freePort();
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port }));
  const args = [CLI, 'start', '--port', String(port), ...(simulate ? ['--simulate', '--profile', 'carga'] : [])];
  const proc = spawn(process.execPath, args, {
    cwd: ROOT,
    env: { ...process.env, AGENTORBIT_HOME: home, AGENTORBIT_CLAUDE_HOME: path.join(home, 'claude') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  proc.stdout?.on('data', (d) => (out += d));
  proc.stderr?.on('data', (d) => (out += d));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (proc.exitCode !== null) throw new Error(`servidor saiu (${proc.exitCode}): ${out}`);
    try {
      const r = await fetch(`${url}/health`);
      if (r.ok) return { port, url, proc, home, log: () => out };
    } catch {
      // ainda subindo
    }
    await sleep(100);
  }
  proc.kill();
  throw new Error(`servidor não respondeu: ${out}`);
}

export async function stopProc(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null) return;
  const done = new Promise((r) => proc.once('exit', r));
  proc.kill();
  await Promise.race([done, sleep(3000)]);
}

// ---------- navegador via CDP ----------

type Cdp = { send: (method: string, params?: object) => Promise<any>; close: () => void };

function connectCdp(wsUrl: string): Promise<Cdp> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>();
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      const p = msg.id !== undefined ? pending.get(msg.id) : undefined;
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error) p.fail(new Error(msg.error.message));
      else p.ok(msg.result);
    };
    ws.onerror = () => reject(new Error(`CDP: falha ao conectar em ${wsUrl}`));
    ws.onopen = () =>
      resolve({
        send: (method, params = {}) =>
          new Promise((ok, fail) => {
            const n = ++id;
            pending.set(n, { ok, fail });
            ws.send(JSON.stringify({ id: n, method, params }));
          }),
        close: () => ws.close(),
      });
  });
}

type Browser = { exe: string; version: string; page: Cdp; evaluate: <T>(expr: string) => Promise<T>; close: () => Promise<void> };

export async function launchBrowser(url: string, windowed: boolean): Promise<Browser> {
  const exe = BROWSERS.find((p) => existsSync(p));
  if (!exe) throw new Error('Chrome/Edge não encontrado');
  const profile = mkdtempSync(path.join(os.tmpdir(), 'agentorbit-chrome-'));
  const args = [
    `--user-data-dir=${profile}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-features=CalculateNativeWinOcclusion,Translate',
    '--window-position=0,0',
    windowed ? '--window-size=1600,900' : '--start-fullscreen',
    `--app=${url}`,
  ];
  const proc = spawn(exe, args, { stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort');
  let port = 0;
  for (let i = 0; i < 150 && !port; i++) {
    await sleep(100);
    if (existsSync(portFile)) port = Number(readFileSync(portFile, 'utf8').split(/\r?\n/)[0]);
  }
  if (!port) throw new Error('navegador não abriu a porta de depuração');
  const base = `http://127.0.0.1:${port}`;
  const version = (await (await fetch(`${base}/json/version`)).json()) as { Browser: string; webSocketDebuggerUrl: string };
  type Target = { url: string; type: string; webSocketDebuggerUrl: string };
  let target: Target | undefined;
  for (let i = 0; i < 100 && !target; i++) {
    const list = (await (await fetch(`${base}/json/list`)).json()) as Target[];
    target = list.find((t) => t.type === 'page' && t.url.startsWith(url.split('?')[0]!));
    if (!target) await sleep(100);
  }
  if (!target) throw new Error('aba do AgentOrbit não encontrada');
  const page = await connectCdp(target.webSocketDebuggerUrl);
  const evaluate = async <T>(expression: string): Promise<T> => {
    const r = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`avaliação falhou: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value as T;
  };
  return {
    exe,
    version: version.Browser,
    page,
    evaluate,
    close: async () => {
      page.close();
      try {
        const b = await connectCdp(version.webSocketDebuggerUrl);
        await Promise.race([b.send('Browser.close'), sleep(2000)]);
        b.close();
      } catch {
        // já fechado
      }
      await Promise.race([new Promise((r) => proc.once('exit', r)), sleep(5000)]);
      if (proc.exitCode === null) proc.kill();
      for (let i = 0; i < 10; i++) {
        try {
          rmSync(profile, { recursive: true, force: true });
          break;
        } catch {
          await sleep(300); // arquivos do perfil ainda presos
        }
      }
    },
  };
}

async function waitFor<T>(what: string, timeoutMs: number, probe: () => Promise<T | null | undefined | false>): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await probe().catch(() => null);
    if (v) return v;
    if (Date.now() > until) throw new Error(`tempo esgotado esperando ${what}`);
    await sleep(500);
  }
}

function ensureBuild(): void {
  const index = path.join(ROOT, 'dist/index.html');
  if (!existsSync(index)) throw new Error('dist/ ausente: rode `npm run build` antes');
  const age = (Date.now() - statSync(index).mtimeMs) / 60_000;
  if (age > 24 * 60) console.warn(`aviso: dist/ tem ${Math.round(age / 60)} h; rode \`npm run build\` se a interface mudou`);
}

function machine() {
  return {
    os: `${os.type()} ${os.release()}`,
    cpu: os.cpus()[0]?.model ?? '?',
    node: process.version,
  };
}

function save(name: string, data: object): string {
  mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, `${name}.json`);
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  return path.relative(ROOT, file);
}

// ---------- FPS ----------

type Bench = {
  state: string;
  avgFps: number;
  p1LowFps: number;
  p99FrameMs: number;
  frames: number;
  seconds: number;
  minPlanets: number;
  minMoons: number;
  [k: string]: unknown;
};

async function fps(seconds: number, windowed: boolean): Promise<boolean> {
  ensureBuild();
  const home = mkdtempSync(path.join(os.tmpdir(), 'agentorbit-aceite-fps-'));
  const server = await startServer(home, true);
  let browser: Browser | undefined;
  try {
    const url = `${server.url}/?q=alta&bench=${seconds}&planets=10&moons=27&warmup=5000`;
    console.log(`FPS: ${url} (${windowed ? 'janela 1600×900' : 'tela cheia'}) — não cubra a janela`);
    browser = await launchBrowser(url, windowed);
    const total = (seconds + 120) * 1000;
    let lastState = '';
    const result = await waitFor<Bench>('o fim da medição', total, async () => {
      const b = await browser!.evaluate<Bench | undefined>('window.__bench');
      if (b && b.state !== lastState) {
        lastState = b.state;
        console.log(`  ${b.state}: ${b.planets} planetas, ${b.moons} luas`);
      }
      return b?.state === 'pronto' ? b : null;
    });
    const ok = result.avgFps >= 60 && result.p1LowFps >= 50 && result.minPlanets >= 10 && result.minMoons >= 27;
    const file = save('fps', {
      criterio: '≥ 60 FPS médios em alta com 10 planetas e ~30 luas (perfil carga), 1% mais lento ≥ 50 FPS',
      ok,
      data: new Date().toISOString(),
      navegador: browser.version,
      maquina: machine(),
      resultado: {
        ...result,
        avgFps: round(result.avgFps),
        p1LowFps: round(result.p1LowFps),
        p99FrameMs: round(result.p99FrameMs, 2),
        seconds: round(result.seconds, 2),
      },
    });
    console.log(
      `FPS médio ${round(result.avgFps)} · 1% mais lento ${round(result.p1LowFps)} · p99 ${round(result.p99FrameMs, 2)} ms · ` +
        `${result.frames} quadros em ${round(result.seconds)} s · ${result.minPlanets} planetas / ≥${result.minMoons} luas → ${ok ? 'OK' : 'FALHOU'} (${file})`,
    );
    return ok;
  } finally {
    await browser?.close();
    await stopProc(server.proc);
    rmSync(home, { recursive: true, force: true });
  }
}

// ---------- latência ----------

type Summary = { p50: number; p95: number };
type Latency = { count: number; hookToServer: Summary; serverToRender: Summary; total: Summary };

function runHook(home: string, port: number, body: object): Promise<{ ms: number; code: number | null; out: string }> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const child = spawn(process.execPath, [HOOK], {
      env: { ...process.env, AGENTORBIT_HOME: home, AGENTORBIT_CLAUDE_HOME: path.join(home, 'claude'), AGENTORBIT_PORT: String(port) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ ms: performance.now() - t0, code, out }));
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(body));
  });
}

async function latencia(events: number): Promise<boolean> {
  ensureBuild();
  const home = mkdtempSync(path.join(os.tmpdir(), 'agentorbit-aceite-lat-'));
  mkdirSync(path.join(home, 'claude'), { recursive: true });
  const cwd = path.join(home, 'projeto-latencia');
  mkdirSync(cwd, { recursive: true });
  const server = await startServer(home, false);
  let browser: Browser | undefined;
  try {
    const url = `${server.url}/?q=alta&debug`;
    console.log(`Latência: ${url} — não cubra a janela`);
    const t0 = performance.now();
    browser = await launchBrowser(url, true);
    await waitFor('a conexão ao vivo', 30_000, () => browser!.evaluate<boolean>(`document.getElementById('connection')?.dataset.state === 'live'`));
    // Partida: do lançamento do navegador ao primeiro quadro desenhado (inclui compilar os shaders).
    await waitFor('o primeiro quadro', 60_000, () => browser!.evaluate<boolean>('(window.agentorbit?.world.fps.current ?? 0) > 0'));
    const firstFrameMs = performance.now() - t0;
    await waitFor('quadros estáveis', 30_000, () => browser!.evaluate<boolean>('window.agentorbit.world.fps.current >= 30'));
    await sleep(1000);

    const session = `lat-${Date.now().toString(36)}`;
    const base = { session_id: session, cwd };
    const hookMs: number[] = [];
    const bad: string[] = [];
    const fire = async (body: object) => {
      const r = await runHook(home, server.port, { ...base, ...body });
      hookMs.push(r.ms);
      if (r.code !== 0 || r.out) bad.push(`código ${r.code}, saída ${r.out.length} bytes`);
    };
    await fire({ hook_event_name: 'SessionStart', source: 'startup', model: 'claude-haiku-5-5' });
    await fire({ hook_event_name: 'UserPromptSubmit', prompt: 'medição de latência' });
    // Ritmo de uma sessão real: um evento a cada ~250 ms, alternando ferramentas do agente
    // principal e subagentes (cada subagente novo cria um planeta: inclui o custo de montá-lo).
    const tools = ['Read', 'Grep', 'Bash', 'Edit', 'Glob'];
    const agentTypes = ['Explore', 'general-purpose', 'Plan'];
    const step = async (body: object) => {
      await fire(body);
      await sleep(250);
    };
    for (let i = 0; hookMs.length < events; i++) {
      const tool = tools[i % tools.length]!;
      const id = `toolu_lat_${i}`;
      if (i % 4 === 3) {
        const agent_type = agentTypes[Math.floor(i / 4) % agentTypes.length]!;
        const agent_id = `agent-lat-${i}`;
        const sub = { agent_id, agent_type };
        await step({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: id, tool_input: { subagent_type: agent_type, description: 'medir latência' } });
        await step({ hook_event_name: 'SubagentStart', ...sub });
        await step({ hook_event_name: 'PreToolUse', tool_name: tool, tool_use_id: `${id}_s`, tool_input: {}, ...sub });
        await step({ hook_event_name: 'PostToolUse', tool_name: tool, tool_use_id: `${id}_s`, tool_input: {}, tool_response: {}, ...sub });
        await step({ hook_event_name: 'SubagentStop', ...sub });
        await step({ hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: id, tool_input: {}, tool_response: {} });
      } else {
        await step({ hook_event_name: 'PreToolUse', tool_name: tool, tool_use_id: id, tool_input: {} });
        await step({ hook_event_name: 'PostToolUse', tool_name: tool, tool_use_id: id, tool_input: {}, tool_response: {} });
      }
    }
    await fire({ hook_event_name: 'Stop' });
    await sleep(2000);

    const stats = (await (await fetch(`${server.url}/api/latency`)).json()) as Latency;
    const sorted = [...hookMs].sort((a, b) => a - b);
    const hook = { n: sorted.length, p50: round(percentile(sorted, 0.5)), p95: round(percentile(sorted, 0.95)), max: round(sorted.at(-1) ?? 0) };
    const sent = hookMs.length;
    const ok = stats.count >= sent && stats.total.p95 < 1000 && bad.length === 0;
    const file = save('latencia', {
      criterio: 'evento real → tela < 1 s (ts do hook → servidor → quadro desenhado), p95',
      ok,
      data: new Date().toISOString(),
      navegador: browser.version,
      maquina: machine(),
      eventosEnviados: sent,
      primeiroQuadroMs: round(firstFrameMs),
      latenciaMs: stats,
      processoDoHookMs: hook,
      falhasDoHook: bad,
      observacao:
        'total = ts gravado pelo hook → confirmação do navegador depois do primeiro quadro que desenhou o evento. ' +
        'processoDoHookMs = do spawn à saída do processo do hook (inclui a partida do Node); o Claude Code roda o hook em modo async.',
    });
    console.log(
      `Latência total p50 ${round(stats.total.p50)} ms · p95 ${round(stats.total.p95)} ms ` +
        `(hook→servidor p95 ${round(stats.hookToServer.p95)}, servidor→tela p95 ${round(stats.serverToRender.p95)}); ` +
        `${stats.count}/${sent} eventos; processo do hook p95 ${hook.p95} ms; primeiro quadro em ${round(firstFrameMs / 1000, 2)} s → ${ok ? 'OK' : 'FALHOU'} (${file})`,
    );
    return ok;
  } finally {
    await browser?.close();
    await stopProc(server.proc);
    rmSync(home, { recursive: true, force: true });
  }
}

// ---------- entrada ----------

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: { segundos: { type: 'string', default: '60' }, eventos: { type: 'string', default: '60' }, janela: { type: 'boolean', default: false } },
  });
  const cmd = positionals[0];
  const run = cmd === 'fps' ? fps(Number(values.segundos), values.janela) : cmd === 'latencia' ? latencia(Number(values.eventos)) : null;
  if (!run) {
    console.error('uso: node scripts/aceite/navegador.ts fps|latencia [--segundos 60] [--eventos 60] [--janela]');
    process.exit(2);
  }
  run.then(
    (ok) => process.exit(ok ? 0 : 1),
    (err) => {
      console.error(`erro: ${(err as Error).message}`);
      process.exit(1);
    },
  );
}
