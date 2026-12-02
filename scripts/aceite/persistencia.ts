// Critério: reiniciar o servidor mantém planetas, contadores e histórico.
// Ingere eventos pelo hook real, captura /api/snapshot, fecha o servidor, sobe de novo no
// mesmo diretório e compara (ignorando serverTime e eventsPerMin, que dependem do relógio).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { check, cleanup, finish, httpGetJson, runHook, safePort, sleep, startTestServer, tempRoot, writeEvidence, type Check } from './_util.ts';

type Snap = {
  serverTime: number;
  eventsPerMin: number;
  agents: { name: string; model: string | null; totalTasks: number; totalErrors: number; running: number }[];
  tasks: { id: string; status: string; agent: string; durationMs: number | null; project: string | null }[];
  sessions: { id: string; endedAt: number | null }[];
  feed: unknown[];
  projects: string[];
};

function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable((v as Record<string, unknown>)[k])]));
  }
  return v;
}

function withoutClock(s: Snap): unknown {
  const { serverTime: _a, eventsPerMin: _b, ...rest } = s;
  return stable(rest);
}

export async function run(): Promise<number> {
  const checks: Check[] = [];
  const root = tempRoot('persistencia');
  const home = join(root, 'home');
  const claudeHome = join(root, 'claude');
  const projA = join(root, 'proj-persist-a');
  const projB = join(root, 'proj-persist-b');
  for (const d of [projA, projB]) mkdirSync(d, { recursive: true });
  const port = await safePort();
  const linhas: string[] = [];
  let dados: Record<string, unknown> = {};

  try {
    const srv1 = await startTestServer(home, port);
    let n = 0;
    const send = async (cwd: string, session: string, p: Record<string, unknown>): Promise<void> => {
      const r = await runHook(JSON.stringify({ session_id: session, cwd, ...p }), { home, claudeHome });
      if (r.code !== 0) throw new Error('hook saiu com código ≠ 0');
      n++;
      await sleep(5); // ts estritamente crescente entre processos
    };
    const A = 'sess-persist-a';
    const B = 'sess-persist-b';
    // sessão A: Explore A1 (concluído e retomado), general-purpose A2 (erro)
    await send(projA, A, { hook_event_name: 'SessionStart', source: 'startup', model: 'claude-opus-5-5' });
    await send(projA, A, { hook_event_name: 'UserPromptSubmit', prompt: 'não deve ser gravado' });
    await send(projA, A, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_p1', tool_input: { subagent_type: 'Explore', description: 'Mapear o projeto', prompt: 'x' } });
    await send(projA, A, { hook_event_name: 'SubagentStart', agent_id: 'ag-persist-1', agent_type: 'Explore' });
    await send(projA, A, { hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'toolu_p1', tool_input: { subagent_type: 'Explore' }, tool_response: { status: 'async_launched', agentId: 'ag-persist-1', resolvedModel: 'claude-haiku-5-5' }, duration_ms: 20 });
    await send(projA, A, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 'toolu_p2', tool_input: { file_path: join(projA, 'src', 'a.ts') }, agent_id: 'ag-persist-1', agent_type: 'Explore' });
    await send(projA, A, { hook_event_name: 'PostToolUse', tool_name: 'Read', tool_use_id: 'toolu_p2', tool_input: { file_path: join(projA, 'src', 'a.ts') }, duration_ms: 8, agent_id: 'ag-persist-1', agent_type: 'Explore' });
    await send(projA, A, { hook_event_name: 'SubagentStop', agent_id: 'ag-persist-1', agent_type: 'Explore' });
    // retomada com SendMessage: mesmo agent_id volta a rodar
    await send(projA, A, { hook_event_name: 'SubagentStart', agent_id: 'ag-persist-1', agent_type: 'Explore' });
    await send(projA, A, { hook_event_name: 'PreToolUse', tool_name: 'Grep', tool_use_id: 'toolu_p3', tool_input: { pattern: 'x' }, agent_id: 'ag-persist-1', agent_type: 'Explore' });
    await send(projA, A, { hook_event_name: 'SubagentStop', agent_id: 'ag-persist-1', agent_type: 'Explore' });
    await send(projA, A, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_p4', tool_input: { subagent_type: 'general-purpose', description: 'Rodar a verificação', model: 'sonnet' } });
    await send(projA, A, { hook_event_name: 'SubagentStart', agent_id: 'ag-persist-2', agent_type: 'general-purpose' });
    await send(projA, A, { hook_event_name: 'PostToolUseFailure', tool_name: 'Agent', tool_use_id: 'toolu_p4', tool_input: { subagent_type: 'general-purpose' }, error: 'falhou', is_interrupt: false, duration_ms: 500 });
    await send(projA, A, { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'x' });
    await send(projA, A, { hook_event_name: 'Stop' });
    // sessão B: Explore A4 concluído; Plan A3 segue em execução durante o reinício
    await send(projB, B, { hook_event_name: 'SessionStart', source: 'startup' });
    await send(projB, B, { hook_event_name: 'SubagentStart', agent_id: 'ag-persist-4', agent_type: 'Explore' });
    await send(projB, B, { hook_event_name: 'SubagentStop', agent_id: 'ag-persist-4', agent_type: 'Explore' });
    await send(projB, B, { hook_event_name: 'SubagentStart', agent_id: 'ag-persist-3', agent_type: 'Plan' });
    await send(projA, A, { hook_event_name: 'SessionEnd', reason: 'other' });

    const antes = (await httpGetJson(port, '/api/snapshot')) as Snap;
    const eventosAntes = (srv1.server.db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n;
    await srv1.close();
    await sleep(300);

    const srv2 = await startTestServer(home, port);
    const depois = (await httpGetJson(port, '/api/snapshot')) as Snap;
    const eventosDepois = (srv2.server.db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n;
    await srv2.close();
    await sleep(300);

    // segundo reinício
    const srv3 = await startTestServer(home, port);
    const depois2 = (await httpGetJson(port, '/api/snapshot')) as Snap;
    await srv3.close();

    const ag = (s: Snap, name: string) => s.agents.find((a) => a.name === name);
    const esperado = {
      planetas: ['Explore', 'general-purpose', 'Plan'],
      Explore: { totalTasks: 2, totalErrors: 0 },
      'general-purpose': { totalTasks: 1, totalErrors: 1 },
      Plan: { totalTasks: 1, totalErrors: 0, running: 1 },
    };
    const contadoresOk =
      JSON.stringify(antes.agents.map((a) => a.name).sort()) === JSON.stringify([...esperado.planetas].sort()) &&
      ag(antes, 'Explore')?.totalTasks === 2 && ag(antes, 'Explore')?.totalErrors === 0 &&
      ag(antes, 'general-purpose')?.totalTasks === 1 && ag(antes, 'general-purpose')?.totalErrors === 1 &&
      ag(antes, 'Plan')?.totalTasks === 1 && ag(antes, 'Plan')?.running === 1;
    const tarefaRetomada = antes.tasks.filter((t) => t.id === 'ag-persist-1');
    const iguais = JSON.stringify(withoutClock(antes)) === JSON.stringify(withoutClock(depois));
    const iguais2 = JSON.stringify(withoutClock(antes)) === JSON.stringify(withoutClock(depois2));

    check(checks, 'eventos enviados pelo hook real chegaram ao banco', eventosAntes === n, `${eventosAntes} no banco, ${n} enviados`);
    check(checks, 'contadores esperados antes do reinício (planetas, totalTasks, totalErrors, tarefa em execução)', contadoresOk, JSON.stringify(antes.agents.map((a) => ({ n: a.name, t: a.totalTasks, e: a.totalErrors, r: a.running }))));
    check(checks, 'subagente retomado (mesmo agent_id) é 1 tarefa só e terminou como concluído', tarefaRetomada.length === 1 && tarefaRetomada[0]?.status === 'completed', JSON.stringify(tarefaRetomada.map((t) => t.status)));
    check(checks, 'snapshot depois do 1º reinício é idêntico (sem serverTime/eventsPerMin)', iguais);
    check(checks, 'snapshot depois do 2º reinício é idêntico', iguais2);
    check(checks, 'nenhum evento criado ou perdido no reinício', eventosAntes === eventosDepois, `${eventosAntes} → ${eventosDepois}`);
    check(checks, 'histórico de tarefas e sessões preservados', antes.tasks.length === 4 && depois.tasks.length === 4 && antes.sessions.length === 2 && depois.sessions.length === 2, `${depois.tasks.length} tarefas, ${depois.sessions.length} sessões`);

    linhas.push(`${n} eventos pelo hook real; ${antes.agents.length} planetas, ${antes.tasks.length} tarefas, ${antes.sessions.length} sessões; 2 reinícios idênticos`);
    dados = { eventosEnviados: n, eventosNoBanco: { antes: eventosAntes, depois: eventosDepois }, esperado, snapshotAntes: antes, snapshotDepoisDoReinício1: depois, snapshotDepoisDoReinício2: depois2 };
  } finally {
    cleanup(root);
  }

  const ok = checks.every((c) => c.ok);
  const ev = writeEvidence({ name: 'persistencia', critério: 'Reiniciar mantém planetas, contadores e histórico', ok, checks, dados });
  return finish(ev, linhas);
}

if (import.meta.main) process.exit(await run());
