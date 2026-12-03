import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/core/db.ts';
import { openDb } from '../src/core/db.ts';
import { applyEvent, reapStaleTasks } from '../src/core/ingest.ts';
import { ev, row, rows, tempDb } from './helpers.ts';

type Task = { id: string; agent: string; status: string; description: string | null; model: string | null; model_source: string | null; tool_use_id: string | null; tool_calls: number; started_at: number; ended_at: number | null; duration_ms: number | null };
type Agent = { name: string; model: string | null; orbit_slot: number; total_tasks: number; total_errors: number; last_error_at: number | null; seed: number };

let t: ReturnType<typeof tempDb>;
let db: Db;
beforeEach(() => {
  t = tempDb();
  db = t.db;
});
afterEach(() => t.cleanup());

const task = (id: string) => row<Task>(db, 'SELECT * FROM tasks WHERE id = ?', id);
const agent = (name: string) => row<Agent>(db, 'SELECT * FROM agents WHERE name = ?', name);
const count = (table: string) => row<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`).n;

/** Atalhos com os campos que o hook realmente envia. */
const spawnStart = (toolUseId: string, type: string, ts: number, extra = {}) =>
  ev('tool_start', { tool: 'Agent', toolUseId, subagentType: type, description: `tarefa ${toolUseId}`, ts, ...extra });
const spawnEnd = (toolUseId: string, type: string, ts: number, extra = {}) =>
  ev('tool_end', { tool: 'Agent', toolUseId, subagentType: type, ts, ...extra });
const subStart = (agentId: string, type: string, ts: number, extra = {}) => ev('subagent_start', { agentId, agentType: type, ts, ...extra });
const subStop = (agentId: string, type: string, ts: number) => ev('subagent_stop', { agentId, agentType: type, ts });

describe('subagente retomado (mesmo agent_id)', () => {
  it('start depois do stop reabre a lua sem contar outra tarefa', () => {
    applyEvent(db, subStart('A1', 'Explore', 1000));
    applyEvent(db, subStop('A1', 'Explore', 2000));
    expect(task('A1')).toMatchObject({ status: 'completed', ended_at: 2000, duration_ms: 1000 });
    applyEvent(db, subStart('A1', 'Explore', 3000));
    expect(task('A1')).toMatchObject({ status: 'running', ended_at: null, duration_ms: null, started_at: 1000 });
    expect(agent('Explore')).toMatchObject({ total_tasks: 1, total_errors: 0 });
    applyEvent(db, subStop('A1', 'Explore', 4000));
    expect(task('A1')).toMatchObject({ status: 'completed', ended_at: 4000, duration_ms: 3000 });
    expect(count('tasks')).toBe(1);
    expect(agent('Explore').total_tasks).toBe(1);
  });

  it('start atrasado (ts anterior ao fim) não reabre', () => {
    applyEvent(db, subStop('A1', 'Explore', 2000));
    applyEvent(db, subStart('A1', 'Explore', 1500));
    expect(task('A1')).toMatchObject({ status: 'completed', ended_at: 2000 });
  });

  it('reabrir tarefa com erro tira o erro do total; novo erro volta a contar', () => {
    applyEvent(db, spawnStart('U1', 'Explore', 1000));
    applyEvent(db, subStart('A1', 'Explore', 1010));
    applyEvent(db, ev('tool_error', { tool: 'Agent', toolUseId: 'U1', subagentType: 'Explore', ts: 2000 }));
    expect(task('A1').status).toBe('error');
    expect(agent('Explore').total_errors).toBe(1);
    applyEvent(db, subStart('A1', 'Explore', 3000));
    expect(task('A1').status).toBe('running');
    expect(agent('Explore')).toMatchObject({ total_errors: 0, total_tasks: 1 });
    expect(agent('Explore').last_error_at).toBe(2000); // histórico do erro permanece
    applyEvent(db, ev('session_end', { ts: 4000 }));
    expect(task('A1').status).toBe('interrupted');
    expect(agent('Explore').total_errors).toBe(1);
  });

  it('reenvio do mesmo start (duplicata) não reabre de novo', () => {
    applyEvent(db, subStart('A1', 'Explore', 1000));
    applyEvent(db, subStop('A1', 'Explore', 2000));
    const again = subStart('A1', 'Explore', 3000);
    applyEvent(db, again);
    applyEvent(db, subStop('A1', 'Explore', 3500));
    expect(applyEvent(db, again)?.duplicate).toBe(true);
    expect(task('A1').status).toBe('completed');
  });
});

describe('ciclo de uma tarefa', () => {
  it('chamada Agent → subagente trabalha → termina', () => {
    applyEvent(db, ev('session_start', { ts: 900, source: 'startup' }));
    applyEvent(db, spawnStart('U1', 'Explore', 1000));
    applyEvent(db, subStart('A1', 'Explore', 1010));
    applyEvent(db, ev('tool_start', { tool: 'Read', target: 'src/a.ts', agentId: 'A1', agentType: 'Explore', ts: 1020 }));
    applyEvent(db, ev('tool_end', { tool: 'Read', agentId: 'A1', agentType: 'Explore', ts: 1030, durationMs: 10 }));
    applyEvent(db, subStop('A1', 'Explore', 1500));
    applyEvent(db, spawnEnd('U1', 'Explore', 1510, { spawnedAgentId: 'A1', spawnStatus: 'completed', model: 'claude-haiku-5-5', modelSource: 'resolved' }));

    const a1 = task('A1');
    expect(a1).toMatchObject({ status: 'completed', description: 'tarefa U1', tool_use_id: 'U1', tool_calls: 1, model: 'claude-haiku-5-5', started_at: 1010, ended_at: 1500, duration_ms: 490 });
    expect(agent('Explore')).toMatchObject({ model: 'haiku', orbit_slot: 0, total_tasks: 1, total_errors: 0 });
    expect(count('events')).toBe(7);
    expect(row<{ ended_at: number | null }>(db, 'SELECT ended_at FROM sessions WHERE id = ?', 'S1').ended_at).toBeNull();
  });

  it('ferramentas do agente principal não criam tarefa nem planeta', () => {
    applyEvent(db, ev('tool_start', { tool: 'Bash', description: 'Rodar testes' }));
    applyEvent(db, ev('tool_end', { tool: 'Bash', durationMs: 50 }));
    expect(count('tasks')).toBe(0);
    expect(count('agents')).toBe(0);
    const e = rows<{ agent: string | null; detail: string | null; status: string | null }>(db, 'SELECT agent, detail, status FROM events ORDER BY id');
    expect(e).toEqual([
      { agent: null, detail: 'Rodar testes', status: null },
      { agent: null, detail: null, status: 'ok' },
    ]);
  });

  it('evento duplicado (reenvio do spool) é ignorado', () => {
    const e = subStart('A1', 'Explore', 1000);
    expect(applyEvent(db, e)?.duplicate).toBe(false);
    expect(applyEvent(db, e)?.duplicate).toBe(true);
    expect(count('events')).toBe(1);
    expect(agent('Explore').total_tasks).toBe(1);
  });

  it('evento inválido não grava nada', () => {
    expect(applyEvent(db, { v: 1, kind: 'tool_start' })).toBeNull();
    expect(applyEvent(db, 'lixo')).toBeNull();
    expect(count('events')).toBe(0);
  });

  it('subagente concluído de forma síncrona fecha a tarefa mesmo sem SubagentStop', () => {
    applyEvent(db, spawnStart('U1', 'Plan', 1000));
    applyEvent(db, subStart('A1', 'Plan', 1005));
    applyEvent(db, spawnEnd('U1', 'Plan', 2000, { spawnedAgentId: 'A1', spawnStatus: 'completed' }));
    expect(task('A1')).toMatchObject({ status: 'completed', ended_at: 2000 });
  });

  it('subagente em segundo plano continua rodando após async_launched', () => {
    applyEvent(db, spawnStart('U1', 'Explore', 1000));
    applyEvent(db, subStart('A1', 'Explore', 1005));
    applyEvent(db, spawnEnd('U1', 'Explore', 1100, { spawnedAgentId: 'A1', spawnStatus: 'async_launched' }));
    expect(task('A1').status).toBe('running');
    applyEvent(db, subStop('A1', 'Explore', 5000));
    expect(task('A1')).toMatchObject({ status: 'completed', ended_at: 5000 });
  });
});

describe('correlação tarefa ↔ chamada Agent', () => {
  it('SubagentStart chegando antes do PreToolUse casa quando a chamada chega', () => {
    applyEvent(db, subStart('A1', 'Explore', 1010));
    expect(task('A1').tool_use_id).toBeNull();
    applyEvent(db, spawnStart('U1', 'Explore', 1000));
    expect(task('A1')).toMatchObject({ tool_use_id: 'U1', description: 'tarefa U1' });
  });

  it('dois subagentes do mesmo tipo chegando fora de ordem casam pela ordem de ts', () => {
    applyEvent(db, spawnStart('U1', 'Explore', 1000));
    applyEvent(db, spawnStart('U2', 'Explore', 1100));
    applyEvent(db, subStart('B', 'Explore', 1110)); // chega primeiro
    applyEvent(db, subStart('A', 'Explore', 1010));
    expect(task('A').tool_use_id).toBe('U1');
    expect(task('B').tool_use_id).toBe('U2');
  });

  it('agentId da resposta corrige um par FIFO errado', () => {
    applyEvent(db, spawnStart('U1', 'Explore', 1000));
    applyEvent(db, spawnStart('U2', 'Explore', 1001));
    // ts enganoso: o processo do hook de B começou antes
    applyEvent(db, subStart('B', 'Explore', 1002));
    applyEvent(db, subStart('A', 'Explore', 1003));
    expect(task('B').tool_use_id).toBe('U1'); // provisório e errado
    applyEvent(db, spawnEnd('U1', 'Explore', 2000, { spawnedAgentId: 'A', spawnStatus: 'async_launched' }));
    expect(task('A')).toMatchObject({ tool_use_id: 'U1', description: 'tarefa U1' });
    expect(task('B')).toMatchObject({ tool_use_id: 'U2', description: 'tarefa U2' });
    applyEvent(db, spawnEnd('U2', 'Explore', 2001, { spawnedAgentId: 'B', spawnStatus: 'async_launched' }));
    expect(task('B').tool_use_id).toBe('U2');
  });

  it('religação por agentId desfaz o erro herdado da chamada errada', () => {
    applyEvent(db, spawnStart('U1', 'buscador', 1000));
    applyEvent(db, subStart('B', 'buscador', 1100));
    applyEvent(db, spawnStart('U2', 'buscador', 1050));
    expect(task('B').tool_use_id).toBe('U1'); // provisório e errado
    // U1 falha depois do início de B: o erro cai em B pelo par errado
    applyEvent(db, ev('tool_error', { tool: 'Agent', toolUseId: 'U1', subagentType: 'buscador', ts: 1200 }));
    expect(task('B').status).toBe('error');
    expect(agent('buscador').total_errors).toBe(1);
    // a resposta de U2 diz que B é dela: o erro herdado sai
    applyEvent(db, spawnEnd('U2', 'buscador', 1300, { spawnedAgentId: 'B', spawnStatus: 'async_launched' }));
    expect(task('B')).toMatchObject({ tool_use_id: 'U2', status: 'running', ended_at: null });
    expect(agent('buscador')).toMatchObject({ total_errors: 0, last_error_at: null });
    applyEvent(db, subStop('B', 'buscador', 2000));
    expect(task('B')).toMatchObject({ status: 'completed', ended_at: 2000, duration_ms: 900 });
  });

  it('PostToolUse com agentId antes do SubagentStart liga direto quando a tarefa aparece', () => {
    applyEvent(db, spawnStart('U1', 'Explore', 1000));
    applyEvent(db, spawnStart('U2', 'Explore', 1001));
    applyEvent(db, spawnEnd('U2', 'Explore', 3000, { spawnedAgentId: 'X', spawnStatus: 'completed' }));
    applyEvent(db, subStart('X', 'Explore', 1005));
    expect(task('X')).toMatchObject({ tool_use_id: 'U2', status: 'completed' });
  });

  it('chamada fora da janela de 2 min não casa', () => {
    applyEvent(db, spawnStart('U1', 'Explore', 1000));
    applyEvent(db, subStart('A1', 'Explore', 1000 + 121_000));
    expect(task('A1').tool_use_id).toBeNull();
  });

  it('tipos diferentes e sessões diferentes não se misturam', () => {
    applyEvent(db, spawnStart('U1', 'Explore', 1000));
    applyEvent(db, subStart('A1', 'Plan', 1010));
    applyEvent(db, subStart('A2', 'Explore', 1010, { session: 'S2' }));
    expect(task('A1').tool_use_id).toBeNull();
    expect(task('A2').tool_use_id).toBeNull();
  });

  it('chamada Agent com tipo inválido (subagente nunca roda) não cria planeta', () => {
    applyEvent(db, spawnStart('U1', 'tipo-inexistente', 1000));
    applyEvent(db, ev('tool_error', { tool: 'Agent', toolUseId: 'U1', subagentType: 'tipo-inexistente', ts: 1001 }));
    expect(count('agents')).toBe(0);
    expect(count('tasks')).toBe(0);
  });
});

describe('erros e interrupções', () => {
  it('falha da chamada Agent depois do SubagentStop vira erro', () => {
    applyEvent(db, spawnStart('U1', 'Explore', 1000));
    applyEvent(db, subStart('A1', 'Explore', 1010));
    applyEvent(db, subStop('A1', 'Explore', 1500));
    applyEvent(db, ev('tool_error', { tool: 'Agent', toolUseId: 'U1', subagentType: 'Explore', ts: 1510 }));
    expect(task('A1')).toMatchObject({ status: 'error', ended_at: 1500 });
    expect(agent('Explore')).toMatchObject({ total_errors: 1, last_error_at: 1510 });
  });

  it('chamada Agent interrompida pelo usuário', () => {
    applyEvent(db, spawnStart('U1', 'Explore', 1000));
    applyEvent(db, subStart('A1', 'Explore', 1010));
    applyEvent(db, ev('tool_error', { tool: 'Agent', toolUseId: 'U1', subagentType: 'Explore', interrupted: true, ts: 1200 }));
    expect(task('A1').status).toBe('interrupted');
  });

  it('erro de ferramenta dentro do subagente não pisca o planeta nem encerra a tarefa', () => {
    applyEvent(db, subStart('A1', 'Explore', 1000));
    applyEvent(db, ev('tool_error', { tool: 'Bash', agentId: 'A1', agentType: 'Explore', ts: 1100 }));
    expect(task('A1').status).toBe('running');
    expect(agent('Explore')).toMatchObject({ last_error_at: null, total_errors: 0 });
  });

  it('SessionEnd interrompe tarefas abertas; SubagentStop atrasado corrige', () => {
    applyEvent(db, subStart('A1', 'Explore', 1000));
    applyEvent(db, ev('session_end', { reason: 'prompt_input_exit', ts: 2000 }));
    expect(task('A1').status).toBe('interrupted');
    expect(agent('Explore').total_errors).toBe(1);
    expect(row<{ ended_at: number; end_reason: string }>(db, 'SELECT ended_at, end_reason FROM sessions WHERE id = ?', 'S1')).toEqual({ ended_at: 2000, end_reason: 'prompt_input_exit' });
    applyEvent(db, subStop('A1', 'Explore', 1900));
    expect(task('A1')).toMatchObject({ status: 'completed', ended_at: 1900 });
    expect(agent('Explore').total_errors).toBe(0);
  });

  it('retomar a sessão limpa o encerramento', () => {
    applyEvent(db, ev('session_end', { reason: 'other', ts: 2000 }));
    applyEvent(db, ev('session_start', { source: 'resume', ts: 3000, model: 'claude-opus-5-5', modelSource: 'session' }));
    expect(row<{ ended_at: number | null; model: string }>(db, 'SELECT ended_at, model FROM sessions WHERE id = ?', 'S1')).toEqual({ ended_at: null, model: 'claude-opus-5-5' });
  });

  it('tarefa sem eventos há muito tempo é marcada como interrompida', () => {
    applyEvent(db, subStart('A1', 'Explore', 1000));
    applyEvent(db, subStart('A2', 'Explore', 9000));
    expect(reapStaleTasks(db, 10_000, 5000)).toEqual(['A1']);
    expect(task('A1').status).toBe('interrupted');
    expect(task('A2').status).toBe('running');
  });
});

describe('tarefas e planetas', () => {
  it('ferramenta dentro do subagente sem SubagentStart cria a tarefa', () => {
    applyEvent(db, ev('tool_start', { tool: 'Grep', agentId: 'A9', agentType: 'Explore', ts: 1000 }));
    applyEvent(db, ev('tool_start', { tool: 'Read', agentId: 'A9', agentType: 'Explore', ts: 1100 }));
    expect(task('A9')).toMatchObject({ status: 'running', tool_calls: 2 });
    expect(agent('Explore').total_tasks).toBe(1);
  });

  it('fim chegando antes do início não duplica a tarefa', () => {
    applyEvent(db, subStop('A1', 'Explore', 2000));
    applyEvent(db, subStart('A1', 'Explore', 1000));
    expect(task('A1')).toMatchObject({ status: 'completed', started_at: 1000, ended_at: 2000, duration_ms: 1000 });
    expect(agent('Explore').total_tasks).toBe(1);
  });

  it('modelo: resolvedModel > tool_input.model > frontmatter', () => {
    applyEvent(db, spawnStart('U1', 'revisor', 1000, { model: 'opus', modelSource: 'input' }));
    applyEvent(db, subStart('A1', 'revisor', 1010, { model: 'sonnet', modelSource: 'frontmatter' }));
    expect(task('A1')).toMatchObject({ model: 'opus', model_source: 'input' });
    expect(agent('revisor').model).toBe('opus');
    applyEvent(db, spawnEnd('U1', 'revisor', 2000, { spawnedAgentId: 'A1', model: 'claude-sonnet-5-5', modelSource: 'resolved' }));
    expect(task('A1')).toMatchObject({ model: 'claude-sonnet-5-5', model_source: 'resolved' });
    expect(agent('revisor').model).toBe('sonnet');
  });

  it('modelo desconhecido fica NULL (nunca chuta)', () => {
    applyEvent(db, subStart('A1', 'Explore', 1000));
    expect(agent('Explore').model).toBeNull();
    expect(task('A1').model).toBeNull();
  });

  it('modelo da sessão (chefe) não vira modelo de subagente', () => {
    applyEvent(db, subStart('A1', 'Explore', 1000, { model: 'claude-opus-5-5', modelSource: 'session' }));
    expect(agent('Explore').model).toBeNull();
  });

  it('órbita (slot) segue a ordem de chegada e nunca muda', () => {
    applyEvent(db, subStart('A1', 'Explore', 5000));
    applyEvent(db, subStart('A2', 'Plan', 6000));
    applyEvent(db, subStart('A3', 'revisor', 1000)); // ts mais antigo, chegou por último
    applyEvent(db, subStart('A4', 'Explore', 100));
    expect(rows<{ name: string; orbit_slot: number }>(db, 'SELECT name, orbit_slot FROM agents ORDER BY orbit_slot')).toEqual([
      { name: 'Explore', orbit_slot: 0 },
      { name: 'Plan', orbit_slot: 1 },
      { name: 'revisor', orbit_slot: 2 },
    ]);
  });

  it('mesmo nome = mesmo planeta entre projetos; seed determinística', () => {
    applyEvent(db, subStart('A1', 'Explore', 1000, { project: 'jogo' }));
    applyEvent(db, subStart('A2', 'Explore', 2000, { project: 'site', session: 'S2' }));
    expect(count('agents')).toBe(1);
    expect(agent('Explore').total_tasks).toBe(2);
    expect(rows<{ project: string }>(db, 'SELECT project FROM tasks ORDER BY started_at')).toEqual([{ project: 'jogo' }, { project: 'site' }]);
    const seed = agent('Explore').seed;
    const t2 = tempDb();
    applyEvent(t2.db, subStart('Z', 'Explore', 1));
    expect(row<{ seed: number }>(t2.db, 'SELECT seed FROM agents').seed).toBe(seed);
    t2.cleanup();
  });

  it('persistência: reabrir mantém planetas, contadores e histórico', () => {
    applyEvent(db, spawnStart('U1', 'Explore', 1000));
    applyEvent(db, subStart('A1', 'Explore', 1010));
    applyEvent(db, subStop('A1', 'Explore', 1500));
    applyEvent(db, subStart('A2', 'Plan', 1600));
    db.close();
    const again = openDb(t.file);
    expect(row<{ n: number }>(again, 'SELECT COUNT(*) AS n FROM agents').n).toBe(2);
    expect(row<Task>(again, 'SELECT * FROM tasks WHERE id = ?', 'A1')).toMatchObject({ status: 'completed', description: 'tarefa U1' });
    expect(row<{ n: number }>(again, 'SELECT COUNT(*) AS n FROM events').n).toBe(4);
    // continua aplicando no banco reaberto
    applyEvent(again, subStop('A2', 'Plan', 2000));
    expect(row<Task>(again, 'SELECT * FROM tasks WHERE id = ?', 'A2').status).toBe('completed');
    again.close();
  });
});
