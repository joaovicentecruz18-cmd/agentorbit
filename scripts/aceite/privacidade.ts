// Critério de privacidade: nenhum prompt, código, conteúdo de arquivo, saída de ferramenta, comando
// completo ou URL com query é gravado.
// (a) canários únicos em todos os lugares proibidos, passando pelo hook real (servidor no ar, desligado
//     = spool, e modo estrito), seguido de consulta SQL em todas as colunas de texto e varredura de bytes
//     do banco (.db/-wal/-shm) e do spool.
// (b) auditoria SOMENTE-LEITURA do banco e do spool reais (~/.agentorbit): só contagens, nunca os valores.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { check, cleanup, finish, REAL_HOME, runHook, safePort, startTestServer, tempRoot, writeEvidence, type Check, type TestServer } from './_util.ts';

const PREFIX = 'CANARIO';

// ------------------------------------------------------------------ varredura

type Achado = { onde: string; quantidade: number };

function walk(dir: string): string[] {
  const out: string[] = [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const n of names) {
    const p = join(dir, n);
    try {
      if (statSync(p).isDirectory()) out.push(...walk(p));
      else out.push(p);
    } catch {
      // sumiu no meio
    }
  }
  return out;
}

const RAW_SECRETS = [/sk-[A-Za-z0-9]{6,}/, /ghp_[A-Za-z0-9]{8,}/, /Bearer\s+[A-Za-z0-9]{6,}/];

/** Varredura de bytes de todos os arquivos sob `dir` (utf-8/latin1 sem caixa e UTF-16). */
export function scanBytes(dir: string, canaries: string[]): { arquivos: { arquivo: string; bytes: number }[]; achados: Achado[] } {
  const arquivos: { arquivo: string; bytes: number }[] = [];
  const achados: Achado[] = [];
  const utf16 = [PREFIX, PREFIX.toLowerCase(), ...canaries].map((c) => Buffer.from(c, 'utf16le'));
  for (const f of walk(dir)) {
    const buf = readFileSync(f);
    arquivos.push({ arquivo: f.slice(dir.length + 1).replaceAll('\\', '/'), bytes: buf.length });
    const text = buf.toString('latin1');
    const low = text.toLowerCase();
    let hits = 0;
    for (const c of [PREFIX.toLowerCase(), ...canaries.map((x) => x.toLowerCase())]) {
      let i = low.indexOf(c);
      while (i !== -1) {
        hits++;
        i = low.indexOf(c, i + c.length);
      }
    }
    for (const u of utf16) if (buf.includes(u)) hits++;
    for (const re of RAW_SECRETS) if (re.test(text)) hits++;
    if (hits > 0) achados.push({ onde: f.slice(dir.length + 1).replaceAll('\\', '/'), quantidade: hits });
  }
  return { arquivos, achados };
}

/** Consulta SQL em todas as colunas (de qualquer tipo, via CAST) de todas as tabelas. */
export function scanSql(dbFile: string, canaries: string[]): { tabelas: Record<string, string[]>; achados: Achado[] } {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  const tabelas: Record<string, string[]> = {};
  const achados: Achado[] = [];
  try {
    const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`).all() as { name: string }[]).map((r) => r.name);
    for (const t of tables) {
      const cols = (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
      tabelas[t] = cols;
      for (const c of cols) {
        const patterns = [`%${PREFIX}%`, '%sk-%', '%ghp\\_%', '%Bearer %'];
        let n = 0;
        for (const p of patterns) {
          const row = db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE CAST(${c} AS TEXT) LIKE ? ESCAPE '\\'`).get(p) as { n: number };
          // sk-/ghp_/Bearer só contam se NÃO forem a forma mascarada (sk-***, Bearer ***)
          if (p === `%${PREFIX}%`) n += row.n;
          else {
            const raw = db.prepare(`SELECT ${c} AS v FROM ${t} WHERE CAST(${c} AS TEXT) LIKE ? ESCAPE '\\'`).all(p) as { v: unknown }[];
            for (const r of raw) if (RAW_SECRETS.some((re) => re.test(String(r.v)))) n++;
          }
        }
        for (const can of canaries) {
          const row = db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE instr(CAST(${c} AS TEXT), ?) > 0`).get(can) as { n: number };
          n += row.n;
        }
        if (n > 0) achados.push({ onde: `${t}.${c}`, quantidade: n });
      }
    }
  } finally {
    db.close();
  }
  return { tabelas, achados };
}

// ------------------------------------------------------------------ payloads com canários

function canaryMaker() {
  const lista: string[] = [];
  const mk = (lugar: string): string => {
    const c = `${PREFIX}${lugar}${randomBytes(4).toString('hex')}`;
    lista.push(c);
    return c;
  };
  return { mk, lista };
}

function buildPayloads(root: string, mk: (l: string) => string, session: string) {
  const paiComCanário = join(root, `${mk('CWDPAI')}`);
  const cwd = join(paiComCanário, 'meu-projeto');
  mkdirSync(cwd, { recursive: true });
  const base = { session_id: session, cwd, transcript_path: join(paiComCanário, `${mk('TRANSCRIPT')}.jsonl`), permission_mode: 'default' };
  const agent = { agent_id: `ag-priv-${session}`, agent_type: 'Explore' };
  const payloads: Record<string, unknown>[] = [
    { ...base, hook_event_name: 'SessionStart', source: 'startup', model: 'claude-opus-5-5', session_title: mk('TITULOSESSAO') },
    { ...base, hook_event_name: 'UserPromptSubmit', prompt: `${mk('PROMPT')} faça isto e aquilo` },
    { ...base, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_use_id: 'toolu_w1', tool_input: { file_path: join(cwd, 'src', 'novo.ts'), content: `const x = "${mk('CODIGO')}";` } },
    { ...base, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_use_id: 'toolu_e1', tool_input: { file_path: `C:\\Users\\${mk('USUARIO')}\\segredo\\arquivo.txt`, old_string: mk('OLDSTRING'), new_string: mk('NEWSTRING') } },
    { ...base, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 'toolu_r1', tool_input: { file_path: `/home/${mk('HOMELINUX')}/chaves/id_rsa.pem` } },
    {
      ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'toolu_b1',
      tool_input: { command: `curl -H "Authorization: Bearer ${mk('CMDBEARER')}" https://api.exemplo.test/${mk('CMDURL')}`, description: `Rodar testes\nsegunda linha: sk-${mk('SK')} e ghp_${mk('GHP')} e Bearer ${mk('BEARER')}` },
    },
    { ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'toolu_b1', tool_input: { command: `echo ${mk('CMDECHO')}` }, tool_response: { stdout: mk('STDOUT'), stderr: mk('STDERR'), output: mk('OUTPUT') }, duration_ms: 40 },
    { ...base, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_use_id: 'toolu_r1', tool_input: { file_path: join(cwd, 'README.md') }, tool_response: { file: { filePath: join(cwd, 'README.md'), content: mk('CONTEUDOARQUIVO') } }, duration_ms: 5 },
    { ...base, hook_event_name: 'PreToolUse', tool_name: 'WebFetch', tool_use_id: 'toolu_f1', tool_input: { url: `https://example.com/pagina/x?token=${mk('URLQUERY')}&b=1`, prompt: mk('WEBFETCHPROMPT') } },
    { ...base, hook_event_name: 'PreToolUse', tool_name: 'WebFetch', tool_use_id: 'toolu_f2', tool_input: { url: `https://usuario:${mk('URLSENHA')}@host-interno.test:8443/a/b?c=${mk('URLQUERY2')}#${mk('URLFRAG')}` } },
    { ...base, hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_use_id: 'toolu_k1', tool_input: { skill: 'pdf', args: mk('SKILLARGS') } },
    { ...base, hook_event_name: 'PostToolUse', tool_name: 'Skill', tool_use_id: 'toolu_k1', tool_input: { skill: 'pdf', args: mk('SKILLARGS2') }, tool_response: { success: true, commandName: mk('SKILLRESP') }, duration_ms: 9 },
    { ...base, hook_event_name: 'PreToolUse', tool_name: 'WebSearch', tool_use_id: 'toolu_s1', tool_input: { query: mk('WEBSEARCH') } },
    { ...base, hook_event_name: 'PreToolUse', tool_name: 'Grep', tool_use_id: 'toolu_g1', tool_input: { pattern: mk('GREP'), path: `C:\\${mk('GREPPATH')}` } },
    { ...base, hook_event_name: 'PreToolUse', tool_name: 'Glob', tool_use_id: 'toolu_g2', tool_input: { pattern: `**/${mk('GLOB')}*.ts` } },
    {
      ...base, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_a1',
      tool_input: { subagent_type: 'Explore', description: `Revisar https://exemplo.test/a?token=${mk('DESCURL')}\nlinha dois`, prompt: mk('PROMPTSUBAGENTE'), model: 'haiku' },
    },
    { ...base, hook_event_name: 'SubagentStart', ...agent },
    { ...base, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_use_id: 'toolu_w2', tool_input: { file_path: join(cwd, 'src', 'sub.ts'), content: mk('CODIGOSUB') }, ...agent },
    { ...base, hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: 'toolu_b2', tool_input: { command: mk('CMDFALHA') }, error: mk('ERRO'), is_interrupt: false, duration_ms: 12, ...agent },
    { ...base, hook_event_name: 'SubagentStop', last_assistant_message: mk('RELATORIOSUB'), agent_transcript_path: join(paiComCanário, `${mk('AGENTTRANSCRIPT')}.jsonl`), background_tasks: [mk('BGTASK')], ...agent },
    { ...base, hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'toolu_a1', tool_input: { subagent_type: 'Explore', description: 'Revisar', prompt: mk('PROMPTSUBAGENTE2') }, tool_response: { status: 'completed', agentId: agent.agent_id, resolvedModel: 'claude-haiku-5-5', content: [{ type: 'text', text: mk('RESPOSTASUB') }], usage: { x: 1 } }, duration_ms: 800 },
    { ...base, hook_event_name: 'Notification', notification_type: 'idle_prompt', message: mk('NOTIFMSG'), title: mk('NOTIFTITLE') },
    { ...base, hook_event_name: 'Stop', last_assistant_message: mk('RESPOSTAFINAL') },
    { ...base, hook_event_name: 'SessionEnd', reason: 'other' },
  ];
  return { payloads, cwd };
}

type Gravado = { kind: string; tool: string | null; target: string | null; detail: string | null; project: string | null; agent: string | null; status: string | null };

function gravados(srv: TestServer): Gravado[] {
  return srv.server.db
    .prepare('SELECT kind, tool, target, detail, project, agent, status FROM events ORDER BY id')
    .all() as Gravado[];
}

type Cenário = { nome: string; servidor: 'no-ar' | 'desligado'; estrito: boolean };

async function rodarCenário(root: string, c: Cenário, controle: (r: unknown) => void) {
  const home = join(root, c.nome);
  const claudeHome = join(root, 'claude-vazio');
  const port = await safePort();
  const { mk, lista } = canaryMaker();
  const { payloads } = buildPayloads(root, mk, `sess-priv-${c.nome}`);
  // inclui uma descrição com caminho absoluto SEM canário, para documentar o risco residual
  payloads.splice(5, 0, {
    session_id: `sess-priv-${c.nome}`, cwd: payloads[0]?.cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'toolu_b9',
    tool_input: { command: 'x', description: 'Abrir C:\\Users\\fulano\\DESCRCAMINHO\\x.txt' },
  });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ port, strict: c.estrito }));
  let srv: TestServer | undefined;
  if (c.servidor === 'no-ar') srv = await startTestServer(home, port, { strict: c.estrito });

  const codes: { code: number | null; out: number; err: number }[] = [];
  for (const p of payloads) {
    const r = await runHook(JSON.stringify(p), { home, claudeHome });
    codes.push({ code: r.code, out: r.stdoutBytes, err: r.stderrBytes });
  }
  const etapas: Record<string, { bytes: ReturnType<typeof scanBytes>; sql?: ReturnType<typeof scanSql> }> = {};
  let rows: Gravado[] = [];

  if (c.servidor === 'desligado') {
    etapas['spool (servidor desligado)'] = { bytes: scanBytes(home, lista) };
    srv = await startTestServer(home, port, { strict: c.estrito }); // drena o spool ao subir
  }
  const dbFile = join(home, 'agentorbit.db');
  if (!srv) throw new Error('servidor ausente');
  rows = gravados(srv);
  etapas['banco ao vivo (db + wal + shm)'] = { bytes: scanBytes(home, lista), sql: scanSql(dbFile, lista) };
  const spoolRestante = existsSync(join(home, 'spool')) ? readdirSync(join(home, 'spool')).length : 0;
  await srv.close();
  etapas['depois de fechar (checkpoint)'] = { bytes: scanBytes(home, lista), sql: scanSql(dbFile, lista) };
  controle(null);
  return { home, lista, codes, etapas, rows, spoolRestante, payloads: payloads.length };
}

// ------------------------------------------------------------------ auditoria do banco/spool reais

const TEXT_LIMITS: Record<string, number> = { 'events.detail': 80, 'tasks.description': 80, 'events.target': 160, 'events.project': 64, 'tasks.project': 64, 'sessions.project': 64 };

const AUDIT_PATTERNS: Record<string, RegExp> = {
  'sk-': /\bsk-(?!\*\*\*)[A-Za-z0-9_-]{6,}/,
  'ghp_/github_pat_': /\b(?:gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{10,})/,
  Bearer: /\bBearer\s+(?!\*\*\*)\S+/i,
  AKIA: /\bAKIA[0-9A-Z]{12,}/,
  'caminho absoluto (C:\\ ou C:/)': /[A-Za-z]:[\\/]/,
  'caminho absoluto (/Users/ ou /home/)': /(?:^|[\s"'(=])\/(?:Users|home)\//,
  'URL com ?': /\b[a-z][a-z0-9+.-]*:\/\/[^\s]*\?/i,
};
const MASKED = /(?:sk-\*\*\*|gh_\*\*\*|Bearer \*\*\*|AKIA\*\*\*|jwt-\*\*\*|xox-\*\*\*|github_pat_\*\*\*)/g;

type ColAudit = { maxLen: number; comQuebraDeLinha: number; mascarados: number } & Record<string, number>;

function auditValues(values: unknown[]): ColAudit {
  const r: ColAudit = { maxLen: 0, comQuebraDeLinha: 0, mascarados: 0 };
  for (const k of Object.keys(AUDIT_PATTERNS)) r[k] = 0;
  for (const v of values) {
    if (typeof v !== 'string') continue;
    r.maxLen = Math.max(r.maxLen, Array.from(v).length);
    if (/[\r\n]/.test(v)) r.comQuebraDeLinha++;
    r.mascarados += (v.match(MASKED) ?? []).length;
    for (const [k, re] of Object.entries(AUDIT_PATTERNS)) if (re.test(v)) r[k] = (r[k] ?? 0) + 1;
  }
  return r;
}

const ALLOWED_WIRE_KEYS = new Set([
  'v', 'uid', 'ts', 'kind', 'session', 'project', 'agentId', 'agentType', 'tool', 'toolUseId', 'target', 'description', 'subagentType',
  'model', 'modelSource', 'spawnedAgentId', 'spawnStatus', 'durationMs', 'interrupted', 'source', 'reason', 'notificationType', 'strict',
]);

function auditarReal(): { dados: Record<string, unknown>; problemas: string[]; avisos: string[] } {
  const problemas: string[] = [];
  const avisos: string[] = [];
  const dados: Record<string, unknown> = { pasta: '~/.agentorbit (somente leitura; valores nunca gravados)' };
  const dbFile = join(REAL_HOME, 'agentorbit.db');
  if (!existsSync(dbFile)) {
    dados.banco = 'não existe';
  } else {
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      const tabelas: Record<string, unknown> = {};
      const names = (db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[]).map((r) => r.name);
      for (const t of names) {
        const linhas = (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
        const cols = (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string; type: string }[]).filter((c) => /TEXT/i.test(c.type));
        const porColuna: Record<string, ColAudit> = {};
        for (const c of cols) {
          const vals = (db.prepare(`SELECT ${c.name} AS v FROM ${t}`).all() as { v: unknown }[]).map((r) => r.v);
          const a = auditValues(vals);
          porColuna[c.name] = a;
          const lim = TEXT_LIMITS[`${t}.${c.name}`];
          if (lim !== undefined && a.maxLen > lim) problemas.push(`${t}.${c.name}: maior valor ${a.maxLen} > limite ${lim}`);
          if (a.comQuebraDeLinha > 0) problemas.push(`${t}.${c.name}: ${a.comQuebraDeLinha} valores com quebra de linha`);
          for (const k of Object.keys(AUDIT_PATTERNS)) {
            const n = a[k] ?? 0;
            if (n === 0) continue;
            // descrição livre pode citar um caminho (campo estruturado do Claude); fica como aviso, não como falha
            if (k.startsWith('caminho absoluto') && (t === 'events' && c.name === 'detail' || t === 'tasks' && c.name === 'description')) avisos.push(`${t}.${c.name}: ${n} valores com ${k}`);
            else problemas.push(`${t}.${c.name}: ${n} valores com ${k}`);
          }
        }
        tabelas[t] = { linhas, colunasDeTexto: porColuna };
      }
      dados.banco = { arquivo: 'agentorbit.db', tabelas };
    } finally {
      db.close();
    }
  }

  const spoolDir = join(REAL_HOME, 'spool');
  let arquivos: string[] = [];
  try {
    arquivos = readdirSync(spoolDir).filter((n) => n.endsWith('.json'));
  } catch {
    // sem spool
  }
  const porCampo: Record<string, unknown[]> = {};
  let ilegíveis = 0;
  let comChaveForaDaAllowlist = 0;
  for (const f of arquivos) {
    try {
      const o = JSON.parse(readFileSync(join(spoolDir, f), 'utf8')) as Record<string, unknown>;
      if (Object.keys(o).some((k) => !ALLOWED_WIRE_KEYS.has(k))) comChaveForaDaAllowlist++;
      for (const [k, v] of Object.entries(o)) (porCampo[k] ??= []).push(v);
    } catch {
      ilegíveis++;
    }
  }
  const campos: Record<string, ColAudit> = {};
  for (const [k, vals] of Object.entries(porCampo)) {
    const a = auditValues(vals);
    campos[k] = a;
    if (a.comQuebraDeLinha > 0) problemas.push(`spool.${k}: ${a.comQuebraDeLinha} valores com quebra de linha`);
    for (const p of Object.keys(AUDIT_PATTERNS)) if ((a[p] ?? 0) > 0) {
      if (p.startsWith('caminho absoluto') && k === 'description') avisos.push(`spool.${k}: ${a[p]} valores com ${p}`);
      else problemas.push(`spool.${k}: ${a[p]} valores com ${p}`);
    }
  }
  if (comChaveForaDaAllowlist > 0) problemas.push(`spool: ${comChaveForaDaAllowlist} arquivos com chaves fora da allowlist`);
  dados.spool = { arquivos: arquivos.length, ilegíveis, arquivosComChaveForaDaAllowlist: comChaveForaDaAllowlist, campos };
  return { dados, problemas, avisos };
}

// ------------------------------------------------------------------ principal

export async function run(): Promise<number> {
  const checks: Check[] = [];
  const root = tempRoot('privacidade');
  const linhas: string[] = [];
  const dados: Record<string, unknown> = { prefixoDosCanários: PREFIX };

  try {
    // controle positivo: o varredor precisa ENCONTRAR um canário plantado
    {
      const dir = join(root, 'controle');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'texto.bin'), Buffer.from(`xx ${PREFIX}CONTROLE1234abcd yy`));
      writeFileSync(join(dir, 'utf16.bin'), Buffer.from(`${PREFIX}CONTROLE`, 'utf16le'));
      const db = new DatabaseSync(join(dir, 'c.db'));
      db.exec(`CREATE TABLE t (a TEXT, b INTEGER); INSERT INTO t VALUES ('${PREFIX}CONTROLE', 1)`);
      db.close();
      const b = scanBytes(dir, []);
      const s = scanSql(join(dir, 'c.db'), []);
      check(checks, 'controle positivo: varredura de bytes encontra canário plantado (texto, UTF-16, SQLite)', b.achados.length >= 3 && s.achados.length === 1, `${b.achados.length} arquivos, ${s.achados.length} colunas`);
    }

    const cenários: Cenário[] = [
      { nome: 'servidor-no-ar', servidor: 'no-ar', estrito: false },
      { nome: 'servidor-desligado-spool', servidor: 'desligado', estrito: false },
      { nome: 'estrito-no-ar', servidor: 'no-ar', estrito: true },
      { nome: 'estrito-desligado-spool', servidor: 'desligado', estrito: true },
    ];
    const resumo: Record<string, unknown> = {};
    for (const c of cenários) {
      const r = await rodarCenário(root, c, () => undefined);
      const bytesOk = Object.values(r.etapas).every((e) => e.bytes.achados.length === 0);
      const sqlOk = Object.values(r.etapas).every((e) => !e.sql || e.sql.achados.length === 0);
      const hookOk = r.codes.every((x) => x.code === 0 && x.out === 0 && x.err === 0);
      const nCanários = r.lista.length;
      const tabelas = Object.values(r.etapas).find((e) => e.sql)?.sql?.tabelas ?? {};
      const nColunas = Object.values(tabelas).reduce((a, cols) => a + cols.length, 0);
      const arquivos = Object.values(r.etapas).flatMap((e) => e.bytes.arquivos.map((a) => a.arquivo));
      check(checks, `[${c.nome}] ${nCanários} canários em ${r.payloads} payloads: zero ocorrências nos bytes (${Object.keys(r.etapas).join('; ')})`, bytesOk, JSON.stringify(Object.values(r.etapas).flatMap((e) => e.bytes.achados)));
      check(checks, `[${c.nome}] zero ocorrências via SQL em ${nColunas} colunas de ${Object.keys(tabelas).length} tabelas`, sqlOk, JSON.stringify(Object.values(r.etapas).flatMap((e) => e.sql?.achados ?? [])));
      check(checks, `[${c.nome}] hook: saída 0 e stdout/stderr vazios em todos os payloads`, hookOk);
      check(checks, `[${c.nome}] spool vazio depois de gravar`, r.spoolRestante === 0, `${r.spoolRestante} arquivos`);

      // a allowlist funciona: o que É gravado
      const alvos = r.rows.filter((x) => x.target !== null).map((x) => x.target);
      const detalhes = r.rows.filter((x) => x.detail !== null).map((x) => x.detail);
      const projetos = [...new Set(r.rows.map((x) => x.project))];
      if (c.estrito) {
        // em Agent/Task, 'target' guarda o tipo do subagente (estrutura, não conteúdo)
        const alvosDeConteúdo = r.rows.filter((x) => x.target !== null && x.tool !== 'Agent' && x.tool !== 'Task');
        check(checks, `[${c.nome}] modo estrito: nenhum alvo/descrição gravado (fora o tipo do subagente)`, alvosDeConteúdo.length === 0 && detalhes.length === 0, `${alvosDeConteúdo.length} alvos, ${detalhes.length} descrições`);
      } else {
        const t = (x: string) => alvos.includes(x);
        const esperadoOk = t('src/novo.ts') && t('…/arquivo.txt') && t('…/id_rsa.pem') && t('README.md') && t('example.com') && t('host-interno.test');
        check(checks, `[${c.nome}] allowlist: caminho relativo, "…/arquivo" fora do projeto e só o host das URLs`, esperadoOk, JSON.stringify(alvos));
        const bash = detalhes.find((d) => d?.startsWith('Rodar testes'));
        check(checks, `[${c.nome}] descrição: sem quebra de linha e segredos mascarados`, !!bash && !/[\r\n]/.test(bash) && bash.includes('sk-***') && bash.includes('gh_***') && bash.includes('Bearer ***'), bash ?? 'ausente');
        const ag = detalhes.find((d) => d?.startsWith('Revisar https://exemplo.test/a'));
        check(checks, `[${c.nome}] descrição de Agent: URL sem query`, !!ag && !ag.includes('?') && !ag.includes('token'), ag ?? 'ausente');
      }
      check(checks, `[${c.nome}] projeto = só o nome da pasta`, projetos.every((p) => p === 'meu-projeto'), JSON.stringify(projetos));
      resumo[c.nome] = {
        canários: nCanários, payloads: r.payloads, etapas: Object.fromEntries(Object.entries(r.etapas).map(([k, e]) => [k, { arquivosVarridos: e.bytes.arquivos, achadosBytes: e.bytes.achados, achadosSql: e.sql?.achados ?? 'n/a' }])),
        tabelasEColunasConsultadas: tabelas, arquivosVarridos: [...new Set(arquivos)],
        gravado: { eventos: r.rows.length, alvos: [...new Set(alvos)], descrições: [...new Set(detalhes)], projetos, ferramentas: [...new Set(r.rows.map((x) => x.tool).filter(Boolean))] },
        códigosDoHook: [...new Set(r.codes.map((x) => x.code))],
      };
      linhas.push(`${c.nome}: ${nCanários} canários, ${r.rows.length} eventos gravados, 0 ocorrências`);
      // risco residual documentado: descrição livre (campo do Claude) com caminho absoluto
      if (!c.estrito) {
        const caminho = detalhes.some((d) => d?.includes('DESCRCAMINHO'));
        (resumo[c.nome] as Record<string, unknown>).riscoResidual = {
          descriçãoComCaminhoAbsolutoÉGravada: caminho,
          nota: 'tool_input.description (Agent/Bash) é texto escrito pelo Claude; a sanitização remove quebras, query de URL e segredos, mas não mascara caminhos absolutos. O modo estrito remove a descrição.',
        };
      }
    }
    dados.cenários = resumo;

    // (b) auditoria somente-leitura do real
    const real = auditarReal();
    dados.auditoriaReal = { ...real.dados, problemas: real.problemas, avisos: real.avisos };
    check(checks, '(b) banco e spool reais: zero segredos, URLs com query, quebras de linha, valores acima do limite', real.problemas.length === 0, real.problemas.length ? real.problemas.join('; ') : 'só contagens');
    linhas.push(`auditoria real: ${real.problemas.length} problemas, ${real.avisos.length} avisos${real.avisos.length ? ` (${real.avisos.join('; ')})` : ''}`);
  } finally {
    cleanup(root);
  }

  const ok = checks.every((c) => c.ok);
  const ev = writeEvidence({
    name: 'privacidade',
    critério: 'Nenhum prompt, código, saída, comando completo ou URL com query é gravado (canários + SQL + varredura de bytes; auditoria do real só leitura)',
    ok,
    checks,
    dados,
  });
  return finish(ev, linhas);
}

if (import.meta.main) process.exit(await run());
