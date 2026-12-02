import { describe, expect, it } from 'vitest';
import {
  cleanId,
  cleanText,
  extractEvent,
  modelFamily,
  projectName,
  relativeTarget,
  urlHost,
  validateWireEvent,
} from '../hook/sanitize.mjs';

const meta = { uid: 'uid-1', ts: 1_700_000_000_000 };
const base = { session_id: 's1', cwd: 'C:\\Users\\ana\\code\\meu-app' };
const ex = (payload: Record<string, unknown>, strict = false) => extractEvent({ ...base, ...payload }, { ...meta, strict });

describe('cleanText', () => {
  it('remove quebras de linha e controles', () => {
    expect(cleanText('a\nb\r\nc\td\u0000e')).toBe('a b c d e');
  });
  it('trunca em 80 com reticências', () => {
    const out = cleanText('x'.repeat(200))!;
    expect(Array.from(out)).toHaveLength(80);
    expect(out.endsWith('…')).toBe(true);
    expect(cleanText('x'.repeat(80))).toBe('x'.repeat(80));
  });
  it('remove query e fragmento de URL', () => {
    expect(cleanText('veja https://a.com/p?q=CANARIO&x=1 ok')).toBe('veja https://a.com/p ok');
    expect(cleanText('https://a.com/p#frag')).toBe('https://a.com/p');
  });
  it.each([
    ['sk-abcdef123456', 'sk-***'],
    ['ghp_abcdefgh12345678', 'gh_***'],
    ['github_pat_abcdefghij1234', 'github_pat_***'],
    ['Authorization: Bearer abc.def-123', 'Bearer ***'],
    ['AKIAABCDEFGHIJKLMNOP', 'AKIA***'],
    ['eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.abcDEF123', 'jwt-***'],
    ['password=hunter2', 'password=***'],
  ])('mascara segredo %s', (input, expected) => {
    const out = cleanText(input)!;
    expect(out).toContain(expected);
    expect(out).not.toMatch(/hunter2|abcdef123456|abcdefgh12345678|ABCDEFGHIJKLMNOP|abc\.def-123/);
  });
  it('não mascara nomes de arquivo comuns', () => {
    for (const n of ['package-lock.json', 'src/components/UserProfileSettings.tsx', 'README.md', 'my_very_long_but_plain_file_name_here.ts']) {
      expect(cleanText(n)).toBe(n);
    }
  });
  it('devolve undefined para vazio ou não-string', () => {
    expect(cleanText('   \n ')).toBeUndefined();
    expect(cleanText(42)).toBeUndefined();
    expect(cleanText(undefined)).toBeUndefined();
  });
});

describe('cleanId', () => {
  it('aceita ids e nomes comuns', () => {
    for (const v of ['general-purpose', 'Explore', 'mcp__x__y', 'claude-sonnet-5-5', 'toolu_01ABC', 'a.b:c@d/e']) {
      expect(cleanId(v)).toBe(v);
    }
  });
  it('rejeita caracteres perigosos', () => {
    for (const v of ['a;b', 'a\nb', 'a\tb', 'a  b', '$(x)', '', '   ', 'a|b', 'a`b`']) {
      expect(cleanId(v)).toBeUndefined();
    }
  });
  it('apara espaços nas pontas e rejeita tipos errados', () => {
    expect(cleanId('  Explore  ')).toBe('Explore');
    expect(cleanId(5)).toBeUndefined();
    expect(cleanId(null)).toBeUndefined();
  });
  it('respeita tamanho máximo e segredos', () => {
    expect(cleanId('z'.repeat(129))).toBeUndefined();
    expect(cleanId('z'.repeat(128))).toBe('z'.repeat(128));
    expect(cleanId('sk-abcdef123456')).toBeUndefined();
  });
});

describe('projectName', () => {
  it('pega só a última pasta', () => {
    expect(projectName('C:\\Users\\ana\\code\\meu-app')).toBe('meu-app');
    expect(projectName('C:\\Users\\ana\\code\\meu-app\\')).toBe('meu-app');
    expect(projectName('/c/Users/ana/code/meu-app')).toBe('meu-app');
    expect(projectName('/home/ana/meu-app')).toBe('meu-app');
  });
  it('vazio ou inválido', () => {
    expect(projectName('')).toBeUndefined();
    expect(projectName(undefined)).toBeUndefined();
  });
});

describe('relativeTarget', () => {
  const cwd = 'C:\\Users\\ana\\code\\meu-app';
  it('Windows', () => {
    expect(relativeTarget('C:\\Users\\ana\\code\\meu-app\\src\\a.ts', cwd)).toBe('src/a.ts');
    expect(relativeTarget('C:/Users/ana/code/meu-app/src/a.ts', cwd)).toBe('src/a.ts');
  });
  it('estilo Git Bash', () => {
    expect(relativeTarget('/c/Users/ana/code/meu-app/src/a.ts', '/c/Users/ana/code/meu-app')).toBe('src/a.ts');
    expect(relativeTarget('/c/Users/ana/code/meu-app/src/a.ts', cwd)).toBe('src/a.ts');
  });
  it('POSIX', () => {
    expect(relativeTarget('/home/ana/app/src/a.ts', '/home/ana/app')).toBe('src/a.ts');
  });
  it('relativo', () => {
    expect(relativeTarget('src/a.ts', cwd)).toBe('src/a.ts');
    expect(relativeTarget('src/a.ts', '/home/ana/app')).toBe('src/a.ts');
  });
  it('fora do projeto vira …/arquivo', () => {
    expect(relativeTarget('C:\\Users\\ana\\.ssh\\id_rsa', cwd)).toBe('…/id_rsa');
    expect(relativeTarget('/etc/passwd', '/home/ana/app')).toBe('…/passwd');
    expect(relativeTarget('D:\\outro\\x.txt', cwd)).toBe('…/x.txt');
    expect(relativeTarget('../fora/y.ts', '/home/ana/app')).toBe('…/y.ts');
  });
  it('maiúsculas/minúsculas diferentes no Windows', () => {
    expect(relativeTarget('c:\\users\\ANA\\code\\Meu-App\\src\\a.ts', cwd)).toBe('src/a.ts');
  });
  it('sem cwd só o nome do arquivo', () => {
    expect(relativeTarget('C:\\x\\y\\z.ts', undefined)).toBe('…/z.ts');
  });
  it('vazio', () => {
    expect(relativeTarget('', cwd)).toBeUndefined();
    expect(relativeTarget(undefined, cwd)).toBeUndefined();
  });
});

describe('urlHost', () => {
  it('só o host', () => {
    expect(urlHost('https://user:pass@docs.example.com:8080/a/b?q=CANARIO#x')).toBe('docs.example.com');
    expect(urlHost('http://localhost:3000/x')).toBe('localhost');
  });
  it('inválida', () => {
    expect(urlHost('não é url')).toBeUndefined();
    expect(urlHost(7)).toBeUndefined();
  });
});

describe('modelFamily', () => {
  it('detecta a família', () => {
    expect(modelFamily('claude-haiku-4-5')).toBe('haiku');
    expect(modelFamily('claude-sonnet-5-5')).toBe('sonnet');
    expect(modelFamily('Claude-OPUS-4')).toBe('opus');
    expect(modelFamily('fable')).toBe('fable');
    expect(modelFamily('gpt-x')).toBeNull();
    expect(modelFamily(undefined)).toBeNull();
  });
});

describe('extractEvent', () => {
  it('descarta payloads inválidos', () => {
    expect(extractEvent(null, meta)).toBeNull();
    expect(extractEvent([], meta)).toBeNull();
    expect(extractEvent({ session_id: 's' }, meta)).toBeNull();
    expect(extractEvent({ hook_event_name: 'Stop' }, meta)).toBeNull();
    expect(extractEvent({ session_id: 's', hook_event_name: 'Desconhecido' }, meta)).toBeNull();
    expect(extractEvent({ session_id: 's', hook_event_name: 'constructor' }, meta)).toBeNull();
  });

  it('SessionStart: source e model', () => {
    expect(ex({ hook_event_name: 'SessionStart', source: 'resume', model: 'claude-opus-4', session_title: 'SEGREDO' })).toEqual({
      v: 1, uid: 'uid-1', ts: meta.ts, kind: 'session_start', session: 's1', project: 'meu-app', source: 'resume', model: 'claude-opus-4', modelSource: 'session',
    });
    expect(ex({ hook_event_name: 'SessionStart', source: 'invalido' })).not.toHaveProperty('source');
  });

  it('SessionEnd: reason', () => {
    expect(ex({ hook_event_name: 'SessionEnd', reason: 'logout' })?.reason).toBe('logout');
    expect(ex({ hook_event_name: 'SessionEnd', reason: 'qualquer coisa' })?.reason).toBe('other');
    expect(ex({ hook_event_name: 'SessionEnd' })).not.toHaveProperty('reason');
  });

  it('UserPromptSubmit: ignora o prompt', () => {
    const ev = ex({ hook_event_name: 'UserPromptSubmit', prompt: 'CANARIO', session_title: 'CANARIO' })!;
    expect(ev.kind).toBe('prompt');
    expect(JSON.stringify(ev)).not.toContain('CANARIO');
  });

  it('PreToolUse Read: alvo relativo; ignora o resto do input', () => {
    const ev = ex({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 'tu1', tool_input: { file_path: 'C:\\Users\\ana\\code\\meu-app\\src\\a.ts', content: 'CANARIO' } })!;
    expect(ev).toMatchObject({ kind: 'tool_start', tool: 'Read', toolUseId: 'tu1', target: 'src/a.ts' });
    expect(ev).not.toHaveProperty('durationMs');
    expect(JSON.stringify(ev)).not.toContain('CANARIO');
  });

  it('NotebookEdit usa notebook_path', () => {
    expect(ex({ hook_event_name: 'PreToolUse', tool_name: 'NotebookEdit', tool_input: { notebook_path: 'C:\\Users\\ana\\code\\meu-app\\n.ipynb' } })?.target).toBe('n.ipynb');
  });

  it('Bash: só a descrição, nunca o comando', () => {
    const ev = ex({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'curl CANARIO', description: 'Baixa\ndados' } })!;
    expect(ev.description).toBe('Baixa dados');
    expect(ev).not.toHaveProperty('target');
    expect(JSON.stringify(ev)).not.toContain('CANARIO');
  });

  it('Grep/Glob/WebSearch: sem alvo nem descrição', () => {
    for (const tool of ['Grep', 'Glob', 'WebSearch']) {
      const ev = ex({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { pattern: 'CANARIO', query: 'CANARIO', path: '/x', description: 'CANARIO' } })!;
      expect(ev.tool).toBe(tool);
      expect(ev).not.toHaveProperty('target');
      expect(ev).not.toHaveProperty('description');
    }
  });

  it('WebFetch: só o host', () => {
    const ev = ex({ hook_event_name: 'PreToolUse', tool_name: 'WebFetch', tool_input: { url: 'https://u:p@exemplo.com/a?q=CANARIO', prompt: 'CANARIO' } })!;
    expect(ev.target).toBe('exemplo.com');
    expect(JSON.stringify(ev)).not.toContain('CANARIO');
  });

  it('Agent PreToolUse: subagent_type, model, description', () => {
    const ev = ex({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'tu2', tool_input: { subagent_type: 'Explore', model: 'haiku', description: 'Explorar', prompt: 'CANARIO' } })!;
    expect(ev).toMatchObject({ tool: 'Agent', subagentType: 'Explore', model: 'haiku', modelSource: 'input', description: 'Explorar' });
    expect(JSON.stringify(ev)).not.toContain('CANARIO');
  });

  it('Agent PostToolUse: resposta (agentId, status, resolvedModel, duração)', () => {
    const ev = ex({
      hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'tu2',
      tool_input: { subagent_type: 'Explore', model: 'haiku' },
      tool_response: { status: 'async_launched', agentId: 'ag-9', resolvedModel: 'claude-haiku-4-5', totalDurationMs: 1234, content: 'CANARIO' },
    })!;
    expect(ev).toMatchObject({ kind: 'tool_end', spawnedAgentId: 'ag-9', spawnStatus: 'async_launched', model: 'claude-haiku-4-5', modelSource: 'resolved', durationMs: 1234 });
    expect(JSON.stringify(ev)).not.toContain('CANARIO');
    const withDuration = ex({ hook_event_name: 'PostToolUse', tool_name: 'Agent', duration_ms: 50, tool_response: { totalDurationMs: 999 } })!;
    expect(withDuration.durationMs).toBe(50);
  });

  it('Agent PostToolUseFailure: interrupted e duração', () => {
    const ev = ex({ hook_event_name: 'PostToolUseFailure', tool_name: 'Agent', tool_use_id: 'tu3', is_interrupt: true, duration_ms: 10, error: 'CANARIO', tool_input: { subagent_type: 'Plan' } })!;
    expect(ev).toMatchObject({ kind: 'tool_error', subagentType: 'Plan', interrupted: true, durationMs: 10 });
    expect(JSON.stringify(ev)).not.toContain('CANARIO');
    expect(ex({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash' })?.interrupted).toBe(false);
  });

  it('PostToolUse comum: duração, sem resposta', () => {
    const ev = ex({ hook_event_name: 'PostToolUse', tool_name: 'Bash', duration_ms: 42.6, tool_response: { stdout: 'CANARIO' } })!;
    expect(ev.durationMs).toBe(43);
    expect(JSON.stringify(ev)).not.toContain('CANARIO');
  });

  it('SubagentStart/Stop: agent_id e agent_type', () => {
    expect(ex({ hook_event_name: 'SubagentStart', agent_id: 'ag-1', agent_type: 'Explore' })).toMatchObject({ kind: 'subagent_start', agentId: 'ag-1', agentType: 'Explore' });
    const stop = ex({ hook_event_name: 'SubagentStop', agent_id: 'ag-1', agent_type: 'Explore', last_assistant_message: 'CANARIO', agent_transcript_path: 'CANARIO' })!;
    expect(stop.kind).toBe('subagent_stop');
    expect(JSON.stringify(stop)).not.toContain('CANARIO');
  });

  it('Stop: só o fato', () => {
    const ev = ex({ hook_event_name: 'Stop', last_assistant_message: 'CANARIO' })!;
    expect(ev.kind).toBe('stop');
    expect(JSON.stringify(ev)).not.toContain('CANARIO');
  });

  it('Notification: só o tipo', () => {
    const ev = ex({ hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'CANARIO', title: 'CANARIO' })!;
    expect(ev.notificationType).toBe('idle_prompt');
    expect(JSON.stringify(ev)).not.toContain('CANARIO');
  });

  it('hook dentro de subagente carrega agentId/agentType', () => {
    expect(ex({ hook_event_name: 'PreToolUse', tool_name: 'Read', agent_id: 'ag-2', agent_type: 'Explore', tool_input: {} })).toMatchObject({ agentId: 'ag-2', agentType: 'Explore' });
  });

  it('modo estrito: sem alvo nem descrição, com strict: true', () => {
    const read = ex({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'a.ts' } }, true)!;
    expect(read.strict).toBe(true);
    expect(read).not.toHaveProperty('target');
    const bash = ex({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { description: 'x' } }, true)!;
    expect(bash).not.toHaveProperty('description');
    const agent = ex({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: 'Explore', description: 'x' } }, true)!;
    expect(agent).not.toHaveProperty('description');
    expect(agent.subagentType).toBe('Explore');
    expect(ex({ hook_event_name: 'Stop' })).not.toHaveProperty('strict');
  });
});

describe('validateWireEvent', () => {
  const good = { v: 1, uid: 'u1', ts: 1_700_000_000_000, kind: 'tool_start', session: 's1' };

  it('aceita o mínimo e descarta campos desconhecidos', () => {
    const out = validateWireEvent({ ...good, prompt: 'CANARIO', extra: { a: 1 }, tool: 'Read' })!;
    expect(out).toEqual({ ...good, tool: 'Read' });
  });

  it('re-sanitiza campos de texto', () => {
    const out = validateWireEvent({ ...good, target: 'https://a.com/x?q=CANARIO', description: 'a\nb sk-abcdef123456', project: 'p\n'.repeat(100), tool: 'a;b' })!;
    expect(out.target).toBe('https://a.com/x');
    expect(out.description).toBe('a b sk-***');
    expect(out.tool).toBeUndefined();
    expect(Array.from(out.project!).length).toBeLessThanOrEqual(64);
  });

  it('modo estrito remove target e description', () => {
    const out = validateWireEvent({ ...good, strict: true, target: 'x', description: 'y' })!;
    expect(out.strict).toBe(true);
    expect(out).not.toHaveProperty('target');
    expect(out).not.toHaveProperty('description');
  });

  it('valida enums e números', () => {
    const out = validateWireEvent({ ...good, modelSource: 'x', source: 'resume', reason: 'nope', spawnStatus: 'completed', durationMs: -1, interrupted: 'sim' })!;
    expect(out).toMatchObject({ source: 'resume', spawnStatus: 'completed' });
    for (const k of ['modelSource', 'reason', 'durationMs', 'interrupted']) expect(out).not.toHaveProperty(k);
  });

  it.each([
    ['sem v', { ...good, v: undefined }],
    ['v errado', { ...good, v: 2 }],
    ['sem uid', { ...good, uid: undefined }],
    ['sem session', { ...good, session: undefined }],
    ['sem kind', { ...good, kind: undefined }],
    ['kind inválido', { ...good, kind: 'hack' }],
    ['sem ts', { ...good, ts: undefined }],
    ['ts negativo', { ...good, ts: -5 }],
    ['ts string', { ...good, ts: '123' }],
    ['array', []],
    ['null', null],
  ])('rejeita %s', (_n, obj) => {
    expect(validateWireEvent(obj)).toBeNull();
  });

  it('o resultado de extractEvent passa na validação sem mudar', () => {
    const ev = ex({ hook_event_name: 'PostToolUse', tool_name: 'Agent', duration_ms: 5, tool_input: { subagent_type: 'Explore', description: 'ok' }, tool_response: { agentId: 'a1', status: 'completed', resolvedModel: 'claude-haiku-4-5' } })!;
    expect(validateWireEvent(JSON.parse(JSON.stringify(ev)))).toEqual(ev);
  });
});
