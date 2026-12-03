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
];
