// Critério: `uninstall` deixa o settings.json byte a byte idêntico ao original/backup (hash),
// inclusive após `install` repetido. Usa SOMENTE settings.json temporários (--settings <arquivo>)
// e AGENTORBIT_HOME temporário (backups); nunca lê nem escreve o ~/.claude/settings.json real.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { HOOK_EVENTS } from '../../hook/sanitize.mjs';
import { listBackups } from '../../src/cli/install.ts';
import { deepEqual, isOurHandler, isObject, parseSettings, unmerge, withoutEmptyHooks } from '../../src/cli/settings.ts';
import { ROOT, check, cleanup, finish, tempRoot, writeEvidence, type Check } from './_util.ts';

const sha = (b: Buffer | null): string => (b === null ? 'ausente' : createHash('sha256').update(b).digest('hex'));
const readOrNull = (f: string): Buffer | null => (existsSync(f) ? readFileSync(f) : null);

const CLI = resolve(ROOT, 'src/cli/main.ts');

function cli(args: string[], home: string): Promise<{ code: number | null; out: string }> {
  return new Promise((ok, fail) => {
    const c = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, AGENTORBIT_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (out += d));
    c.on('error', fail);
    c.on('close', (code) => ok({ code, out }));
  });
}

// settings de um usuário "de verdade": hooks de outro programa (inclusive nos mesmos eventos), permissões,
// env, chaves fora de ordem, unicode, indentação de 4 espaços, CRLF e sem quebra de linha no fim.
const userSettings = {
  $schema: 'https://json.schemastore.org/claude-code-settings.json',
  permissions: { allow: ['Bash(git status:*)', 'Read(~/projetos/**)'], deny: ['Read(./.env)'], defaultMode: 'acceptEdits' },
  env: { FOO: 'bar', CAMINHO: 'C:\\Users\\alguém\\ação' },
  model: 'opus',
  hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'C:\\Tools\\outro-programa\\guard.exe', args: ['--modo', 'estrito'], timeout: 5 }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'node C:\\Tools\\notifica.js', async: true }] }],
    SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'echo olá' }] }],
  },
  statusLine: { type: 'command', command: 'C:\\Tools\\status.cmd' },
  enabledPlugins: { 'exemplo@mkt': true },
};

type Cenário = { nome: string; bytes: Buffer | null };

const cenários: Cenário[] = [
  { nome: 'conteúdo do usuário (4 espaços, CRLF, sem quebra final)', bytes: Buffer.from(JSON.stringify(userSettings, null, 4).replaceAll('\n', '\r\n'), 'utf8') },
  { nome: 'conteúdo do usuário (tabs, LF, BOM)', bytes: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(userSettings, null, '\t') + '\n', 'utf8')]) },
  { nome: 'conteúdo do usuário (2 espaços, LF, quebra final)', bytes: Buffer.from(JSON.stringify(userSettings, null, 2) + '\n', 'utf8') },
  { nome: 'arquivo ausente', bytes: null },
  { nome: 'arquivo vazio (0 bytes)', bytes: Buffer.alloc(0) },
  { nome: 'arquivo só com espaços e quebras', bytes: Buffer.from('  \r\n\r\n') },
  { nome: 'objeto vazio {}', bytes: Buffer.from('{}\n') },
  // Achados da etapa 5, corrigidos em install.ts (withoutEmptyHooks): contêineres de hooks vazios do usuário.
  { nome: 'lista vazia do usuário num evento nosso ("PostToolUse": [])', bytes: Buffer.from(JSON.stringify({ model: 'opus', hooks: { PostToolUse: [] } }, null, 2) + '\n') },
  { nome: '"hooks": {} vazio do usuário', bytes: Buffer.from(JSON.stringify({ model: 'opus', hooks: {} }, null, 2) + '\n') },
];

export async function run(): Promise<number> {
  const checks: Check[] = [];
  const root = tempRoot('uninstall');
  const dados: Record<string, unknown>[] = [];
  const linhas: string[] = [];

  try {
    for (const [i, c] of cenários.entries()) {
      const dir = join(root, `c${i}`);
      const home = join(dir, 'agentorbit-home'); // backups temporários
      const settings = join(dir, 'claude', 'settings.json'); // settings temporário
      mkdirSync(join(dir, 'claude'), { recursive: true });
      if (c.bytes !== null) writeFileSync(settings, c.bytes);
      const backups = join(home, 'backups');
      const args = (cmd: string) => [cmd, '--settings', settings];

      const h0 = sha(readOrNull(settings));
      const i1 = await cli(args('install'), home);
      const bytes1 = readOrNull(settings);
      const h1 = sha(bytes1);
      const i2 = await cli(args('install'), home);
      const h2 = sha(readOrNull(settings));
      const i3 = await cli(args('install'), home);
      const h3 = sha(readOrNull(settings));

      // instalado de verdade: 10 eventos, conteúdo do usuário preservado
      let eventos = 0;
      let preservado = false;
      if (bytes1) {
        const inst = parseSettings(bytes1.toString('utf8')).value;
        const hooks = isObject(inst.hooks) ? inst.hooks : {};
        for (const ev of HOOK_EVENTS) {
          const groups = Array.isArray(hooks[ev]) ? (hooks[ev] as unknown[]) : [];
          if (groups.some((g) => isObject(g) && Array.isArray(g.hooks) && g.hooks.some((h) => isOurHandler(h)))) eventos++;
        }
        const original = c.bytes ? parseSettings(c.bytes.toString('utf8')).value : {};
        // o unmerge não distingue um contêiner de hooks vazio que o usuário já tinha (ver withoutEmptyHooks)
        preservado = deepEqual(withoutEmptyHooks(unmerge(inst)), withoutEmptyHooks(original));
      }

      const backupsList = existsSync(backups) ? listBackups(backups, settings) : [];
      const backupOriginal = backupsList[backupsList.length - 1]; // o mais antigo = o do 1º install
      const hBackup = backupOriginal ? sha(backupOriginal.bytes) : 'sem backup';

      const un = await cli(args('uninstall'), home);
      const h4 = sha(readOrNull(settings));
      const un2 = await cli(args('uninstall'), home);
      const h5 = sha(readOrNull(settings));

      const igualOriginal = h4 === h0 && h5 === h0;
      const igualBackup = c.bytes === null ? !existsSync(settings) : h4 === hBackup;
      const idempotente = h1 === h2 && h2 === h3;
      const codesOk = [i1, i2, i3, un, un2].every((r) => r.code === 0);
      const esperadoBackup = c.bytes === null ? true : backupOriginal !== undefined;
      const ok = igualOriginal && igualBackup && idempotente && eventos === HOOK_EVENTS.length && codesOk && esperadoBackup && (c.bytes === null || h1 !== h0) && (c.bytes === null || c.bytes.length === 0 || /^\s*$/.test(c.bytes.toString()) || preservado);
      dados.push({
        cenário: c.nome, sha256Original: h0, sha256AposInstall: h1, sha256AposInstallRepetido: [h2, h3], sha256Backup: hBackup,
        sha256AposUninstall: h4, sha256AposSegundoUninstall: h5, eventosInstalados: eventos, conteúdoDoUsuárioPreservadoNoInstall: preservado,
        installIdempotente: idempotente, códigosDeSaída: [i1.code, i2.code, i3.code, un.code, un2.code], ok,
      });
      check(checks, c.nome, ok, `original=${h0.slice(0, 10)} uninstall=${h4.slice(0, 10)} backup=${hBackup.slice(0, 10)} install×3 ${idempotente ? 'estável' : 'MUDOU'}`);
    }
  } finally {
    cleanup(root);
  }
  linhas.push(`${cenários.length} cenários via CLI com --settings temporário (install ×3 → uninstall ×2); hash SHA-256 comparado`);

  const ok = checks.every((c) => c.ok);
  const ev = writeEvidence({
    name: 'uninstall',
    critério: 'uninstall devolve o settings.json byte a byte idêntico ao original/backup, mesmo após install repetido',
    ok,
    checks,
    dados,
  });
  return finish(ev, linhas);
}

if (import.meta.main) process.exit(await run());
