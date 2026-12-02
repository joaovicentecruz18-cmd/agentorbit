import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { validateWireEvent } from '../hook/sanitize.mjs';

const HOOK = path.resolve(import.meta.dirname, '../hook/agentorbit-hook.mjs');
const tmpDirs: string[] = [];

interface Env {
  home: string;
  claudeHome: string;
  cwd: string;
}

function mkEnv(): Env {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentorbit-test-'));
  tmpDirs.push(root);
  const home = path.join(root, 'home');
  const claudeHome = path.join(root, 'claude');
  const cwd = path.join(root, 'proj-alfa');
  for (const d of [home, claudeHome, cwd]) fs.mkdirSync(d, { recursive: true });
  return { home, claudeHome, cwd };
}

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
  ms: number;
}

function runHook(input: string | Buffer, env: Env, extra: Record<string, string> = {}, script = HOOK): Promise<Result> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const child = spawn(process.execPath, [script], {
      env: { ...process.env, AGENTORBIT_HOME: env.home, AGENTORBIT_CLAUDE_HOME: env.claudeHome, ...extra },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr, ms: performance.now() - t0 }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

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

function spoolFiles(env: Env): string[] {
  const dir = path.join(env.home, 'spool');
  try {
    return fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
}

function readSpool(env: Env): Record<string, unknown>[] {
  return spoolFiles(env).map((f) => JSON.parse(fs.readFileSync(path.join(env.home, 'spool', f), 'utf8')));
}

const deadPort = async () => ({ AGENTORBIT_PORT: String(await freePort()) });

function payload(name: string, env: Env, extra: Record<string, unknown> = {}) {
  return JSON.stringify({ session_id: 'sess-1', hook_event_name: name, cwd: env.cwd, ...extra });
}

afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

describe('hook: spool com servidor desligado', () => {
  it('a. payload válido vira um arquivo no spool', async () => {
    const env = mkEnv();
    const r = await runHook(
      payload('PreToolUse', env, { tool_name: 'Read', tool_use_id: 'toolu_1', tool_input: { file_path: path.join(env.cwd, 'src', 'a.ts') } }),
      env,
      await deadPort(),
    );
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('');
    const files = spoolFiles(env);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^\d{13}-.+\.json$/);
    const [ev] = readSpool(env);
    expect(validateWireEvent(ev)).not.toBeNull();
    expect(ev).toMatchObject({ v: 1, kind: 'tool_start', session: 'sess-1', project: 'proj-alfa', tool: 'Read', toolUseId: 'toolu_1', target: 'src/a.ts' });
    expect(files[0]).toContain(String(ev?.uid));
  });
});

describe('hook: privacidade', () => {
  it('b. nenhum canário chega ao spool', async () => {
    const env = mkEnv();
    // O cwd contém canário fora do nome da pasta.
    const secretRoot = path.join(env.cwd, 'CANARIO_CWD_PAI');
    const cwd = path.join(secretRoot, 'meu-projeto');
    fs.mkdirSync(cwd, { recursive: true });
    const C = (n: string) => `CANARIO_${n}_9f3a1c`;
    const base = { session_id: 'sess-priv', cwd, agent_id: 'agent-1', agent_type: 'general-purpose' };
    const toolInput = {
      command: `echo ${C('COMMAND')}`,
      content: C('CONTENT'),
      old_string: C('OLD'),
      new_string: C('NEW'),
      pattern: C('PATTERN'),
      query: C('QUERY'),
      prompt: C('TOOLPROMPT'),
      file_path: path.join(cwd, 'src', 'x.ts'),
    };
    const toolResponse = { content: C('RCONTENT'), stdout: C('STDOUT'), output: C('OUTPUT') };
    const events: Record<string, unknown>[] = [
      { ...base, hook_event_name: 'SessionStart', source: 'startup', model: 'claude-sonnet-5-5', session_title: C('TITLE0') },
      { ...base, hook_event_name: 'UserPromptSubmit', prompt: C('PROMPT'), session_title: C('TITLE1') },
      { ...base, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 'toolu_1', tool_input: toolInput },
      { ...base, hook_event_name: 'PreToolUse', tool_name: 'WebFetch', tool_use_id: 'toolu_2', tool_input: { url: `https://example.com/p/${C('PATH')}?q=${C('URLQ')}`, prompt: C('WFPROMPT') } },
      { ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'toolu_3', tool_input: { ...toolInput, description: 'Roda os testes' } },
      { ...base, hook_event_name: 'PreToolUse', tool_name: 'Grep', tool_use_id: 'toolu_4', tool_input: toolInput },
      { ...base, hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'toolu_5', duration_ms: 1200, tool_input: { ...toolInput, subagent_type: 'Explore', description: 'Explorar o repo' }, tool_response: { ...toolResponse, status: 'completed', agentId: 'ag-7', resolvedModel: 'claude-haiku-5', totalDurationMs: 900 } },
      { ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'toolu_6', duration_ms: 20, tool_input: toolInput, tool_response: toolResponse },
      { ...base, hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: 'toolu_7', is_interrupt: false, duration_ms: 5, tool_input: toolInput, error: C('ERROR') },
      { ...base, hook_event_name: 'SubagentStart', agent_id: 'ag-7', agent_type: 'Explore' },
      { ...base, hook_event_name: 'SubagentStop', agent_id: 'ag-7', agent_type: 'Explore', last_assistant_message: C('LAST'), agent_transcript_path: `/x/${C('TRANSCRIPT')}.jsonl` },
      { ...base, hook_event_name: 'Stop', last_assistant_message: C('LAST2'), transcript_path: `/x/${C('TRANSCRIPT2')}.jsonl` },
      { ...base, hook_event_name: 'Notification', notification_type: 'permission_prompt', message: C('MESSAGE'), title: C('TITLE') },
      { ...base, hook_event_name: 'SessionEnd', reason: 'clear' },
    ];
    const port = await deadPort();
    for (const ev of events) {
      const r = await runHook(JSON.stringify(ev), env, port);
      expect(r.code).toBe(0);
      expect(r.stdout + r.stderr).toBe('');
    }
    const files = spoolFiles(env);
    expect(files).toHaveLength(events.length);
    for (const f of files) {
      const raw = fs.readFileSync(path.join(env.home, 'spool', f), 'utf8');
      expect(raw).not.toMatch(/CANARIO/);
      expect(raw).not.toContain(path.dirname(cwd).replaceAll('\\', '\\\\'));
      expect(validateWireEvent(JSON.parse(raw))).not.toBeNull();
    }
    const all = readSpool(env);
    expect(all.every((e) => e.project === 'meu-projeto')).toBe(true);
  }, 30000);
});

describe('hook: entrada inválida', () => {
  it.each([
    ['vazio', ''],
    ['texto', 'não é json'],
    ['array', '[]'],
    ['sem hook_event_name', '{}'],
    ['bytes aleatórios', Buffer.from(Array.from({ length: 512 }, (_, i) => (i * 73 + 41) % 256))],
  ])('c. %s: sai 0, sem saída, sem spool', async (_n, input) => {
    const env = mkEnv();
    const r = await runHook(input, env, await deadPort());
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('');
    expect(spoolFiles(env)).toHaveLength(0);
  });

  it('c2. sanitize.mjs ausente/quebrado: ainda sai 0 e em silêncio', async () => {
    const env = mkEnv();
    const lonely = path.join(env.home, 'sozinho', 'agentorbit-hook.mjs');
    fs.mkdirSync(path.dirname(lonely), { recursive: true });
    fs.copyFileSync(HOOK, lonely);
    const r = await runHook(payload('Stop', env), env, await deadPort(), lonely);
    expect(r).toMatchObject({ code: 0, stdout: '', stderr: '' });
    fs.writeFileSync(path.join(path.dirname(lonely), 'sanitize.mjs'), 'export const x = ;');
    const r2 = await runHook(payload('Stop', env), env, await deadPort(), lonely);
    expect(r2).toMatchObject({ code: 0, stdout: '', stderr: '' });
  });
});

describe('hook: servidor', () => {
  it('d. servidor no ar recebe 1 POST e o spool fica vazio', async () => {
    const env = mkEnv();
    const got: { url?: string; method?: string; header?: string | string[]; body: string }[] = [];
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        got.push({ url: req.url, method: req.method, header: req.headers['x-agentorbit'], body });
        res.statusCode = 204;
        res.end();
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as net.AddressInfo).port;
    try {
      const r = await runHook(payload('Stop', env), env, { AGENTORBIT_PORT: String(port) });
      expect(r.code).toBe(0);
      expect(r.stdout + r.stderr).toBe('');
      expect(got).toHaveLength(1);
      expect(got[0]).toMatchObject({ url: '/ingest', method: 'POST', header: '1' });
      expect(validateWireEvent(JSON.parse(got[0]!.body))).toMatchObject({ kind: 'stop', session: 'sess-1' });
      expect(spoolFiles(env)).toHaveLength(0);
    } finally {
      srv.close();
    }
  });

  it('e. servidor travado: sai em < 1500 ms e grava no spool', async () => {
    const env = mkEnv();
    const sockets: net.Socket[] = [];
    const srv = net.createServer((s) => {
      sockets.push(s);
      s.on('error', () => {});
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as net.AddressInfo).port;
    try {
      const r = await runHook(payload('Stop', env), env, { AGENTORBIT_PORT: String(port) });
      expect(r.code).toBe(0);
      expect(r.ms).toBeLessThan(1500);
      expect(r.stdout + r.stderr).toBe('');
      expect(spoolFiles(env)).toHaveLength(1);
    } finally {
      for (const s of sockets) s.destroy();
      srv.close();
    }
  });

  it('f. resposta 500 vai para o spool', async () => {
    const env = mkEnv();
    const srv = http.createServer((req, res) => {
      req.resume();
      res.statusCode = 500;
      res.end('erro');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as net.AddressInfo).port;
    try {
      const r = await runHook(payload('Stop', env), env, { AGENTORBIT_PORT: String(port) });
      expect(r.code).toBe(0);
      expect(spoolFiles(env)).toHaveLength(1);
    } finally {
      srv.close();
    }
  });
});

describe('hook: spool', () => {
  it('g. respeita o limite apagando os mais antigos', async () => {
    const env = mkEnv();
    const dir = path.join(env.home, 'spool');
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 1; i <= 5; i++) fs.writeFileSync(path.join(dir, `${String(1000 + i).padStart(13, '0')}-old${i}.json`), '{}');
    const stale = path.join(dir, '.tmp-velho');
    fs.writeFileSync(stale, 'x');
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(stale, old, old);
    const fresh = path.join(dir, '.tmp-novo');
    fs.writeFileSync(fresh, 'x');
    const r = await runHook(payload('Stop', env), env, { ...(await deadPort()), AGENTORBIT_SPOOL_MAX: '3' });
    expect(r.code).toBe(0);
    const files = spoolFiles(env).filter((f) => /^\d{13}-.+\.json$/.test(f));
    expect(files).toHaveLength(3);
    expect(files.some((f) => !f.includes('-old'))).toBe(true);
    expect(files).not.toContain('0000000001001-old1.json');
    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
  });
});

describe('hook: modelo pelo frontmatter', () => {
  const subStart = (env: Env, type: string) => payload('SubagentStart', env, { agent_id: 'ag-1', agent_type: type });

  it('h1. acha pelo nome do arquivo no projeto', async () => {
    const env = mkEnv();
    fs.mkdirSync(path.join(env.cwd, '.claude', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(env.cwd, '.claude', 'agents', 'meu-agente.md'), '---\nname: meu-agente\ndescription: x\nmodel: haiku\n---\nCorpo CANARIO_CORPO\n');
    await runHook(subStart(env, 'meu-agente'), env, await deadPort());
    const [ev] = readSpool(env);
    expect(ev).toMatchObject({ kind: 'subagent_start', agentType: 'meu-agente', model: 'haiku', modelSource: 'frontmatter' });
    expect(JSON.stringify(ev)).not.toContain('CANARIO');
  });

  it('h2. acha pelo name: quando o arquivo tem outro nome (com aspas e CRLF)', async () => {
    const env = mkEnv();
    fs.mkdirSync(path.join(env.claudeHome, 'agents'), { recursive: true });
    fs.writeFileSync(path.join(env.claudeHome, 'agents', 'outro.md'), '---\r\nname: revisor\r\nmodel: "sonnet"\r\n---\r\ncorpo\r\n');
    await runHook(subStart(env, 'revisor'), env, await deadPort());
    expect(readSpool(env)[0]).toMatchObject({ model: 'sonnet', modelSource: 'frontmatter' });
  });

  it('h3. inherit não gera modelo', async () => {
    const env = mkEnv();
    fs.mkdirSync(path.join(env.cwd, '.claude', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(env.cwd, '.claude', 'agents', 'herda.md'), '---\nname: herda\nmodel: inherit\n---\n');
    await runHook(subStart(env, 'herda'), env, await deadPort());
    const [ev] = readSpool(env);
    expect(ev).not.toHaveProperty('model');
    expect(ev).not.toHaveProperty('modelSource');
  });

  it('h4. arquivo ausente não gera modelo', async () => {
    const env = mkEnv();
    await runHook(subStart(env, 'inexistente'), env, await deadPort());
    const [ev] = readSpool(env);
    expect(ev).toMatchObject({ kind: 'subagent_start', agentType: 'inexistente' });
    expect(ev).not.toHaveProperty('model');
  });

  it('h5. tipo com caminho relativo não escapa da pasta', async () => {
    const env = mkEnv();
    fs.mkdirSync(path.join(env.cwd, '.claude', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(env.cwd, '.claude', 'secreto.md'), '---\nmodel: opus\n---\n');
    await runHook(subStart(env, '../secreto'), env, await deadPort());
    expect(readSpool(env)[0]).not.toHaveProperty('model');
  });
});

describe('hook: config e desempenho', () => {
  it('i. modo estrito via config.json', async () => {
    const env = mkEnv();
    fs.writeFileSync(path.join(env.home, 'config.json'), JSON.stringify({ strict: true }));
    await runHook(
      payload('PreToolUse', env, { tool_name: 'Bash', tool_use_id: 'toolu_1', tool_input: { description: 'Roda testes', command: 'ls' } }),
      env,
      await deadPort(),
    );
    const [ev] = readSpool(env);
    expect(ev).toMatchObject({ kind: 'tool_start', tool: 'Bash', strict: true });
    expect(ev).not.toHaveProperty('description');
    expect(ev).not.toHaveProperty('target');
  });

  it('i2. config.json define a porta; inválido cai no padrão sem quebrar', async () => {
    const env = mkEnv();
    fs.writeFileSync(path.join(env.home, 'config.json'), '{ quebrado');
    const r = await runHook(payload('Stop', env), env, await deadPort());
    expect(r.code).toBe(0);
    expect(readSpool(env)).toHaveLength(1);
  });

  it('j. 20 execuções com servidor desligado: p95 < 1000 ms', async () => {
    const env = mkEnv();
    const port = await deadPort();
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const r = await runHook(payload('Stop', env), env, port);
      expect(r.code).toBe(0);
      times.push(r.ms);
    }
    times.sort((a, b) => a - b);
    const p50 = times[Math.floor(times.length * 0.5)]!;
    const p95 = times[Math.min(times.length - 1, Math.floor(times.length * 0.95))]!;
    console.log(`hook p50=${p50.toFixed(0)}ms p95=${p95.toFixed(0)}ms`);
    expect(p95).toBeLessThan(1000);
    expect(spoolFiles(env)).toHaveLength(20);
  }, 60000);
});
