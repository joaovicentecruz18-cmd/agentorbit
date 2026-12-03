// Migrações versionadas por PRAGMA user_version. Índice 0 = versão 1.
// Nunca editar uma migração já publicada: acrescente outra no fim.

export const MIGRATIONS: readonly string[] = [
  // v1 — esquema inicial
  `
  CREATE TABLE agents (
    id            INTEGER PRIMARY KEY,
    name          TEXT NOT NULL UNIQUE,      -- tipo do subagente (planeta)
    model         TEXT,                      -- família: haiku|sonnet|opus|fable; NULL = desconhecido
    model_source  TEXT,                      -- resolved|input|frontmatter
    seed          INTEGER NOT NULL,          -- hash do nome
    orbit_slot    INTEGER NOT NULL UNIQUE,   -- ordem de chegada; nunca muda
    first_seen    INTEGER NOT NULL,
    last_seen     INTEGER NOT NULL,
    last_error_at INTEGER,
    total_tasks   INTEGER NOT NULL DEFAULT 0,
    total_errors  INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE sessions (
    id            TEXT PRIMARY KEY,          -- session_id
    project       TEXT,
    model         TEXT,
    started_at    INTEGER NOT NULL,
    ended_at      INTEGER,
    end_reason    TEXT,
    last_event_at INTEGER NOT NULL
  );

  CREATE TABLE tasks (
    id            TEXT PRIMARY KEY,          -- agent_id do subagente (lua)
    session_id    TEXT NOT NULL,
    agent         TEXT NOT NULL,
    project       TEXT,
    description   TEXT,
    model         TEXT,                      -- id do modelo
    model_source  TEXT,
    tool_use_id   TEXT UNIQUE,               -- chamada Agent que criou a tarefa
    started_at    INTEGER NOT NULL,
    ended_at      INTEGER,
    status        TEXT NOT NULL,             -- running|completed|error|interrupted
    duration_ms   INTEGER,
    tool_calls    INTEGER NOT NULL DEFAULT 0,
    last_event_at INTEGER NOT NULL
  );
  CREATE INDEX tasks_agent ON tasks(agent, started_at);
  CREATE INDEX tasks_status ON tasks(status);
  CREATE INDEX tasks_session ON tasks(session_id, agent, started_at);

  -- Chamadas da ferramenta Agent (para casar com a tarefa).
  CREATE TABLE spawns (
    tool_use_id   TEXT PRIMARY KEY,
    session_id    TEXT NOT NULL,
    subagent_type TEXT NOT NULL,
    description   TEXT,
    model         TEXT,
    model_source  TEXT,
    ts            INTEGER NOT NULL,
    agent_ref     TEXT,                      -- tool_response.agentId
    task_id       TEXT UNIQUE,               -- tarefa casada
    status        TEXT,                      -- completed|async_launched|error
    ended_at      INTEGER
  );
  CREATE INDEX spawns_pending ON spawns(session_id, subagent_type, ts);
  CREATE INDEX spawns_ref ON spawns(agent_ref);

  -- Append-only. event_uid evita duplicata no reenvio do spool.
  CREATE TABLE events (
    id            INTEGER PRIMARY KEY,
    event_uid     TEXT NOT NULL UNIQUE,
    ts            INTEGER NOT NULL,
    received_at   INTEGER NOT NULL,
    session_id    TEXT NOT NULL,
    project       TEXT,
    agent         TEXT,                      -- NULL = agente principal
    task_id       TEXT,
    kind          TEXT NOT NULL,
    tool          TEXT,
    target        TEXT,
    detail        TEXT,                      -- descrição sanitizada (Agent/Bash)
    status        TEXT,
    duration_ms   INTEGER
  );
  CREATE INDEX events_ts ON events(ts);
  CREATE INDEX events_session ON events(session_id, ts);
  CREATE INDEX events_task ON events(task_id, ts);
  `,
  // v2 — catálogo dos agentes instalados (só nome e família do modelo)
  `
  CREATE TABLE catalog (
    name       TEXT PRIMARY KEY,
    model      TEXT,
    belt_slot  INTEGER NOT NULL UNIQUE,
    first_seen INTEGER NOT NULL,
    present    INTEGER NOT NULL DEFAULT 1
  );
  `,
  // v3 — skills: nome da skill nos eventos e tabela de skills (instaladas ou usadas)
  `
  ALTER TABLE events ADD COLUMN skill TEXT;

  CREATE TABLE skills (
    name         TEXT PRIMARY KEY,
    slot         INTEGER NOT NULL UNIQUE,   -- ordem de chegada; nunca muda
    installed    INTEGER NOT NULL DEFAULT 0,
    first_seen   INTEGER NOT NULL,
    last_used_at INTEGER,
    uses         INTEGER NOT NULL DEFAULT 0,
    errors       INTEGER NOT NULL DEFAULT 0,
    running      INTEGER NOT NULL DEFAULT 0
  );
  `,
  // v4 — reparo: tarefa pareada com chamada Agent que falhou ANTES de ela começar (erro falso)
  `
  CREATE TEMP TABLE fix_tasks (id TEXT PRIMARY KEY);
  INSERT INTO fix_tasks
    SELECT t.id FROM tasks t JOIN spawns s ON s.tool_use_id = t.tool_use_id
    WHERE s.agent_ref IS NULL AND s.ended_at IS NOT NULL AND s.ended_at < t.started_at;

  UPDATE spawns SET task_id = NULL WHERE task_id IN (SELECT id FROM fix_tasks);
  UPDATE tasks SET tool_use_id = NULL, description = NULL WHERE id IN (SELECT id FROM fix_tasks);

  -- tenta casar de novo com a chamada certa (mesma sessão e tipo, na janela de 120 s, ainda sem tarefa)
  UPDATE spawns SET task_id = (
    SELECT t.id FROM tasks t JOIN fix_tasks f ON f.id = t.id
    WHERE t.session_id = spawns.session_id AND t.agent = spawns.subagent_type AND t.tool_use_id IS NULL
      AND spawns.ts BETWEEN t.started_at - 120000 AND t.started_at + 120000
      AND (spawns.ended_at IS NULL OR spawns.ended_at >= t.started_at)
    ORDER BY t.started_at LIMIT 1)
  WHERE task_id IS NULL AND (agent_ref IS NULL OR agent_ref IN (SELECT id FROM fix_tasks))
    AND EXISTS (
      SELECT 1 FROM tasks t JOIN fix_tasks f ON f.id = t.id
      WHERE t.session_id = spawns.session_id AND t.agent = spawns.subagent_type AND t.tool_use_id IS NULL
        AND spawns.ts BETWEEN t.started_at - 120000 AND t.started_at + 120000
        AND (spawns.ended_at IS NULL OR spawns.ended_at >= t.started_at));
  UPDATE tasks SET
    tool_use_id = (SELECT s.tool_use_id FROM spawns s WHERE s.task_id = tasks.id),
    description = (SELECT s.description FROM spawns s WHERE s.task_id = tasks.id)
  WHERE id IN (SELECT id FROM fix_tasks) AND EXISTS (SELECT 1 FROM spawns s WHERE s.task_id = tasks.id);

  -- status pelos próprios eventos: subagent_stop = concluída; senão em andamento (o reaper encerra depois)
  UPDATE tasks SET
    ended_at = (SELECT MAX(e.ts) FROM events e WHERE e.task_id = tasks.id AND e.kind = 'subagent_stop'),
    status = CASE
      WHEN EXISTS (SELECT 1 FROM spawns s WHERE s.task_id = tasks.id AND s.status = 'error') THEN 'error'
      WHEN EXISTS (SELECT 1 FROM events e WHERE e.task_id = tasks.id AND e.kind = 'subagent_stop') THEN 'completed'
      ELSE 'running' END
  WHERE id IN (SELECT id FROM fix_tasks);
  UPDATE tasks SET
    ended_at = CASE WHEN status = 'running' THEN NULL ELSE COALESCE(ended_at, (SELECT s.ended_at FROM spawns s WHERE s.task_id = tasks.id), started_at) END
  WHERE id IN (SELECT id FROM fix_tasks);
  UPDATE tasks SET duration_ms = CASE WHEN ended_at IS NULL THEN NULL ELSE MAX(0, ended_at - started_at) END
  WHERE id IN (SELECT id FROM fix_tasks);
  DROP TABLE fix_tasks;

  -- contadores dos planetas: só tarefas com erro (ou interrompidas) contam; o piscar de erro vem delas
  UPDATE agents SET
    total_errors = (SELECT COUNT(*) FROM tasks t WHERE t.agent = agents.name AND t.status IN ('error', 'interrupted')),
    last_error_at = (SELECT MAX(COALESCE(t.ended_at, t.last_event_at)) FROM tasks t WHERE t.agent = agents.name AND t.status IN ('error', 'interrupted'));
  `,
  // v5 — reparo: erro herdado de uma chamada Agent que já foi desligada da tarefa (religação por agentId).
  // Tarefa só entra em erro pela chamada ligada a ela; sem chamada com erro (ou com fim antes do início), refaz pelos eventos.
  `
  CREATE TEMP TABLE fix_tasks5 (id TEXT PRIMARY KEY);
  INSERT INTO fix_tasks5
    SELECT t.id FROM tasks t
    WHERE (t.status = 'error' AND NOT EXISTS (SELECT 1 FROM spawns s WHERE s.task_id = t.id AND s.status = 'error'))
       OR (t.ended_at IS NOT NULL AND t.ended_at < t.started_at);

  UPDATE tasks SET status = CASE
      WHEN EXISTS (SELECT 1 FROM spawns s WHERE s.task_id = tasks.id AND s.status = 'error') THEN 'error'
      WHEN EXISTS (SELECT 1 FROM events e WHERE e.task_id = tasks.id AND e.kind = 'subagent_stop')
        OR EXISTS (SELECT 1 FROM spawns s WHERE s.task_id = tasks.id AND s.status = 'completed') THEN 'completed'
      WHEN EXISTS (SELECT 1 FROM spawns s WHERE s.task_id = tasks.id AND s.status = 'interrupted') THEN 'interrupted'
      ELSE 'running' END
  WHERE id IN (SELECT id FROM fix_tasks5);
  UPDATE tasks SET ended_at = CASE WHEN status = 'running' THEN NULL ELSE MAX(started_at, COALESCE(
      (SELECT MAX(e.ts) FROM events e WHERE e.task_id = tasks.id AND e.kind = 'subagent_stop'),
      (SELECT s.ended_at FROM spawns s WHERE s.task_id = tasks.id),
      last_event_at)) END
  WHERE id IN (SELECT id FROM fix_tasks5);
  UPDATE tasks SET duration_ms = CASE WHEN ended_at IS NULL THEN NULL ELSE ended_at - started_at END
  WHERE id IN (SELECT id FROM fix_tasks5);
  DROP TABLE fix_tasks5;

  UPDATE agents SET
    total_errors = (SELECT COUNT(*) FROM tasks t WHERE t.agent = agents.name AND t.status IN ('error', 'interrupted')),
    last_error_at = (SELECT MAX(COALESCE(t.ended_at, t.last_event_at)) FROM tasks t WHERE t.agent = agents.name AND t.status IN ('error', 'interrupted'));
  `,
];
