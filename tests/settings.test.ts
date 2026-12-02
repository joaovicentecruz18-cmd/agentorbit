import { describe, expect, it } from 'vitest';
import { HOOK_EVENTS } from '../hook/sanitize.mjs';
import {
  buildHandler,
  deepEqual,
  diff,
  isOurHandler,
  merge,
  parseSettings,
  serializeSettings,
  unmerge,
  type JsonObject,
} from '../src/cli/settings.ts';

const NODE = 'C:\\Program Files\\nodejs\\node.exe';
const HOOK = 'C:\\Users\\x\\.agentorbit\\hook\\agentorbit-hook.mjs';
const handler = buildHandler(NODE, HOOK);

describe('buildHandler / isOurHandler', () => {
  it('monta a forma exec', () => {
    expect(handler).toEqual({ type: 'command', command: NODE, args: [HOOK], async: true, timeout: 10 });
  });
  it('reconhece exec (barras e maiúsculas), shell antigo e ignora o resto', () => {
    expect(isOurHandler(handler)).toBe(true);
    expect(isOurHandler({ type: 'command', command: 'node', args: ['c:/A/AgentOrbit-Hook.MJS'] })).toBe(true);
    expect(isOurHandler({ type: 'command', command: 'node "C:\\a\\agentorbit-hook.mjs"' })).toBe(true);
    expect(isOurHandler({ type: 'command', command: 'echo oi' })).toBe(false);
    expect(isOurHandler({ type: 'http', url: 'x', args: ['agentorbit-hook.mjs'] })).toBe(false);
    expect(isOurHandler(null)).toBe(false);
  });
});

describe('merge', () => {
  it('cria hooks em {} para todos os 10 eventos', () => {
    const out = merge({}, handler);
    expect(Object.keys(out.hooks as object)).toEqual(HOOK_EVENTS);
    expect(HOOK_EVENTS).toHaveLength(10);
    for (const ev of HOOK_EVENTS) {
      expect((out.hooks as JsonObject)[ev]).toEqual([{ hooks: [handler] }]);
    }
  });

  it('preserva outras chaves e a ordem delas', () => {
    const src = { model: 'opus', permissions: { allow: ['Bash(ls)'] }, env: { A: '1' } };
    const out = merge(src, handler);
    expect(Object.keys(out)).toEqual(['model', 'permissions', 'env', 'hooks']);
    expect(out.permissions).toEqual(src.permissions);
    expect(src).not.toHaveProperty('hooks'); // entrada intocada
  });

  it('mantém hooks do usuário na ordem e põe o nosso no fim; respeita matcher', () => {
    const userA = { matcher: 'Bash', hooks: [{ type: 'command', command: 'a.sh' }] };
    const userB = { hooks: [{ type: 'command', command: 'b.sh' }, { type: 'command', command: 'c.sh' }] };
    const src = { hooks: { PreToolUse: [userA, userB], Custom: [{ hooks: [] }] } };
    const out = merge(src, handler);
    const pre = (out.hooks as JsonObject).PreToolUse as unknown[];
    expect(pre).toEqual([userA, userB, { hooks: [handler] }]);
    expect((out.hooks as JsonObject).Custom).toEqual([{ hooks: [] }]);
    expect(Object.keys(out.hooks as object).slice(0, 2)).toEqual(['PreToolUse', 'Custom']);
  });

  it('é idempotente e substitui no lugar quando o handler muda', () => {
    const once = merge({}, handler);
    expect(merge(once, handler)).toEqual(once);
    const other = buildHandler('D:\\node\\node.exe', HOOK);
    const twice = merge(once, other);
    for (const ev of HOOK_EVENTS) {
      expect((twice.hooks as JsonObject)[ev]).toEqual([{ hooks: [other] }]);
    }
  });

  it('substitui no lugar mesmo dentro de grupo com handler do usuário e troca a forma shell antiga', () => {
    const user = { type: 'command', command: 'u.sh' };
    const old = { type: 'command', command: 'node C:\\a\\agentorbit-hook.mjs' };
    const src = { hooks: { Stop: [{ matcher: 'x', hooks: [user, old, user] }] } };
    const out = merge(src, handler);
    expect((out.hooks as JsonObject).Stop).toEqual([{ matcher: 'x', hooks: [user, handler, user] }]);
  });

  it('descarta duplicatas nossas', () => {
    const src = { hooks: { Stop: [{ hooks: [handler] }, { hooks: [handler] }] } };
    expect(((merge(src, handler).hooks as JsonObject).Stop as unknown[])).toEqual([{ hooks: [handler] }]);
  });

  it('lança se hooks ou evento têm tipo inesperado', () => {
    expect(() => merge({ hooks: [] }, handler)).toThrow();
    expect(() => merge({ hooks: { Stop: {} } }, handler)).toThrow();
  });
});

describe('unmerge', () => {
  it('remove só os nossos (inclui forma shell) e preserva o resto', () => {
    const user = { matcher: 'Bash', hooks: [{ type: 'command', command: 'a.sh' }] };
    const mixed = { hooks: [{ type: 'command', command: 'b.sh' }, handler] };
    const shell = { hooks: [{ type: 'command', command: 'node "C:\\old\\agentorbit-hook.mjs"' }] };
    const src = { model: 'm', hooks: { PreToolUse: [user, mixed, shell], Stop: [{ hooks: [handler] }] } };
    expect(unmerge(src)).toEqual({
      model: 'm',
      hooks: { PreToolUse: [user, { hooks: [{ type: 'command', command: 'b.sh' }] }] },
    });
  });

  it('merge seguido de unmerge devolve o original', () => {
    const src = { model: 'm', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'z' }] }] } };
    expect(unmerge(merge(src, handler))).toEqual(src);
    expect(unmerge(merge({}, handler))).toEqual({});
  });

  it('não remove vazios que já existiam', () => {
    const src = { hooks: { Stop: [], PreToolUse: [{ hooks: [] }] } };
    expect(unmerge(src)).toEqual(src);
    expect(unmerge({ hooks: {} })).toEqual({ hooks: {} });
  });

  it('remove o objeto hooks só quando esvaziou pela remoção', () => {
    expect(unmerge({ a: 1, hooks: { Stop: [{ hooks: [handler] }] } })).toEqual({ a: 1 });
  });
});

describe('parseSettings / serializeSettings', () => {
  it('vazio e espaços → {}', () => {
    expect(parseSettings('').value).toEqual({});
    expect(parseSettings('  \n\t ').value).toEqual({});
    expect(parseSettings('\uFEFF').format.bom).toBe(true);
  });
  it('lança em JSON inválido e topo não-objeto', () => {
    expect(() => parseSettings('{ "a": ')).toThrow();
    expect(() => parseSettings('[]')).toThrow();
    expect(() => parseSettings('42')).toThrow();
    expect(() => parseSettings('null')).toThrow();
  });
  it('detecta BOM, CRLF, tab/espaços e quebra final, e round-trip é exato', () => {
    const samples = [
      '\uFEFF{\r\n\t"a": 1,\r\n\t"b": { "c": 2 }\r\n}\r\n',
      '{\n    "a": 1\n}',
      '{\n  "a": [\n    1\n  ]\n}\n',
    ];
    for (const s of samples) {
      const p = parseSettings(s);
      expect(serializeSettings(p.value, p.format)).toBe(s.replace('{ "c": 2 }', '{\r\n\t\t"c": 2\r\n\t}'));
    }
    expect(parseSettings(samples[1] as string).format).toMatchObject({ indent: '    ', finalNewline: false, eol: '\n' });
    expect(parseSettings(samples[0] as string).format).toMatchObject({ indent: '\t', bom: true, eol: '\r\n' });
  });
  it('padrão: 2 espaços, LF', () => {
    expect(parseSettings('{"a":1}').format).toMatchObject({ indent: '  ', eol: '\n', bom: false });
  });
});

describe('diff / deepEqual', () => {
  it('marca + e - com contexto', () => {
    const a = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'].join('\n');
    const b = ['1', '2', '3', '4', 'X', '6', '7', '8', '9', '10'].join('\n');
    const d = diff(a, b).split('\n');
    expect(d).toContain('- 5');
    expect(d).toContain('+ X');
    expect(d).toContain('  2');
    expect(d).not.toContain('  1');
    expect(diff(a, a)).toBe('');
  });
  it('marca linhas só adicionadas', () => {
    expect(diff('{}', '{\n  "a": 1\n}').split('\n').filter((l) => l.startsWith('+ '))).toHaveLength(3);
  });
  it('deepEqual ignora ordem das chaves, não de arrays', () => {
    expect(deepEqual({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true);
    expect(deepEqual([1, 2], [2, 1])).toBe(false);
    expect(deepEqual({ a: undefined }, {})).toBe(false);
  });
});
