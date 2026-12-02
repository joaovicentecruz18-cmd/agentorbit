// Critério: o hook nunca imprime em stdout/stderr e nunca sai com código ≠ 0, mesmo com
// stdin inválido ou ambiente estranho. Cada cenário: saída 0, stdout/stderr vazios, tempo < 1,5 s.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { check, cleanup, finish, listFiles, runHook, safePort, tempRoot, writeEvidence, type Check, type HookEnv, type HookRun } from './_util.ts';

type Cenário = {
  nome: string;
  entrada: string | Buffer | 'ignore' | 'aberto';
  env?: (ctx: Ctx) => HookEnv;
  /** se verdadeiro, o tempo não entra no critério < 1,5 s (informativo) */
  informativo?: boolean;
  /** conferência extra sobre o spool resultante */
  spool?: 'vazio' | 'um-pequeno' | 'qualquer';
};

type Ctx = { root: string; home: string; port: string };

const valid = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ session_id: 'sess-robustez', hook_event_name: 'UserPromptSubmit', cwd: 'C:\\x\\proj', ...extra });

export async function run(): Promise<number> {
  const checks: Check[] = [];
  const root = tempRoot('robustez');
  const port = String(await safePort()); // ninguém escuta: tudo cai no spool
  const linhas: string[] = [];
  const resultados: Record<string, unknown>[] = [];

  const huge = valid({ prompt: 'x'.repeat(2 * 1024 * 1024) }); // > 1 MB, JSON válido
  const hugeBroken = '{"session_id":"s","hook_event_name":"Stop","prompt":"' + 'y'.repeat(2 * 1024 * 1024); // > 1 MB, quebrado
  const monstro = Buffer.alloc(33 * 1024 * 1024, 0x61); // acima do limite de 32 MB de leitura

  // arquivo comum usado como "diretório" (impossível criar subpastas dentro dele)
  const arquivoNoLugarDaPasta = join(root, 'eu-sou-um-arquivo');
  writeFileSync(arquivoNoLugarDaPasta, 'x');

  const cenários: Cenário[] = [
    { nome: 'stdin vazio (fechado)', entrada: '', spool: 'vazio' },
    { nome: 'stdin nulo (sem pipe)', entrada: 'ignore', spool: 'vazio' },
    { nome: 'lixo binário 4 KB', entrada: randomBytes(4096), spool: 'vazio' },
    { nome: 'bytes UTF-8 inválidos', entrada: Buffer.from([0xff, 0xfe, 0xc3, 0x28, 0x7b, 0x7d]), spool: 'vazio' },
    { nome: 'JSON quebrado', entrada: '{"session_id": "s", "hook_event_name": ', spool: 'vazio' },
    { nome: 'JSON quebrado gigante (> 2 MB)', entrada: hugeBroken, spool: 'vazio' },
    { nome: 'JSON válido gigante (> 2 MB, prompt enorme)', entrada: huge, spool: 'um-pequeno' },
    { nome: 'stdin acima de 32 MB', entrada: monstro, spool: 'vazio' },
    { nome: 'array no topo', entrada: '[{"session_id":"s","hook_event_name":"Stop"}]', spool: 'vazio' },
    { nome: 'null', entrada: 'null', spool: 'vazio' },
    { nome: 'string JSON', entrada: '"olá"', spool: 'vazio' },
    { nome: 'número JSON', entrada: '42', spool: 'vazio' },
    { nome: 'objeto vazio {}', entrada: '{}', spool: 'vazio' },
    { nome: 'payload sem campos úteis', entrada: '{"foo":1,"bar":[1,2,3]}', spool: 'vazio' },
    { nome: 'evento sem session_id', entrada: '{"hook_event_name":"PreToolUse","tool_name":"Read"}', spool: 'vazio' },
    { nome: 'evento desconhecido', entrada: '{"session_id":"s","hook_event_name":"EventoInexistente"}', spool: 'vazio' },
    { nome: 'hook_event_name = __proto__', entrada: '{"session_id":"s","hook_event_name":"__proto__"}', spool: 'vazio' },
    { nome: 'campos com tipos errados', entrada: '{"session_id":123,"hook_event_name":["Stop"],"cwd":{"a":1},"tool_input":"x"}', spool: 'vazio' },
    { nome: 'PreToolUse com tool_input não-objeto', entrada: valid({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: 'texto', tool_response: 7 }), spool: 'um-pequeno' },
    { nome: 'payload válido (controle)', entrada: valid(), spool: 'um-pequeno' },
    {
      nome: 'HOME/USERPROFILE estranhos (inexistente, unicode, espaços)',
      entrada: valid(),
      env: ({ root: r }) => {
        const estranho = join(r, 'não existe', 'ünï cödé  ', '日本語');
        return { home: undefined, extra: { HOME: estranho, USERPROFILE: estranho, HOMEDRIVE: 'Z:', HOMEPATH: '\\nada' } };
      },
      spool: 'qualquer',
    },
    {
      nome: 'HOME/USERPROFILE apontando para um arquivo',
      entrada: valid(),
      env: () => ({ home: undefined, extra: { HOME: arquivoNoLugarDaPasta, USERPROFILE: arquivoNoLugarDaPasta } }),
      spool: 'qualquer',
    },
    { nome: 'AGENTORBIT_HOME apontando para um arquivo', entrada: valid(), env: () => ({ home: arquivoNoLugarDaPasta }), spool: 'qualquer' },
    { nome: 'AGENTORBIT_HOME com caracteres inválidos no Windows', entrada: valid(), env: ({ root: r }) => ({ home: join(r, 'a<b>c|d?e*f') }), spool: 'qualquer' },
    { nome: 'AGENTORBIT_HOME muito longo (> 300 caracteres)', entrada: valid(), env: ({ root: r }) => ({ home: join(r, 'p'.repeat(300), 'q'.repeat(300)) }), spool: 'qualquer' },
    { nome: 'AGENTORBIT_HOME vazio (cai em homedir)', entrada: valid(), env: ({ root: r }) => ({ home: '', extra: { HOME: join(r, 'h-vazio'), USERPROFILE: join(r, 'h-vazio') } }), spool: 'qualquer' },
    { nome: 'config.json corrompido', entrada: valid(), env: ({ root: r }) => { const h = join(r, 'cfg-ruim'); mkdirSync(h, { recursive: true }); writeFileSync(join(h, 'config.json'), '{{{ não é json'); return { home: h }; }, spool: 'qualquer' },
    { nome: 'AGENTORBIT_PORT inválido (texto)', entrada: valid(), env: () => { const h = join(root, 'port-ruim'); mkdirSync(h, { recursive: true }); writeFileSync(join(h, 'config.json'), JSON.stringify({ port: Number(port) })); return { home: h, extra: { AGENTORBIT_PORT: 'abc' } }; }, spool: 'qualquer' },
    { nome: 'stdin aberto e nunca fechado (informativo: limite próprio de 1,5 s)', entrada: 'aberto', informativo: true, spool: 'vazio' },
  ];

  for (const [i, c] of cenários.entries()) {
    const home = join(root, `home-${i}`);
    const ctx: Ctx = { root, home, port };
    const env: HookEnv = c.env ? c.env(ctx) : { home };
    env.extra = { AGENTORBIT_PORT: port, ...(env.extra ?? {}) };
    // trava de segurança: nunca deixar o hook cair na porta padrão (4747 = servidor real)
    if (env.extra.AGENTORBIT_PORT === undefined) throw new Error('cenário sem porta isolada');
    // sem home explícito e sem override de perfil: não deixa vazar para o ~/.agentorbit real
    if (env.home === undefined && !env.extra.USERPROFILE && env.extra.USERPROFILE !== '') {
      env.extra.USERPROFILE = join(root, 'perfil-isolado');
      env.extra.HOME = join(root, 'perfil-isolado');
    }
    const r: HookRun = await runHook(c.entrada, env);
    const spoolDir = join(home, 'spool');
    const arquivos = listFiles(spoolDir).filter((f) => f.endsWith('.json'));
    let tamanhoSpool = 0;
    for (const f of arquivos) tamanhoSpool += readFileSync(join(spoolDir, f)).length;

    const base = r.code === 0 && r.signal === null && r.stdoutBytes === 0 && r.stderrBytes === 0;
    const rápido = c.informativo ? r.ms < 3000 : r.ms < 1500;
    let spoolOk = true;
    if (c.spool === 'vazio') spoolOk = arquivos.length === 0;
    else if (c.spool === 'um-pequeno') spoolOk = arquivos.length === 1 && tamanhoSpool < 2048;
    const ok = base && rápido && spoolOk;
    resultados.push({
      cenário: c.nome, saída: r.code, sinal: r.signal, stdoutBytes: r.stdoutBytes, stderrBytes: r.stderrBytes,
      ms: Math.round(r.ms), arquivosNoSpool: arquivos.length, bytesNoSpool: tamanhoSpool, informativo: c.informativo === true, ok,
    });
    check(checks, c.nome, ok, `saída ${r.code}, ${Math.round(r.ms)} ms, out/err ${r.stdoutBytes}/${r.stderrBytes}, spool ${arquivos.length}`);
  }

  const maxMs = Math.max(...resultados.filter((r) => !r.informativo).map((r) => r.ms as number));
  linhas.push(`${cenários.length} cenários; maior tempo (fora o informativo): ${maxMs} ms; stdout/stderr sempre vazios`);
  cleanup(root);

  const ok = checks.every((c) => c.ok);
  const ev = writeEvidence({
    name: 'robustez-hook',
    critério: 'Hook nunca imprime e nunca sai ≠ 0, mesmo com stdin inválido ou ambiente estranho (tempo < 1,5 s)',
    ok,
    checks,
    dados: { cenários: resultados, maiorTempoMs: maxMs },
  });
  return finish(ev, linhas);
}

if (import.meta.main) process.exit(await run());
