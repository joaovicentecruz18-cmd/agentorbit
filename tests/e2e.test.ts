// Ponta a ponta: hook real (processo) → spool → banco; e CLI install/uninstall.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/core/db.ts';
import { drainSpool } from '../src/core/spool.ts';
import { rows, tempDir } from './helpers.ts';

const ROOT = resolve(import.meta.dirname, '..');
const HOOK = join(ROOT, 'hook', 'agentorbit-hook.mjs');
const CLI = join(ROOT, 'src', 'cli', 'main.ts');

function run(args: string[], env: Record<string, string>, input?: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', fail);
    child.on('close', (code) => done({ code, out, err }));
    child.stdin.end(input ?? '');
  });
}

function deadPort(): Promise<string> {
  return new Promise((done) => {
    const srv = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => done(String(port)));
    });
  });
}

const sha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

describe('ponta a ponta: hook → spool → banco', () => {
  it('ciclo real de subagente vira lua no banco e nenhum canário é gravado', async () => {
    const root = tempDir();
    const home = join(root, 'home');
    const cwd = join(root, 'CANARIO_PASTA_PAI_51', 'meu-jogo');
    mkdirSync(join(cwd, '.claude', 'agents'), { recursive: true });
    writeFileSync(join(cwd, '.claude', 'agents', 'testador.md'), '---\nname: testador\nmodel: haiku\n---\nCANARIO_CORPO_AGENTE_51\n');
    const env = { AGENTORBIT_HOME: home, AGENTORBIT_CLAUDE_HOME: join(root, 'claude'), AGENTORBIT_PORT: await deadPort() };
    const C = (n: string) => `CANARIO_${n}_51`;
    const base = { session_id: 'sess-e2e', cwd, transcript_path: join(root, `${C('TRANSCRIPT')}.jsonl`), permission_mode: 'default' };
    const sub = { agent_id: 'ag-1', agent_type: 'testador' };
    const payloads = [
      { ...base, hook_event_name: 'SessionStart', source: 'startup' },
      { ...base, hook_event_name: 'UserPromptSubmit', prompt: `${C('PROMPT')} rode os testes, token sk-${C('KEY')}` },
      { ...base, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_e2e', tool_input: { prompt: C('AGENTPROMPT'), description: 'Rodar os testes', subagent_type: 'testador' } },
      { ...base, hook_event_name: 'SubagentStart', ...sub },
      { ...base, ...sub, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'toolu_b', tool_input: { command: `npm test ${C('CMD')}`, description: 'Roda a suíte' } },
      { ...base, ...sub, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'toolu_b', duration_ms: 900, tool_input: { command: C('CMD2') }, tool_response: { stdout: C('STDOUT'), stderr: C('STDERR') } },
      { ...base, ...sub, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_use_id: 'toolu_c', tool_input: { file_path: join(cwd, 'src', 'main.gd'), old_string: C('OLD'), new_string: C('NEW') } },
      { ...base, ...sub, hook_event_name: 'PostToolUseFailure', tool_name: 'Edit', tool_use_id: 'toolu_c', error: C('ERRO'), is_interrupt: false, duration_ms: 3 },
      { ...base, hook_event_name: 'SubagentStop', ...sub, last_assistant_message: C('RESPOSTA'), agent_transcript_path: join(root, `${C('SUBTRANSCRIPT')}.jsonl`) },
      { ...base, hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'toolu_e2e', duration_ms: 5000, tool_input: { prompt: C('AGENTPROMPT2'), description: 'Rodar os testes', subagent_type: 'testador' }, tool_response: { status: 'completed', agentId: 'ag-1', content: [{ type: 'text', text: C('RESULTADO') }], resolvedModel: 'claude-haiku-5-5', totalDurationMs: 4800 } },
      { ...base, hook_event_name: 'Notification', notification_type: 'idle_prompt', message: C('NOTIF') },
      { ...base, hook_event_name: 'Stop', last_assistant_message: C('FINAL') },
      { ...base, hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' },
    ];
    for (const p of payloads) {
      const r = await run([HOOK], env, JSON.stringify(p));
      expect({ code: r.code, out: r.out, err: r.err }).toEqual({ code: 0, out: '', err: '' });
    }
    const spoolDir = join(home, 'spool');
    expect(readdirSync(spoolDir)).toHaveLength(payloads.length);

    const dbFile = join(home, 'agentorbit.db');
    const db = openDb(dbFile);
    expect(drainSpool(db, spoolDir)).toEqual({ applied: payloads.length, duplicates: 0, invalid: 0 });
    expect(rows(db, 'SELECT id, agent, project, description, status, model, tool_use_id, tool_calls FROM tasks')).toEqual([
      { id: 'ag-1', agent: 'testador', project: 'meu-jogo', description: 'Rodar os testes', status: 'completed', model: 'claude-haiku-5-5', tool_use_id: 'toolu_e2e', tool_calls: 2 },
    ]);
    expect(rows(db, 'SELECT name, model, total_tasks, total_errors FROM agents')).toEqual([{ name: 'testador', model: 'haiku', total_tasks: 1, total_errors: 0 }]);
    expect(rows(db, `SELECT tool, target, detail, status FROM events WHERE tool IS NOT NULL ORDER BY ts, id`)).toEqual([
      { tool: 'Agent', target: 'testador', detail: 'Rodar os testes', status: null },
      { tool: 'Bash', target: null, detail: 'Roda a suíte', status: null },
      { tool: 'Bash', target: null, detail: null, status: 'ok' },
      { tool: 'Edit', target: 'src/main.gd', detail: null, status: null },
      { tool: 'Edit', target: null, detail: null, status: 'error' },
      { tool: 'Agent', target: 'testador', detail: 'Rodar os testes', status: 'ok' },
    ]);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();

    // Varredura de bytes: banco, WAL e spool (que deve estar vazio).
    expect(readdirSync(spoolDir)).toEqual([]);
    for (const f of readdirSync(home)) {
      const full = join(home, f);
      if (!existsSync(full) || !f.includes('.db')) continue;
      const raw = readFileSync(full).toString('latin1');
      expect(raw.includes('CANARIO'), `canário em ${f}`).toBe(false);
      expect(raw.includes(root.replaceAll('\\', '\\\\')) || raw.includes(root), `caminho absoluto em ${f}`).toBe(false);
    }
  }, 60_000);
});

describe('CLI install/uninstall', () => {
  it('install → status → install de novo → uninstall deixa o arquivo byte a byte igual', async () => {
    const root = tempDir();
    const settings = join(root, 'settings.json');
    const original = '{\r\n\t"model": "opus",\r\n\t"hooks": {\r\n\t\t"Stop": [ { "hooks": [ { "type": "command", "command": "echo meu" } ] } ]\r\n\t}\r\n}';
    writeFileSync(settings, original);
    const before = sha(settings);
    const env = { AGENTORBIT_HOME: join(root, 'home') };

    const dry = await run([CLI, 'install', '--dry-run', '--settings', settings], env);
    expect(dry.code).toBe(0);
    expect(dry.out).toContain('agentorbit-hook.mjs');
    expect(sha(settings)).toBe(before);
    expect(existsSync(join(root, 'home', 'backups'))).toBe(false);

    expect((await run([CLI, 'install', '--settings', settings], env)).out).toContain('Hooks instalados');
    const st = await run([CLI, 'status', '--settings', settings, '--port', await deadPort()], env);
    expect(st.out).toContain('10/10 eventos');
    const installed = JSON.parse(readFileSync(settings, 'utf8'));
    expect(installed.hooks.Stop[0].hooks[0].command).toBe('echo meu'); // o seu continua primeiro
    expect(installed.hooks.Stop).toHaveLength(2);

    expect((await run([CLI, 'install', '--settings', settings], env)).out).toContain('Nada a fazer');
    const un = await run([CLI, 'uninstall', '--settings', settings], env);
    expect(un.out).toContain('Restaurado byte a byte');
    expect(sha(settings)).toBe(before);
    expect((await run([CLI, 'uninstall', '--settings', settings], env)).out).toContain('Nada a fazer');
  }, 60_000);

  it('comando desconhecido sai com 2', async () => {
    expect((await run([CLI, 'voar'], {})).code).toBe(2);
  });
});
