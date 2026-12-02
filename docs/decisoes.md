# Decisões e justificativas

Plano aprovado em 02/12/2026. Fatos sobre hooks em `hooks-verificados.md`.

## Coleta

| Decisão | Por quê |
|---|---|
| Hook `type: "command"` com `async: true`, forma exec (`command` = `node.exe` absoluto, `args` = [script]) | HTTP nativo é síncrono, não tem spool e enviaria o payload inteiro. Forma exec dispensa shell e aspas no Windows. |
| Hook em `.mjs` puro, só módulos nativos | Partida do Node ~90 ms; nada extra para carregar. |
| Allowlist em `hook/sanitize.mjs`, compartilhada com o servidor | Filtra na origem; o servidor revalida (`validateWireEvent`) tudo que chega da rede ou do spool. |
| Projeto = só o nome da pasta do `cwd` | O caminho inteiro revela nome de usuário e estrutura de pastas. |
| Alvo: caminho relativo só para Read/Edit/MultiEdit/Write/NotebookEdit; host para WebFetch; nada para Grep/Glob/WebSearch | Padrões de busca e consultas são texto livre. Fora do projeto: `…/<arquivo>`. |
| Descrição só de `tool_input.description` (Agent e Bash/PowerShell) | Campo estruturado escrito pelo Claude, não pelo usuário. Sanitizado: sem quebras, ≤80, sem query de URL, segredos mascarados. |
| Modo estrito: remove alvo e descrição; mantém ferramenta, ids, tipos, status e duração | "Só o nome da ferramenta" como conteúdo; ids e tipos são estrutura, não conteúdo. |
| `ts` gravado pelo hook; servidor ordena por `ts` | Hooks async rodam em processos paralelos, sem ordem garantida. |
| Spool: um arquivo por evento, tmp + rename, nome `<ts>-<uid>.json`, limite com descarte do mais antigo | Escrita atômica; ordem natural pelo nome; dedupe por `event_uid`. |

## Persistência

| Decisão | Por quê |
|---|---|
| `node:sqlite` (Node 24, sem flag) com WAL e migrações por `user_version` | Embutido, sem compilar nada no Windows. |
| Só o servidor escreve no banco; hook nunca abre o banco | Sem disputa de trava; hook rápido. |
| Tarefa (lua) = `agent_id` do subagente | Id oficial presente em SubagentStart/Stop e em toda ferramenta chamada dentro do subagente. |
| Ligação tarefa ↔ chamada `Agent`: primeiro pelo `agentId` da resposta; senão FIFO por (sessão, tipo) numa janela de 2 min | Validado com eventos reais: `agentId` = `agent_id` do SubagentStart (ver `hooks-verificados.md`). |
| Planeta criado só quando um subagente realmente roda (SubagentStart ou ferramenta com `agent_id`) | Chamada `Agent` com tipo inválido não pode criar planeta falso. |
| Modelo: `resolvedModel` > `tool_input.model` > frontmatter do `.claude/agents/<tipo>.md` > desconhecido | Nunca chutar. |
| Status da tarefa: running → completed / error / interrupted (sessão encerrada com tarefa aberta) | Falha da chamada `Agent` vira erro mesmo depois do SubagentStop. |

## Segurança local

| Decisão | Por quê |
|---|---|
| Servidor só em 127.0.0.1; WebSocket valida `Origin` | Exigência da especificação. |
| `POST /ingest` exige header `X-AgentOrbit` | Força preflight CORS, que o servidor recusa: página de outro site não injeta eventos. |

## Etapa 1 — ajustes durante a implementação

| Decisão | Por quê |
|---|---|
| Ids opacos (`session_id`, `agent_id`, `tool_use_id`, `uid`) passam por `cleanRef` (só `[A-Za-z0-9_.:-]`), sem o filtro de segredos | Ids longos em hex seriam mascarados como token e a correlação quebraria. Nomes (ferramenta, tipo, modelo) continuam com o filtro. |
| Hook importa `sanitize.mjs` dinamicamente, dentro do `try` | `import` estático roda antes do silenciamento: um módulo quebrado sairia com código 1 e texto no stderr. |
| Frontmatter procurado pelo nome do arquivo só se o tipo for um nome seguro (`[A-Za-z0-9_.-]`, sem `..`) | Evita ler arquivos fora de `.claude/agents/`. |
| Pares provisórios (sem `agentId` e sem resultado) são refeitos por ordem de `ts` a cada evento do grupo | SubagentStart de dois subagentes do mesmo tipo pode chegar fora de ordem. |
| `drain` na CLI | Até a etapa 2 não há servidor: os eventos ficam no spool e entram no banco por este comando. |
| `~/.claude/settings.json` não existe nesta máquina (02/12/2026) | `install` cria o arquivo só com os hooks; `uninstall` o apaga (volta ao estado original). |
