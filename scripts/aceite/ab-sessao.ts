// Aceite A/B (PROMPT.md §7): a mesma sessão curta do Claude Code com hooks (A) e sem hooks (B).
// A: hooks do ~/.claude/settings.json ativos, AGENTORBIT_HOME temporário apontando para uma porta
//    sem servidor → os eventos caem no spool temporário (testa também "servidor fora do ar").
// B: --settings {"disableAllHooks":true} → nenhum hook roda (confere: spool vazio).
// Nada vai para o banco real nem altera o settings.json. Usa o modelo haiku (rodada barata).
//
//   node scripts/aceite/ab-sessao.ts [--rodadas 5] [--claude <caminho do claude.exe>]
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.join(ROOT, 'docs/aceite');
const PROMPT = 'Rode o comando `echo agentorbit-ab` com a ferramenta Bash e responda só com a saída dele.';

function findClaude(explicit?: string): string {
  if (explicit) return explicit;
  if (process.env.AGENTORBIT_CLAUDE_EXE) return process.env.AGENTORBIT_CLAUDE_EXE;
  const where = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['claude'], { encoding: 'utf8' });
  const onPath = where.status === 0 ? where.stdout.split(/\r?\n/).find((l) => l.trim()) : undefined;
  if (onPath) return onPath.trim();
  // Windows: CLI que acompanha o app desktop (%APPDATA%\Claude\claude-code\<versão>\<id>\claude.exe)
  const base = path.join(process.env.APPDATA ?? '', 'Claude/claude-code');
  const found: string[] = [];
  if (existsSync(base))
    for (const v of readdirSync(base))
      for (const id of existsSync(path.join(base, v)) && statSync(path.join(base, v)).isDirectory() ? readdirSync(path.join(base, v)) : []) {
        const exe = path.join(base, v, id, 'claude.exe');
        if (existsSync(exe)) found.push(exe);
      }
  found.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  if (!found[0]) throw new Error('claude não encontrado; use --claude <caminho>');
  return found[0];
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

/** Ambiente de uma sessão avulsa: sem as variáveis da sessão do app desktop que roda este script. */
function cleanEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(CLAUDE|ANTHROPIC|AGENTORBIT)/i.test(k)) continue;
    env[k] = v;
  }
  env.AGENTORBIT_HOME = home;
  return env;
}

type Run = {
  grupo: 'A' | 'B';
  rodada: number;
  paredeMs: number;
  durationMs: number | null;
  apiMs: number | null;
  foraDaApiMs: number | null;
  turnos: number | null;
  codigo: number | null;
  erro: boolean;
  /** A CLI respondeu "Not logged in": a sessão sobe e encerra, mas sem chamada à API nem ferramenta. */
  semLogin: boolean;
  resposta: string;
  spool: number;
  tipos: Record<string, number>;
};

function runOnce(claude: string, grupo: 'A' | 'B', rodada: number, port: number): Promise<Run> {
  const home = mkdtempSync(path.join(os.tmpdir(), `agentorbit-ab-${grupo}-`));
  const cwd = path.join(home, 'projeto-ab');
  mkdirSync(cwd, { recursive: true });
  writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port }));
  const args = ['-p', PROMPT, '--model', 'haiku', '--allowedTools', 'Bash(echo:*)', '--output-format', 'json', '--strict-mcp-config'];
  if (grupo === 'B') args.push('--settings', JSON.stringify({ disableAllHooks: true }));
  return new Promise((resolve) => {
    const t0 = performance.now();
    const child = spawn(claude, args, { cwd, env: cleanEnv(home), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', () => undefined);
    const timer = setTimeout(() => child.kill(), 180_000);
    child.on('close', async (code) => {
      clearTimeout(timer);
      const paredeMs = performance.now() - t0;
      // hooks async podem terminar logo depois do processo principal
      await new Promise((r) => setTimeout(r, 1500));
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(out);
      } catch {
        // saída inesperada: fica registrada como erro
      }
      const spoolDir = path.join(home, 'spool');
      const files = existsSync(spoolDir) ? readdirSync(spoolDir).filter((f) => f.endsWith('.json')) : [];
      const tipos: Record<string, number> = {};
      for (const f of files) {
        try {
          const kind = String((JSON.parse(readFileSync(path.join(spoolDir, f), 'utf8')) as { kind?: unknown }).kind);
          tipos[kind] = (tipos[kind] ?? 0) + 1;
        } catch {
          tipos['ilegível'] = (tipos['ilegível'] ?? 0) + 1;
        }
      }
      const durationMs = typeof parsed.duration_ms === 'number' ? parsed.duration_ms : null;
      const apiMs = typeof parsed.duration_api_ms === 'number' ? parsed.duration_api_ms : null;
      rmSync(home, { recursive: true, force: true });
      resolve({
        grupo,
        rodada,
        paredeMs: Math.round(paredeMs),
        durationMs,
        apiMs,
        foraDaApiMs: durationMs !== null && apiMs !== null ? durationMs - apiMs : null,
        turnos: typeof parsed.num_turns === 'number' ? parsed.num_turns : null,
        codigo: code,
        erro: parsed.is_error === true || code !== 0,
        semLogin: typeof parsed.result === 'string' && /not logged in/i.test(parsed.result),
        resposta: typeof parsed.result === 'string' ? parsed.result.trim().slice(0, 40) : '',
        spool: files.length,
        tipos,
      });
    });
  });
}

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  if (s.length === 0) return 0;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

async function main(rounds: number, claudeArg?: string): Promise<boolean> {
  const claude = findClaude(claudeArg);
  const version = spawnSync(claude, ['--version'], { encoding: 'utf8', env: cleanEnv(os.tmpdir()) }).stdout.trim();
  const port = await freePort(); // ninguém escuta: o hook tem de cair no spool sem erro
  console.log(`A/B: ${rounds} rodadas por grupo com ${version} (porta morta ${port})`);
  const runs: Run[] = [];
  for (let i = 0; i < rounds; i++) {
    // alterna a ordem para não favorecer um grupo com cache/aquecimento
    for (const g of i % 2 === 0 ? (['A', 'B'] as const) : (['B', 'A'] as const)) {
      const r = await runOnce(claude, g, i + 1, port);
      runs.push(r);
      console.log(
        `  ${g}${i + 1}: parede ${r.paredeMs} ms · fora da API ${r.foraDaApiMs ?? '?'} ms · turnos ${r.turnos ?? '?'} · ` +
          `spool ${r.spool} ${JSON.stringify(r.tipos)}${r.semLogin ? ' · sem login' : r.erro ? ' · ERRO' : ''}`,
      );
    }
  }
  // Sem login a CLI só abre e encerra a sessão; ainda mede a partida/saída com e sem hooks
  // e o caminho servidor fora do ar → spool, mas não a chamada de ferramenta.
  const semLogin = runs.every((r) => r.semLogin);
  const valid = (r: Run) => !r.erro || (semLogin && r.semLogin);
  const group = (g: 'A' | 'B') => runs.filter((r) => r.grupo === g && valid(r));
  const stats = (g: 'A' | 'B') => {
    const rs = group(g);
    return {
      rodadasOk: rs.length,
      paredeMedianaMs: median(rs.map((r) => r.paredeMs)),
      foraDaApiMedianaMs: median(rs.map((r) => r.foraDaApiMs ?? 0)),
      foraDaApiMinMs: Math.min(...rs.map((r) => r.foraDaApiMs ?? 0)),
      foraDaApiMaxMs: Math.max(...rs.map((r) => r.foraDaApiMs ?? 0)),
    };
  };
  const A = stats('A');
  const B = stats('B');
  const diff = A.foraDaApiMedianaMs - B.foraDaApiMedianaMs;
  const diffParede = A.paredeMedianaMs - B.paredeMedianaMs;
  const required = semLogin ? ['session_start', 'prompt', 'session_end'] : ['session_start', 'prompt', 'tool_start', 'tool_end', 'stop'];
  const aSpoolOk = group('A').every((r) => required.every((k) => (r.tipos[k] ?? 0) > 0) && !r.tipos['ilegível']);
  const bSpoolOk = runs.filter((r) => r.grupo === 'B').every((r) => r.spool === 0);
  const sessionEnd = group('A').filter((r) => (r.tipos.session_end ?? 0) > 0).length;
  const noErrors = runs.every(valid);
  const LIMIT = 200;
  const ok = noErrors && aSpoolOk && bSpoolOk && A.rodadasOk === rounds && B.rodadasOk === rounds && diff < LIMIT && diffParede < LIMIT;
  mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, 'ab-sessao.json');
  writeFileSync(
    file,
    `${JSON.stringify(
      {
        criterio: `hook sem atraso perceptível: medianas (tempo fora da API e tempo de parede) com hooks − sem hooks < ${LIMIT} ms; servidor fora do ar sem erro, eventos no spool`,
        cobertura: semLogin
          ? 'parcial: a CLI avulsa não tinha login ("Not logged in"); a sessão abre e encerra com os hooks (SessionStart, UserPromptSubmit, SessionEnd), sem chamada à API nem ferramenta'
          : 'completa: uma chamada à API e uma ferramenta (Bash echo) por sessão',
        ok,
        data: new Date().toISOString(),
        claude: version,
        maquina: { os: `${os.type()} ${os.release()}`, cpu: os.cpus()[0]?.model ?? '?', node: process.version },
        prompt: PROMPT,
        A_comHooks: A,
        B_semHooks: B,
        diferencaForaDaApiMs: diff,
        diferencaParedeMs: diffParede,
        spool: { A_temEventosEsperados: aSpoolOk, B_vazio: bSpoolOk, rodadasAComSessionEnd: sessionEnd },
        rodadas: runs,
        observacao:
          'Tempo de parede inclui a latência da API (varia muito entre rodadas); por isso o critério usa o tempo fora da API que o próprio Claude Code reporta. ' +
          'A sessão roda num diretório temporário, sem servidores MCP (--strict-mcp-config) e sem as variáveis da sessão do app desktop.',
      },
      null,
      2,
    )}\n`,
  );
  console.log(
    `${semLogin ? '[sem login: cobertura parcial] ' : ''}Mediana fora da API: A ${A.foraDaApiMedianaMs} ms · B ${B.foraDaApiMedianaMs} ms · diferença ${diff} ms; ` +
      `parede A ${A.paredeMedianaMs} / B ${B.paredeMedianaMs} ms (diferença ${diffParede} ms); spool A ok=${aSpoolOk} (SessionEnd em ${sessionEnd}/${A.rodadasOk}), B vazio=${bSpoolOk} → ${ok ? 'OK' : 'FALHOU'} (${path.relative(ROOT, file)})`,
  );
  return ok;
}

if (import.meta.main) {
  const { values } = parseArgs({ args: process.argv.slice(2), options: { rodadas: { type: 'string', default: '5' }, claude: { type: 'string' } } });
  main(Math.max(1, Number(values.rodadas) || 5), values.claude).then(
    (ok) => process.exit(ok ? 0 : 1),
    (err) => {
      console.error(`erro: ${(err as Error).message}`);
      process.exit(1);
    },
  );
}
