// Skills: sanitização no hook, gravação no banco, catálogo da pasta, migração v2 -> v3 e servidor.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { extractEvent, validateWireEvent } from '../hook/sanitize.mjs';
import { readSkillName, readSkillsDir, skillViews, syncSkills, type SkillDef } from '../src/core/catalog.ts';
import { openDb, schemaVersion } from '../src/core/db.ts';
import { applyEvent } from '../src/core/ingest.ts';
import { MIGRATIONS } from '../src/core/migrations.ts';
import { resolvePaths } from '../src/core/paths.ts';
import { applyStrict } from '../src/core/strict.ts';
import { DEFAULT_CONFIG } from '../src/server/config.ts';
import { createServer, type AgentOrbitServer } from '../src/server/server.ts';
import { createSimulator } from '../src/server/simulate.ts';
import type { ServerMessage } from '../src/shared/protocol.ts';
import { ev, row, rows, tempDb, tempDir } from './helpers.ts';

const CANARY = 'CANARIO_ARGS_SECRETOS_77';
/** Lista de skills "instaladas" só com nomes (sem descrição). */
const defs = (...names: string[]): SkillDef[] => names.map((name) => ({ name }));
const meta = { uid: 'u1', ts: 1_700_000_000_000 };
const hook = (toolInput: unknown, strict = false, name = 'PreToolUse') =>
  extractEvent({ session_id: 's1', cwd: 'C:\\x\\app', hook_event_name: name, tool_name: 'Skill', tool_use_id: 'tu1', tool_input: toolInput }, { ...meta, strict });

describe('sanitização da ferramenta Skill', () => {
  it('grava só o nome da skill (também com prefixo de plugin) e nunca os args', () => {
    expect(hook({ skill: 'pdf', args: CANARY })?.skill).toBe('pdf');
    expect(hook({ skill: 'anthropic-skills:pdf', args: CANARY })?.skill).toBe('anthropic-skills:pdf');
    const e = hook({ skill: 'pdf', args: CANARY })!;
    expect(JSON.stringify(e)).not.toContain(CANARY);
    expect(e).not.toHaveProperty('description');
    expect(e).not.toHaveProperty('target');
  });

  it('nome com cara de segredo, inválido ou ausente é rejeitado', () => {
    expect(hook({ skill: 'sk-abcdef123456' })).not.toHaveProperty('skill');
    expect(hook({ skill: 'a\nb' })).not.toHaveProperty('skill');
    expect(hook({ skill: 42, args: 'x' })).not.toHaveProperty('skill');
    expect(hook({ args: CANARY })).not.toHaveProperty('skill');
    expect(hook('texto')).not.toHaveProperty('skill');
  });

  it('modo estrito mantém o nome (é identificador)', () => {
    expect(hook({ skill: 'commit', args: CANARY }, true)).toMatchObject({ tool: 'Skill', skill: 'commit', strict: true });
    for (const name of ['PostToolUse', 'PostToolUseFailure']) expect(hook({ skill: 'commit' }, true, name)?.skill).toBe('commit');
  });

  it('skill só vale na ferramenta Skill; validateWireEvent revalida', () => {
    const base = { v: 1, uid: 'u', ts: 5, kind: 'tool_start', session: 's' };
    expect(validateWireEvent({ ...base, tool: 'Skill', skill: 'pdf' })?.skill).toBe('pdf');
    expect(validateWireEvent({ ...base, tool: 'Read', skill: 'pdf' })).not.toHaveProperty('skill');
    expect(validateWireEvent({ ...base, tool: 'Skill', skill: 'sk-abcdef123456' })).not.toHaveProperty('skill');
    expect(applyStrict({ ...base, tool: 'Skill', skill: 'pdf', target: 'x' })).toMatchObject({ skill: 'pdf' });
  });
});

describe('banco', () => {
  it('uso no tool_start, erro no tool_error, running volta a zero; evento guarda a skill', () => {
    const t = tempDb();
    try {
      const s = { tool: 'Skill' as const, skill: 'pdf' };
      applyEvent(t.db, ev('tool_start', { ...s, toolUseId: 'a' }));
      expect(skillViews(t.db)[0]).toMatchObject({ name: 'pdf', slot: 0, uses: 1, errors: 0, running: 1, installed: false });
      applyEvent(t.db, ev('tool_end', { ...s, toolUseId: 'a' }));
      applyEvent(t.db, ev('tool_start', { ...s, toolUseId: 'b' }));
      applyEvent(t.db, ev('tool_error', { ...s, toolUseId: 'b' }));
      applyEvent(t.db, ev('tool_start', { tool: 'Skill', skill: 'zip', toolUseId: 'c' }));
      applyEvent(t.db, ev('tool_start', { ...s, toolUseId: 'd' }));
      applyEvent(t.db, ev('tool_error', { ...s, toolUseId: 'd', interrupted: true }));
      const v = skillViews(t.db);
      expect(v[0]).toMatchObject({ name: 'pdf', uses: 3, errors: 1, running: 0 });
      expect(v[1]).toMatchObject({ name: 'zip', slot: 1, uses: 1, running: 1 });
      expect(rows<{ skill: string }>(t.db, `SELECT skill FROM events WHERE tool = 'Skill' AND kind = 'tool_start'`).every((r) => r.skill !== null)).toBe(true);
      expect(row<{ n: number }>(t.db, `SELECT COUNT(*) AS n FROM events WHERE tool <> 'Skill' AND skill IS NOT NULL`).n).toBe(0);
    } finally {
      t.cleanup();
    }
  });

  it('Skill sem nome grava o evento mas não cria linha', () => {
    const t = tempDb();
    try {
      applyEvent(t.db, ev('tool_start', { tool: 'Skill' }));
      expect(skillViews(t.db)).toEqual([]);
      expect(row<{ n: number }>(t.db, `SELECT COUNT(*) AS n FROM events WHERE tool = 'Skill'`).n).toBe(1);
    } finally {
      t.cleanup();
    }
  });

  it('migração v2 -> v3 preserva dados e cria skill/skills', () => {
    const file = join(tempDir(), 'v2.db');
    const raw = new DatabaseSync(file);
    raw.exec(MIGRATIONS[0] as string);
    raw.exec(MIGRATIONS[1] as string);
    raw.exec('PRAGMA user_version = 2');
    raw.exec(`INSERT INTO events (event_uid, ts, received_at, session_id, kind, tool) VALUES ('x', 1, 1, 's', 'tool_start', 'Skill')`);
    raw.exec(`INSERT INTO catalog (name, belt_slot, first_seen) VALUES ('a', 0, 1)`);
    raw.close();
    const db = openDb(file);
    try {
      expect(schemaVersion(db)).toBe(MIGRATIONS.length);
      expect(MIGRATIONS.length).toBeGreaterThanOrEqual(3);
      expect(row<{ n: number; s: string | null }>(db, 'SELECT COUNT(*) AS n, MAX(skill) AS s FROM events')).toEqual({ n: 1, s: null });
      expect(row<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM catalog').n).toBe(1);
      applyEvent(db, ev('tool_start', { tool: 'Skill', skill: 'pdf', toolUseId: 'a' }));
      expect(skillViews(db)).toHaveLength(1);
    } finally {
      db.close();
    }
  });
});

describe('catálogo de skills', () => {
  function skillsDir() {
    const claude = tempDir('agentorbit-skills-');
    const dir = join(claude, 'skills');
    mkdirSync(dir, { recursive: true });
    return { claude, dir };
  }
  const put = (dir: string, folder: string, text: string | null) => {
    mkdirSync(join(dir, folder), { recursive: true });
    if (text !== null) writeFileSync(join(dir, folder, 'SKILL.md'), text);
  };

  it('lê o name (ou a pasta) e a descrição; nunca o corpo', () => {
    const { dir } = skillsDir();
    put(dir, 'pasta-a', `---\nname: "nome-a"\ndescription: Faz o A\n---\n${CANARY}`);
    put(dir, 'pasta-b', `---\ndescription: Faz o B\n---\n`);
    put(dir, 'sem-arquivo', null);
    put(dir, 'sem-front', `# ${CANARY}`);
    put(dir, 'invalida', '---\nname: sk-abcdef123456\n---\n');
    writeFileSync(join(dir, 'solto.md'), 'x');
    const found = readSkillsDir(dir)!;
    expect(found.map((d) => d.name).sort()).toEqual(['nome-a', 'pasta-b', 'sem-front']);
    expect(found.find((d) => d.name === 'nome-a')?.description).toBe('Faz o A');
    expect(found.find((d) => d.name === 'pasta-b')?.description).toBe('Faz o B');
    expect(found.find((d) => d.name === 'sem-front')?.description).toBeNull();
    expect(JSON.stringify(found)).not.toContain(CANARY);
    expect(readSkillName(join(dir, 'pasta-a', 'SKILL.md'), 'x')).toBe('nome-a');
    expect(readSkillsDir(join(dir, 'nada'))).toEqual([]);
  });

  it('removida: usada continua (installed=false), nunca usada sai; slot não muda', () => {
    const t = tempDb();
    try {
      expect(syncSkills(t.db, defs('a', 'b', 'c'), 10)).toBe(true);
      expect(syncSkills(t.db, defs('a', 'b', 'c'), 11)).toBe(false);
      applyEvent(t.db, ev('tool_start', { tool: 'Skill', skill: 'b', toolUseId: 'x' }));
      expect(syncSkills(t.db, defs('c'), 12)).toBe(true);
      expect(skillViews(t.db).map((s) => [s.name, s.slot, s.installed])).toEqual([['b', 1, false], ['c', 2, true]]);
      syncSkills(t.db, defs('c', 'a'), 13);
      expect(skillViews(t.db).map((s) => [s.name, s.slot, s.installed])).toEqual([['a', 0, true], ['b', 1, false], ['c', 2, true]]);
      syncSkills(t.db, defs(), 14);
      expect(skillViews(t.db).map((s) => s.name)).toEqual(['b']);
    } finally {
      t.cleanup();
    }
  });

  it('skill usada antes de aparecer na pasta ganha installed ao ser instalada, mantendo o slot', () => {
    const t = tempDb();
    try {
      applyEvent(t.db, ev('tool_start', { tool: 'Skill', skill: 'pdf', toolUseId: 'x' }));
      syncSkills(t.db, defs('pdf', 'novo'), 5);
      expect(skillViews(t.db).map((s) => [s.name, s.slot, s.installed, s.uses])).toEqual([['pdf', 0, true, 1], ['novo', 1, true, 0]]);
    } finally {
      t.cleanup();
    }
  });
});

describe('simulação', () => {
  it('chama a ferramenta Skill com nomes sim-', () => {
    const events: { tool?: string; skill?: string; kind: string }[] = [];
    const sim = createSimulator({ emit: (e) => events.push(e), seed: 3, runId: 't' });
    let now = 1_700_000_000_000;
    for (let i = 0; i < 4000; i++) {
      sim.step(now);
      now += 200;
    }
    const skills = events.filter((e) => e.tool === 'Skill');
    expect(skills.length).toBeGreaterThan(10);
    expect(skills.every((e) => /^sim-/.test(e.skill ?? ''))).toBe(true);
    expect(skills.some((e) => e.kind === 'tool_error')).toBe(true);
  });
});

describe('servidor', () => {
  const servers: AgentOrbitServer[] = [];
  const sockets: WebSocket[] = [];
  afterEach(async () => {
    for (const s of sockets.splice(0)) s.close();
    for (const s of servers.splice(0)) await s.close();
  });

  async function boot(simulate: boolean, claudeHome: string) {
    const home = tempDir('agentorbit-srv-');
    const srv = createServer({
      paths: resolvePaths({ home, simulate }),
      port: 0,
      simulate,
      config: { ...DEFAULT_CONFIG },
      staticDir: join(home, 'sem-dist'),
      claudeHome,
      catalogIntervalMs: 30,
      drainIntervalMs: 3_600_000,
      reapIntervalMs: 3_600_000,
      statsIntervalMs: 3_600_000,
      simulator: (_emit) => ({ start: () => undefined, stop: () => undefined, step: () => 0 }),
    });
    servers.push(srv);
    const { port } = await srv.listen();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/stream`, { headers: { origin: `http://127.0.0.1:${port}` } } as never);
    sockets.push(ws);
    const messages: ServerMessage[] = [];
    ws.onmessage = (m) => messages.push(JSON.parse(String(m.data)) as ServerMessage);
    await new Promise<void>((done, fail) => {
      ws.onopen = () => done();
      ws.onerror = () => fail(new Error('conexão recusada'));
    });
    const waitFor = async <T extends ServerMessage['type']>(type: T): Promise<Extract<ServerMessage, { type: T }>> => {
      const t0 = Date.now();
      for (;;) {
        const found = messages.find((m) => m.type === type);
        if (found) return found as Extract<ServerMessage, { type: T }>;
        if (Date.now() - t0 > 3000) throw new Error(`timeout esperando ${type}`);
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    const post = (body: unknown) =>
      fetch(`http://127.0.0.1:${port}/ingest`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-agentorbit': '1' }, body: JSON.stringify(body) });
    return { srv, messages, waitFor, post };
  }

  it('hello traz skills, pasta nova gera a mensagem skills e o evento traz as linhas mudadas', async () => {
    const claude = tempDir('agentorbit-claude-');
    const dir = join(claude, 'skills');
    mkdirSync(join(dir, 'um'), { recursive: true });
    writeFileSync(join(dir, 'um', 'SKILL.md'), `---\nname: um\ndescription: ${CANARY}\n---\n`);
    const c = await boot(false, claude);
    const hello = await c.waitFor('hello');
    expect(hello.snapshot.skills.map((s) => [s.name, s.slot, s.installed, s.uses])).toEqual([['um', 0, true, 0]]);
    mkdirSync(join(dir, 'dois'));
    writeFileSync(join(dir, 'dois', 'SKILL.md'), '---\nname: dois\n---\n');
    expect((await c.waitFor('skills')).skills.map((s) => s.name)).toEqual(['um', 'dois']);

    const wire = { v: 1, uid: 'sk-1', ts: Date.now(), kind: 'tool_start', session: 's1', tool: 'Skill', toolUseId: 't1', skill: 'um' };
    expect((await c.post(wire)).status).toBe(204);
    const msg = await c.waitFor('event');
    expect(msg.event.skill).toBe('um');
    expect(msg.skills.map((s) => [s.name, s.uses, s.running])).toEqual([['um', 1, 1]]);
    await c.post({ ...wire, uid: 'sk-2', kind: 'tool_end' });
    await new Promise((r) => setTimeout(r, 80));
    const ev2 = c.messages.filter((m): m is Extract<ServerMessage, { type: 'event' }> => m.type === 'event')[1];
    expect(ev2?.skills[0]?.running).toBe(0);
    // evento sem relação com skills: lista vazia
    await c.post({ v: 1, uid: 'sk-3', ts: Date.now(), kind: 'prompt', session: 's1' });
    await new Promise((r) => setTimeout(r, 80));
    const ev3 = c.messages.filter((m): m is Extract<ServerMessage, { type: 'event' }> => m.type === 'event')[2];
    expect(ev3?.skills).toEqual([]);
    rmSync(join(dir, 'dois'), { recursive: true });
  });

  it('simulação: a pasta de skills nunca é lida', async () => {
    const claude = tempDir('agentorbit-claude-');
    mkdirSync(join(claude, 'skills', 'real'), { recursive: true });
    writeFileSync(join(claude, 'skills', 'real', 'SKILL.md'), '---\nname: real\n---\n');
    const c = await boot(true, claude);
    expect((await c.waitFor('hello')).snapshot.skills).toEqual([]);
    await new Promise((r) => setTimeout(r, 120));
    expect(c.messages.some((m) => m.type === 'skills')).toBe(false);
    expect(row<{ n: number }>(c.srv.db, 'SELECT COUNT(*) AS n FROM skills').n).toBe(0);
  });
});

describe('pareamento com chamada Agent que falhou antes (caso real) e reparo v4', () => {
  const spawnFail = (id: string, ts: number) => ev('tool_start', { tool: 'Agent', toolUseId: id, subagentType: 'buscador', ts });

  it('chamada que falhou antes da tarefa começar não gera a tarefa nova', () => {
    const t = tempDb();
    try {
      applyEvent(t.db, spawnFail('U1', 1000));
      applyEvent(t.db, ev('tool_error', { tool: 'Agent', toolUseId: 'U1', subagentType: 'buscador', ts: 1010 }));
      applyEvent(t.db, ev('tool_start', { tool: 'Agent', toolUseId: 'U2', subagentType: 'buscador', description: 'certa', ts: 100_000 }));
      applyEvent(t.db, ev('subagent_start', { agentId: 'A1', agentType: 'buscador', ts: 100_500 }));
      applyEvent(t.db, ev('tool_end', { tool: 'Read', agentId: 'A1', agentType: 'buscador', ts: 100_600 }));
      applyEvent(t.db, ev('subagent_stop', { agentId: 'A1', agentType: 'buscador', ts: 101_000 }));
      expect(row(t.db, 'SELECT status, ended_at, duration_ms, tool_use_id FROM tasks WHERE id = ?', 'A1')).toMatchObject({ status: 'completed', ended_at: 101_000, duration_ms: 500, tool_use_id: 'U2' });
      expect(row(t.db, 'SELECT total_errors, last_error_at FROM agents WHERE name = ?', 'buscador')).toMatchObject({ total_errors: 0, last_error_at: null });
    } finally {
      t.cleanup();
    }
  });

  it('erro da chamada Agent DEPOIS de o subagente começar continua marcando erro', () => {
    const t = tempDb();
    try {
      applyEvent(t.db, spawnFail('U1', 1000));
      applyEvent(t.db, ev('subagent_start', { agentId: 'A1', agentType: 'buscador', ts: 1100 }));
      applyEvent(t.db, ev('tool_error', { tool: 'Agent', toolUseId: 'U1', subagentType: 'buscador', ts: 1500 }));
      expect(row(t.db, 'SELECT status FROM tasks WHERE id = ?', 'A1')).toMatchObject({ status: 'error' });
      expect(row(t.db, 'SELECT total_errors, last_error_at FROM agents WHERE name = ?', 'buscador')).toMatchObject({ total_errors: 1, last_error_at: 1500 });
    } finally {
      t.cleanup();
    }
  });

  it('migração v4 repara o banco v2 com o caso real e faz backup antes de migrar', () => {
    const dir = tempDir();
    const file = join(dir, 'agentorbit.db');
    const raw = new DatabaseSync(file);
    raw.exec(MIGRATIONS[0] as string);
    raw.exec(MIGRATIONS[1] as string);
    raw.exec('PRAGMA user_version = 2');
    raw.exec(`INSERT INTO sessions (id, started_at, last_event_at) VALUES ('s', 1000, 101000)`);
    raw.exec(`INSERT INTO agents (name, seed, orbit_slot, first_seen, last_seen, last_error_at, total_tasks, total_errors) VALUES ('buscador', 1, 0, 1000, 101000, 1010, 1, 1)`);
    raw.exec(`INSERT INTO spawns (tool_use_id, session_id, subagent_type, ts, task_id, status, ended_at) VALUES ('U1', 's', 'buscador', 1000, 'A1', 'error', 1010)`);
    raw.exec(`INSERT INTO spawns (tool_use_id, session_id, subagent_type, description, ts, status) VALUES ('U2', 's', 'buscador', 'certa', 100000, 'async_launched')`);
    raw.exec(`INSERT INTO tasks (id, session_id, agent, started_at, ended_at, status, duration_ms, tool_use_id, last_event_at) VALUES ('A1', 's', 'buscador', 100500, 1010, 'error', 0, 'U1', 101000)`);
    raw.exec(`INSERT INTO events (event_uid, ts, received_at, session_id, task_id, kind) VALUES ('e1', 101000, 1, 's', 'A1', 'subagent_stop')`);
    raw.close();

    const db = openDb(file);
    try {
      expect(schemaVersion(db)).toBe(MIGRATIONS.length);
      expect(row(db, 'SELECT status, ended_at, duration_ms, tool_use_id, description FROM tasks WHERE id = ?', 'A1')).toMatchObject({ status: 'completed', ended_at: 101_000, duration_ms: 500, tool_use_id: 'U2', description: 'certa' });
      expect(row(db, `SELECT task_id FROM spawns WHERE tool_use_id = 'U1'`)).toMatchObject({ task_id: null });
      expect(row(db, `SELECT task_id FROM spawns WHERE tool_use_id = 'U2'`)).toMatchObject({ task_id: 'A1' });
      expect(row(db, 'SELECT total_errors, last_error_at FROM agents WHERE name = ?', 'buscador')).toMatchObject({ total_errors: 0, last_error_at: null });
    } finally {
      db.close();
    }
    // backup consistente da versão antiga, e sem backup para banco novo
    const bk = new DatabaseSync(join(dir, 'backups', `agentorbit-v2-antes-v${MIGRATIONS.length}.db`));
    try {
      expect(row<{ user_version: number }>(bk as never, 'PRAGMA user_version').user_version).toBe(2);
      expect(row<{ s: string }>(bk as never, `SELECT status AS s FROM tasks WHERE id = 'A1'`).s).toBe('error');
    } finally {
      bk.close();
    }
    const fresh = openDb(join(tempDir(), 'novo.db'));
    fresh.close();
  });

  it('migração v5 repara o erro herdado de chamada já desligada (caso real do banco v4)', () => {
    const dir = tempDir();
    const file = join(dir, 'agentorbit.db');
    const raw = new DatabaseSync(file);
    for (const m of MIGRATIONS.slice(0, 4)) raw.exec(m);
    raw.exec('PRAGMA user_version = 4');
    raw.exec(`INSERT INTO sessions (id, started_at, last_event_at) VALUES ('s', 1000, 112000)`);
    raw.exec(`INSERT INTO agents (name, seed, orbit_slot, first_seen, last_seen, last_error_at, total_tasks, total_errors) VALUES ('buscador', 1, 0, 1000, 112000, 1140, 1, 1)`);
    raw.exec(`INSERT INTO agents (name, seed, orbit_slot, first_seen, last_seen, last_error_at, total_tasks, total_errors) VALUES ('hud', 2, 1, 1000, 5000, 4000, 1, 1)`);
    // U1 falhou antes de a tarefa começar; a tarefa já está ligada a U2, mas guardou o erro e o fim de U1
    raw.exec(`INSERT INTO spawns (tool_use_id, session_id, subagent_type, ts, status, ended_at) VALUES ('U1', 's', 'buscador', 1000, 'error', 1140)`);
    raw.exec(`INSERT INTO spawns (tool_use_id, session_id, subagent_type, description, ts, task_id, agent_ref, status) VALUES ('U2', 's', 'buscador', 'certa', 101000, 'A1', 'A1', 'async_launched')`);
    raw.exec(`INSERT INTO tasks (id, session_id, agent, started_at, ended_at, status, duration_ms, tool_use_id, last_event_at) VALUES ('A1', 's', 'buscador', 101200, 1140, 'error', 0, 'U2', 112000)`);
    raw.exec(`INSERT INTO events (event_uid, ts, received_at, session_id, task_id, kind) VALUES ('e1', 111600, 1, 's', 'A1', 'subagent_stop')`);
    // erro legítimo (chamada ligada com erro) fica como está
    raw.exec(`INSERT INTO spawns (tool_use_id, session_id, subagent_type, ts, task_id, agent_ref, status, ended_at) VALUES ('U3', 's', 'hud', 1000, 'H1', 'H1', 'error', 4000)`);
    raw.exec(`INSERT INTO tasks (id, session_id, agent, started_at, ended_at, status, duration_ms, tool_use_id, last_event_at) VALUES ('H1', 's', 'hud', 1100, 4000, 'error', 2900, 'U3', 4000)`);
    raw.close();

    const db = openDb(file);
    try {
      expect(row(db, 'SELECT status, ended_at, duration_ms FROM tasks WHERE id = ?', 'A1')).toMatchObject({ status: 'completed', ended_at: 111_600, duration_ms: 10_400 });
      expect(row(db, 'SELECT total_errors, last_error_at FROM agents WHERE name = ?', 'buscador')).toMatchObject({ total_errors: 0, last_error_at: null });
      expect(row(db, 'SELECT status, ended_at FROM tasks WHERE id = ?', 'H1')).toMatchObject({ status: 'error', ended_at: 4000 });
      expect(row(db, 'SELECT total_errors, last_error_at FROM agents WHERE name = ?', 'hud')).toMatchObject({ total_errors: 1, last_error_at: 4000 });
    } finally {
      db.close();
    }
  });

  it('backup não sobrescreve o existente e mesmo assim copia (sufixo de data)', () => {
    const dir = tempDir();
    const file = join(dir, 'a.db');
    const raw = new DatabaseSync(file);
    raw.exec(MIGRATIONS[0] as string);
    raw.exec('PRAGMA user_version = 1');
    raw.close();
    const base = `a-v1-antes-v${MIGRATIONS.length}`;
    mkdirSync(join(dir, 'backups'));
    writeFileSync(join(dir, 'backups', `${base}.db`), 'marcador');
    openDb(file).close();
    expect(readFileSync(join(dir, 'backups', `${base}.db`), 'utf8')).toBe('marcador');
    const extra = readdirSync(join(dir, 'backups')).filter((f) => f !== `${base}.db`);
    expect(extra).toHaveLength(1);
    expect(extra[0]).toMatch(new RegExp(`^${base}-\\d{8}-\\d{6}\\.db$`));
    const bk = new DatabaseSync(join(dir, 'backups', extra[0] as string));
    try {
      expect(row<{ user_version: number }>(bk as never, 'PRAGMA user_version').user_version).toBe(1);
    } finally {
      bk.close();
    }
  });
});
