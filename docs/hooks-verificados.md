# Hooks verificados

Fonte única: referência oficial de hooks do Claude Code, <https://code.claude.com/docs/en/hooks>, lida por completo em 02/12/2026.
Os links abaixo apontam para as âncoras dessa página. O que não estava escrito na documentação está em **A validar com payload real**.

## Configuração (`~/.claude/settings.json`)

| Fato | Fonte |
|---|---|
| Estrutura: `hooks` → nome do evento → lista de grupos `{ matcher?, hooks: [handlers] }` | [#hook-events](https://code.claude.com/docs/en/hooks#hook-events) |
| Hooks em `~/.claude/settings.json` valem para "All your projects" e também rodam dentro de subagentes | [#hook-events](https://code.claude.com/docs/en/hooks#hook-events) |
| Edições no arquivo são "normally picked up automatically by the file watcher" | [#hook-events](https://code.claude.com/docs/en/hooks#hook-events) |
| Em sessão interativa, hooks só rodam depois de aceitar o diálogo de confiança da pasta | [#hook-events](https://code.claude.com/docs/en/hooks#hook-events) |
| Campos do hook `command`: `command`, `args` (forma exec, "no shell involved"), `async`, `asyncRewake`, `shell` (`bash`/`powershell`, ignorado com `args`), `timeout`, `statusMessage`, `onFailure`, `if` | [#command-hook-fields](https://code.claude.com/docs/en/hooks#command-hook-fields) |
| No Windows, a forma exec exige que `command` seja um executável real (`.exe`); `.cmd`/`.bat` precisam da forma shell | [#command-hook-fields](https://code.claude.com/docs/en/hooks#command-hook-fields) |
| Shell padrão: Git Bash no Windows; PowerShell se o Git Bash não estiver instalado | [#failed-hooks-on-windows-without-git-bash](https://code.claude.com/docs/en/hooks#failed-hooks-on-windows-without-git-bash) |
| Timeout padrão de `command`/`http`: 600 s; `UserPromptSubmit`: 30 s; `SessionEnd`: orçamento de 1,5 s (até 60 s) | [#timeouts](https://code.claude.com/docs/en/hooks#timeouts) |
| Matcher: `"*"`, `""` ou ausente casa tudo; em evento sem suporte a matcher ele é ignorado em silêncio | [#matcher-patterns](https://code.claude.com/docs/en/hooks#matcher-patterns) |
| Hooks do mesmo evento rodam em paralelo | [#command-hook-fields](https://code.claude.com/docs/en/hooks#command-hook-fields) |

## `async` (segundo plano)

| Fato | Fonte |
|---|---|
| "only available on type: "command" hooks" | [#run-hooks-in-the-background](https://code.claude.com/docs/en/hooks#run-hooks-in-the-background) |
| O Claude Code inicia o processo e "immediately continues without waiting for it to finish"; recebe o mesmo JSON via stdin | idem |
| Timeout NÃO é aplicado a hooks async (exceto `asyncRewake`) → o script precisa se limitar sozinho | idem |
| `additionalContext`/`systemMessage` de um JSON no stdout são entregues ao Claude no turno seguinte → **o hook não pode imprimir nada** | idem |
| Cada execução cria um processo separado; sem garantia de ordem documentada | idem |
| Com `-p`, hooks async ainda rodando são cancelados no encerramento | idem |

## Hook HTTP (`type: "http"`)

| Fato | Fonte |
|---|---|
| Faz POST do JSON completo do evento para `url` | [#http-hook-fields](https://code.claude.com/docs/en/hooks#http-hook-fields) |
| Falha de conexão / não-2xx = "non-blocking error"; timeout = cancelado | idem |
| `async` não existe para HTTP (só para `command`) | [#run-hooks-in-the-background](https://code.claude.com/docs/en/hooks#run-hooks-in-the-background) |

**Decisão:** hook `command` com `async: true`, não HTTP. O HTTP seria síncrono (adiciona latência), mostraria erro quando o servidor estiver desligado, não teria spool e enviaria o payload inteiro (prompt, código, saídas) ao servidor, contra a regra de allowlist na origem.

## Códigos de saída e stdout

| Fato | Fonte |
|---|---|
| Exit 0 = sucesso; stdout em texto vira contexto do Claude em `UserPromptSubmit`, `SessionStart` (e outros); "Claude never sees stderr from a hook that exits 0" | [#exit-code-output](https://code.claude.com/docs/en/hooks#exit-code-output) |
| Exit 2 = erro bloqueante (bloqueia ferramenta em `PreToolUse`, prompt em `UserPromptSubmit`, impede parar em `Stop`/`SubagentStop`) | [#exit-code-2-behavior-per-event](https://code.claude.com/docs/en/hooks#exit-code-2-behavior-per-event) |
| Outros códigos = erro não bloqueante (aparece como falha de hook) | [#exit-code-output](https://code.claude.com/docs/en/hooks#exit-code-output) |

**Regra do AgentOrbit:** sair sempre com 0, sem stdout e sem stderr.

## Campos de entrada

### Comuns a todos os eventos — [#common-input-fields](https://code.claude.com/docs/en/hooks#common-input-fields)

| Campo | Uso no AgentOrbit |
|---|---|
| `session_id` | chave da sessão |
| `hook_event_name` | tipo do evento |
| `cwd` | projeto (nome da pasta) e base do caminho relativo |
| `agent_id`, `agent_type` | identificam o subagente quando o hook dispara dentro dele |
| `permission_mode`, `effort`, `prompt_id`, `transcript_path`, `scratchpad_dir` | **não usados** |

### Por evento

| Evento | Campos usados | Campos ignorados de propósito | Fonte |
|---|---|---|---|
| `SessionStart` | `source`, `model` (opcional, "doesn't always include it") | `session_title` | [#sessionstart](https://code.claude.com/docs/en/hooks#sessionstart) |
| `SessionEnd` | `reason` | — | [#sessionend](https://code.claude.com/docs/en/hooks#sessionend) |
| `UserPromptSubmit` | só o fato de ter ocorrido | `prompt`, `session_title` | [#userpromptsubmit](https://code.claude.com/docs/en/hooks#userpromptsubmit) |
| `PreToolUse` | `tool_name`, `tool_use_id`; de `tool_input`: só `file_path`/`notebook_path` (vira relativo), `description`, `subagent_type`, `model` | resto de `tool_input` (comandos, conteúdo, padrões) | [#pretooluse-input](https://code.claude.com/docs/en/hooks#pretooluse-input) |
| `PostToolUse` | `tool_name`, `tool_use_id`, `duration_ms`; da ferramenta `Agent`: `tool_response.agentId`, `resolvedModel`, `status`, `totalDurationMs`, `totalToolUseCount` | `tool_response` das demais ferramentas | [#posttooluse](https://code.claude.com/docs/en/hooks#posttooluse) |
| `PostToolUseFailure` | `tool_name`, `tool_use_id`, `is_interrupt`, `duration_ms` | `error` (texto livre) | [#posttoolusefailure](https://code.claude.com/docs/en/hooks#posttoolusefailure) |
| `SubagentStart` | `agent_id`, `agent_type` | — | [#subagentstart](https://code.claude.com/docs/en/hooks#subagentstart) |
| `SubagentStop` | `agent_id`, `agent_type` | `last_assistant_message`, `agent_transcript_path`, `background_tasks`, `session_crons` | [#subagentstop](https://code.claude.com/docs/en/hooks#subagentstop) |
| `Stop` | só o fato | `last_assistant_message`, `background_tasks`, `session_crons` | [#stop](https://code.claude.com/docs/en/hooks#stop) |
| `Notification` | `notification_type` | `message`, `title` | [#notification](https://code.claude.com/docs/en/hooks#notification) |

Todos os 10 eventos pedidos existem. Outros relevantes, que ficam para depois: `StopFailure` (erro de API, `error` com enum), `PostModelSwitch` (`from_model`, `to_model`).

### Subagentes

- Ferramenta que cria subagente: `tool_name` = `"Agent"`; `tool_input`: `prompt`, `description`, `subagent_type`, `model` (opcional). [#pretooluse-input](https://code.claude.com/docs/en/hooks#pretooluse-input)
- "When a subagent calls a tool, tool events such as PreToolUse and PostToolUse fire the same configured hooks as in the main conversation, and the input carries the agent_id and agent_type common input fields that identify the subagent." [#common-input-fields](https://code.claude.com/docs/en/hooks#common-input-fields)
- `tool_response` da ferramenta `Agent` (PostToolUse): `status` (`completed` ou `async_launched`), `agentId`, `content`, `resolvedModel`, `modelsUsed`, `totalTokens`, `totalDurationMs`, `totalToolUseCount`, `usage`. [#posttooluse](https://code.claude.com/docs/en/hooks#posttooluse)

### Modelo

- "Only SessionStart hooks can receive a model field, and Claude Code doesn't always include it." Não existe `$CLAUDE_MODEL`.
- Modelo do subagente: `tool_input.model` (se pedido) e, no fim, `tool_response.resolvedModel` → fonte confiável. Sem ele: frontmatter `model` do `.claude/agents/<tipo>.md`; senão `desconhecido`.

## A validar com payload real

1. **Correlação lua ↔ tarefa:** a doc não diz se `SubagentStart.agent_id` é o mesmo valor de `tool_response.agentId` do `Agent`, nem como ligar ao `tool_use_id` do `PreToolUse(Agent)`. Plano: casar por `session_id` + `agent_type == subagent_type` + ordem (fila FIFO de chamadas `Agent` pendentes), e confirmar com `agentId` no `PostToolUse`.
2. **Ordem dos eventos:** `PreToolUse(Agent)` chega antes de `SubagentStart`? Hooks async não têm ordem garantida → ordenar pelo `ts` gravado pelo próprio hook.
3. **Grafia de `agent_type`:** igual a `subagent_type` (ex.: `Explore`, `general-purpose`, nomes customizados)?
4. **Subagentes em segundo plano** (`status: "async_launched"`): `SubagentStop` chega depois do `PostToolUse(Agent)`.
5. **`SessionEnd` + async:** o orçamento de 1,5 s se aplica a hooks async? (O hook já se limita a ~1 s.)
6. **Forma exec no Windows:** `command` = caminho absoluto do `node.exe` + `args` = [script] funciona com espaços no caminho.
7. **`model` em `SessionStart`:** com que frequência vem preenchido.
8. **Backfill:** o formato dos transcripts `~/.claude/projects/<pasta>/<sessão>.jsonl` é interno e não documentado. Observado localmente (só nomes de campos): linhas `assistant` com `message.model` e blocos `tool_use` (`name: "Agent"`, `input.subagent_type`); subagentes em `<sessão>/subagents/agent-<id>.jsonl`. Tratar como frágil: falhar em silêncio e pular linhas desconhecidas.

## Ambiente medido

- Node v24.16.0; `node:sqlite` funciona sem flag e sem aviso (SQLite 3.53.0, WAL ok).
- Node roda `.ts` direto (remoção de tipos nativa), sem aviso.
- Partida do Node nesta máquina: cerca de 90 ms por processo, que é o custo de cada evento. Como o hook é async, isso não bloqueia o Claude.
