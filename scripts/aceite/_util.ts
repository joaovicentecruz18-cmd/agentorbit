// Utilitários compartilhados pelos scripts de aceite (só módulos nativos + código do projeto).
// Regra: nada aqui toca o ~/.agentorbit real (exceto a auditoria somente-leitura em privacidade.ts)
// nem o ~/.claude/settings.json real.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { homedir, release, tmpdir, type } from 'node:os';
import { join, resolve } from 'node:path';
import { resolvePaths, type Paths } from '../../src/core/paths.ts';
import { loadConfig } from '../../src/server/config.ts';
import { createServer, type AgentOrbitServer } from '../../src/server/server.ts';

export const ROOT = resolve(import.meta.dirname, '../..');
export const HOOK = join(ROOT, 'hook', 'agentorbit-hook.mjs');
export const EVIDENCE_DIR = join(ROOT, 'docs', 'aceite');
export const REAL_HOME = join(homedir(), '.agentorbit');

export type Check = { name: string; ok: boolean; detail?: string };

export type Evidence = {
  name: string;
  critério: string;
  ok: boolean;
  geradoEm: string;
  ambiente: { node: string; so: string; plataforma: string };
  checks: Check[];
  dados: unknown;
};

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function tempRoot(name: string): string {
  return mkdtempSync(join(tmpdir(), `agentorbit-aceite-${name}-`));
}

export function cleanup(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // arquivo preso no Windows: o diretório é temporário, segue
  }
}

export function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const srv = net.createServer();
    srv.on('error', fail);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => ok(port));
    });
  });
}

/** Porta livre que nunca é 4747/4748 (portas do app real). */
export async function safePort(): Promise<number> {
  for (;;) {
    const p = await freePort();
    if (p !== 4747 && p !== 4748) return p;
  }
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] as number;
}

export function stats(values: number[]): { n: number; p50: number; p95: number; max: number; min: number; média: number } {
  const s = [...values].sort((a, b) => a - b);
  const r = (x: number) => Math.round(x * 10) / 10;
  return {
    n: s.length,
    min: r(s[0] ?? NaN),
    p50: r(percentile(s, 50)),
    p95: r(percentile(s, 95)),
    max: r(s[s.length - 1] ?? NaN),
    média: r(s.reduce((a, b) => a + b, 0) / (s.length || 1)),
  };
}

export function writeEvidence(ev: Omit<Evidence, 'geradoEm' | 'ambiente'>): Evidence {
  const full: Evidence = {
    ...ev,
    geradoEm: new Date().toISOString(),
    ambiente: { node: process.version, so: `${type()} ${release()}`, plataforma: `${process.platform}/${process.arch}` },
  };
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  writeFileSync(join(EVIDENCE_DIR, `${ev.name}.json`), JSON.stringify(full, null, 2) + '\n');
  return full;
}

/** Imprime o resumo curto e devolve o código de saída. */
export function finish(evidence: Evidence, linhas: string[]): number {
  console.log(`\n== ${evidence.name}: ${evidence.ok ? 'OK' : 'FALHOU'} — ${evidence.critério}`);
  for (const l of linhas) console.log(`   ${l}`);
  for (const c of evidence.checks) console.log(`   [${c.ok ? 'ok' : 'FALHA'}] ${c.name}${c.detail ? ` (${c.detail})` : ''}`);
  console.log(`   evidência: docs/aceite/${evidence.name}.json`);
  return evidence.ok ? 0 : 1;
}

export function check(checks: Check[], name: string, ok: boolean, detail?: string): void {
  checks.push(detail === undefined ? { name, ok } : { name, ok, detail });
}

// ------------------------------------------------------------------ hook

export type HookRun = { code: number | null; signal: string | null; stdoutBytes: number; stderrBytes: number; ms: number };

export type HookEnv = {
  /** AGENTORBIT_HOME (undefined = não define; '' = define vazio) */
  home?: string;
  claudeHome?: string;
  /** variáveis extras / sobrescritas (undefined remove) */
  extra?: Record<string, string | undefined>;
};

function hookEnv(e: HookEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.AGENTORBIT_PORT;
  delete env.AGENTORBIT_HOME;
  delete env.AGENTORBIT_SPOOL_MAX;
  if (e.home !== undefined) env.AGENTORBIT_HOME = e.home;
  env.AGENTORBIT_CLAUDE_HOME = e.claudeHome ?? join(tmpdir(), 'agentorbit-aceite-sem-claude');
  for (const [k, v] of Object.entries(e.extra ?? {})) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}

/**
 * Roda o hook real (node hook/agentorbit-hook.mjs) e mede do spawn até o fechamento.
 * input: string/Buffer = escrito no stdin; 'ignore' = stdin nulo; 'aberto' = stdin que nunca fecha.
 */
export function runHook(input: string | Buffer | 'ignore' | 'aberto', e: HookEnv): Promise<HookRun> {
  return new Promise((ok, fail) => {
    const t0 = performance.now();
    const child = spawn(process.execPath, [HOOK], {
      env: hookEnv(e),
      stdio: [input === 'ignore' ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = 0;
    let err = 0;
    child.stdout?.on('data', (d: Buffer) => (out += d.length));
    child.stderr?.on('data', (d: Buffer) => (err += d.length));
    child.on('error', fail);
    child.on('close', (code, signal) => ok({ code, signal, stdoutBytes: out, stderrBytes: err, ms: performance.now() - t0 }));
    if (child.stdin) {
      child.stdin.on('error', () => {});
      if (input !== 'aberto' && input !== 'ignore') child.stdin.end(input);
    }
  });
}

// ------------------------------------------------------------------ payloads reais de hook

let seq = 0;

/** Um payload de cada evento, no formato real do Claude Code (campos extras incluídos de propósito). */
export function samplePayloads(cwd: string, sessionId: string): Record<string, unknown>[] {
  seq++;
  const n = `${seq}${Math.random().toString(36).slice(2, 8)}`;
  const base = { session_id: sessionId, cwd, transcript_path: join(cwd, '..', 'transcript.jsonl'), permission_mode: 'default' };
  const agent = { agent_id: `ag${n}`, agent_type: 'Explore' };
  return [
    { ...base, hook_event_name: 'SessionStart', source: 'startup', model: 'claude-opus-5-5' },
    { ...base, hook_event_name: 'UserPromptSubmit', prompt: 'texto do prompt do usuário' },
    { ...base, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: `toolu_r${n}`, tool_input: { file_path: join(cwd, 'src', 'a.ts') } },
    { ...base, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_use_id: `toolu_r${n}`, tool_input: { file_path: join(cwd, 'src', 'a.ts') }, tool_response: { file: { content: 'conteúdo do arquivo' } }, duration_ms: 12 },
    { ...base, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: `toolu_a${n}`, tool_input: { subagent_type: 'Explore', description: 'Mapear o projeto', prompt: 'instruções do subagente', model: 'haiku' } },
    { ...base, hook_event_name: 'SubagentStart', ...agent },
    { ...base, hook_event_name: 'PreToolUse', tool_name: 'Grep', tool_use_id: `toolu_g${n}`, tool_input: { pattern: 'padrão de busca' }, ...agent },
    { ...base, hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: `toolu_b${n}`, tool_input: { command: 'ls -la', description: 'Listar arquivos' }, error: 'texto de erro', is_interrupt: false, duration_ms: 30, ...agent },
    { ...base, hook_event_name: 'SubagentStop', last_assistant_message: 'relatório final', ...agent },
    { ...base, hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: `toolu_a${n}`, tool_input: { subagent_type: 'Explore', description: 'Mapear o projeto' }, tool_response: { status: 'completed', agentId: agent.agent_id, resolvedModel: 'claude-haiku-5-5', content: 'resposta' }, duration_ms: 900 },
    { ...base, hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'mensagem', title: 'título' },
    { ...base, hook_event_name: 'Stop', last_assistant_message: 'fim do turno' },
    { ...base, hook_event_name: 'SessionEnd', reason: 'other' },
  ];
}

// ------------------------------------------------------------------ servidor de teste

export type TestServer = { server: AgentOrbitServer; port: number; paths: Paths; close: () => Promise<void> };

/** Sobe o servidor real num AGENTORBIT_HOME temporário, com config.json apontando para a porta. */
export async function startTestServer(home: string, port: number, extraConfig: Record<string, unknown> = {}): Promise<TestServer> {
  mkdirSync(home, { recursive: true });
  const paths = resolvePaths({ home });
  writeFileSync(paths.config, JSON.stringify({ port, ...extraConfig }, null, 2));
  const server = createServer({ paths, port, simulate: false, config: loadConfig(paths.config), drainIntervalMs: 500 });
  await server.listen();
  return { server, port, paths, close: () => server.close() };
}

export function httpGetJson(port: number, path: string): Promise<unknown> {
  return fetch(`http://127.0.0.1:${port}${path}`).then((r) => r.json() as Promise<unknown>);
}

export function listFiles(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

export function fileSize(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

export function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8'));
}
