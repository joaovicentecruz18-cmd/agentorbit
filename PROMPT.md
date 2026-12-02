# AgentOrbit — Observatório 3D de Agentes do Claude Code

## 0. Como trabalhar

**Ambiente:** Windows 11, Node 24, GPU RTX 3060. Responda em português, curto e direto. Código e identificadores em inglês; comentários e README em português.

**Local:** projeto independente em `%USERPROFILE%\Projetos\agentorbit` (fora do OneDrive e de outros projetos), com git próprio e commits pequenos por etapa. Dados em `%USERPROFILE%\.agentorbit`.

**Pesquisa primeiro (obrigatório):** antes de codar, leia a documentação ATUAL de hooks do Claude Code: eventos, schema do payload de cada evento, `settings.json`, hooks `async`, tipos de hook (comando vs HTTP), o que o stdout do hook faz em cada evento, timeouts e códigos de saída. Gere `docs/hooks-verificados.md` com: evento → campos usados → link da fonte. Não presuma nenhum nome de campo; o que não for confirmado vai para uma lista "a validar com payload real".

**Plano antes do código:** apresente um plano curto (arquitetura, árvore de arquivos, decisões e justificativas, riscos) e PARE até eu aprovar.

**Etapas com portão:** após aprovar, implemente nesta ordem. Cada etapa termina com testes passando e um resumo de 5 linhas (feito / testado / pendente / decisões). Só avance quando eu disser "segue".

1. Coleta + persistência
2. Servidor + stream
3. Cena 3D
4. HUD
5. Polimento + critérios de aceite

**Autorizações (peça uma vez, com lista completa):**

- Dependências: liste TODAS (nome, versão, motivo, licença) numa única pergunta, antes de instalar qualquer uma.
- `~/.claude/settings.json`: não toque sem minha autorização explícita, e só depois de `install --dry-run` mostrar o diff.

**Divisão de trabalho (modelos):**

- Você (chefe, Opus, esforço extra): planeja, decide, integra e revisa.
- Haiku: tarefas mecânicas (buscar arquivos, rodar testes/lint, ler logs, conferir formatação).
- Sonnet: tarefas complexas (shaders, servidor, HUD, hooks).
- Cada subagente recebe: objetivo, arquivos que pode tocar, critério de pronto e o que NÃO fazer. Revise todo entregável (leia o diff, rode os testes) antes de aceitar; não repasse o que não conferiu.
- Defina os subagentes em `.claude/agents/` do projeto, cada um com `model` fixo e `tools` mínimas.

## 1. Objetivo

App local que transforma a atividade real do Claude Code em um sistema planetário cinematográfico: estética inspirada em Interestelar, imersão de SpaceEngine, utilidade de painel de monitoramento.

**Regras inegociáveis**

- Zero dado fictício na visualização. `--simulate` é só para desenvolvimento: banner "SIMULAÇÃO" sempre visível e banco separado (`~/.agentorbit/simulate.db`). Os dois bancos nunca se misturam.
- Funciona em qualquer projeto em que o Claude Code rode (hooks globais, nada hardcoded).
- Persistente: reiniciar não perde nada.
- Nunca atrasa, bloqueia nem quebra o Claude Code.
- Servidor escuta só em `127.0.0.1`; WebSocket valida o header `Origin`.

## 2. Modelo de dados

**Metáfora**

- Buraco negro = agente principal (o "chefe") de todas as sessões. NÃO vira planeta.
- Sessão = um `session_id`. Listada na barra lateral; cada início gera um pulso no buraco negro.
- Planeta = tipo de subagente (`general-purpose`, `Explore`, customizados). Chave = nome do tipo, global entre projetos (mesmo nome = mesmo planeta; o projeto aparece nas luas). Permanente, criado na primeira vez em que o tipo é visto.
- Lua = uma tarefa (execução) de um subagente. Chamadas de ferramenta viram pulsos/partículas.
- Modelo (Haiku/Sonnet/Opus) de cada subagente: registre quando o payload ou o arquivo do agente (`.claude/agents/*.md`, frontmatter `model`) informar; senão `desconhecido`, nunca chute.

SQLite via `node:sqlite` (embutido; confirme estabilidade/flags no Node 24) em `~/.agentorbit/agentorbit.db`, com `PRAGMA journal_mode=WAL`, migrações versionadas (`user_version`):

- `agents(id, name UNIQUE, model, seed, first_seen, last_seen, total_tasks, total_errors)`
- `sessions(id, project, started_at, ended_at)`
- `tasks(id, session_id, agent, project, description, model, started_at, ended_at, status, duration_ms)` ← necessária para as luas e o histórico
- `events(id, event_uid UNIQUE, ts, session_id, project, agent, task_id, kind, tool, target, status, duration_ms)` — append-only; `event_uid` evita duplicata no reenvio do spool.

**Privacidade (só metadados)**

- Grave: nome da ferramenta, caminho RELATIVO ao projeto, descrição curta (máx. 80 caracteres), status e duração.
- NUNCA grave: prompts, código, conteúdo de arquivos, saídas de ferramentas, comandos completos, URLs com query.
- A descrição só pode vir de campo estruturado (ex.: `description` da tarefa), nunca de texto livre do usuário; passe por sanitização (remove quebras de linha, trunca, mascara padrões de segredo como `sk-…`, `ghp_…`, `Bearer …`).
- Modo estrito: grava apenas o nome da ferramenta.
- Em `UserPromptSubmit`, registre só o fato de que houve um prompt.

## 3. Captura de eventos

Hooks globais em `~/.claude/settings.json`: `SessionStart`, `SessionEnd`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `SubagentStart`, `SubagentStop`, `Stop`, `Notification` (confirme na doc que todos existem e o que cada um fornece).

**Script do hook** (um arquivo Node, só módulos nativos, sem dependências):

- Configurado como `async: true`, com timeout curto no próprio hook.
- Lê o payload do stdin, extrai só os campos permitidos (allowlist, nunca copia o objeto inteiro), envia por HTTP ao servidor com timeout de 300 ms.
- Sempre sai com código 0. Não escreve nada em stdout/stderr (em alguns eventos o stdout vira contexto do Claude).
- Se o servidor estiver offline: grava um arquivo por evento em `~/.agentorbit/spool/` (escrita atômica: tmp + rename). Ao subir, o servidor drena o spool em ordem, grava e apaga só depois do commit, com dedupe por `event_uid`. Limite de tamanho do spool com descarte do mais antigo.
- Se a doc oferecer hook HTTP nativo e ele atender (timeout, falha silenciosa), compare e justifique a escolha.

**Identificação do subagente:** use os campos oficiais do payload (confirme na doc, incluindo como casar `SubagentStart`/`SubagentStop` com as chamadas de ferramenta internas); fallback: `tool_input.subagent_type` da ferramenta Agent/Task. Documente qual caminho foi usado.

**CLI:** `agentorbit install | uninstall | start | status` (+ `--dry-run`, `--simulate`, `--port`).

- `install`/`uninstall`: backup com timestamp do `settings.json`, MESCLAR entradas (nunca sobrescrever as minhas), marcar as nossas de forma identificável, idempotente e reversível. Funciona com `settings.json` ausente ou vazio.
- Comandos de hook com caminho do Node absoluto e aspas corretas para Windows (espaços, barras).
- `status`: servidor no ar?, hooks instalados?, tamanho do spool, eventos/min.

**Backfill opcional** de `~/.claude/projects/**/*.jsonl` (só metadados, mesma allowlist e sanitização), comando separado `agentorbit backfill`, incremental e idempotente, para criar planetas de agentes já usados.

**Estados:** ativo, ocioso (sem eventos por N s, configurável), múltiplas tarefas, erro, concluído. Defina a máquina de estados em um módulo puro e testado.

## 4. Cena 3D

Stack: Three.js + TypeScript + Vite; servidor Node (Fastify + WebSocket) na porta 4747 (configurável). Justifique qualquer mudança. O servidor também serve o build estático.

**Buraco negro**

- Lente gravitacional em shader (ray marching aproximado ou distorção pós-processada sobre o skybox).
- Horizonte de eventos, anel de fótons, disco de acreção com turbulência e gradiente térmico.
- Doppler relativístico aproximado: lado que se aproxima mais brilhante/azulado, o que se afasta mais escuro/avermelhado.
- Intensidade proporcional à atividade (eventos/min suavizados). Pulso ao iniciar sessão ou tarefa. Em repouso: respiração lenta, disco em brasa.
- Bloom, tone mapping ACES, campo estelar com paralaxe, nebulosa procedural.

**Planetas**

- Seed determinística (hash do nome → PRNG) define: tipo (rochoso, gasoso, gelado, vulcânico), paleta, chance de anéis, raio e inclinação da órbita, rotação.
- Modelo influencia o tamanho: Haiku pequeno, Sonnet médio, Opus grande (`desconhecido` = médio).
- Superfície procedural em shader, atmosfera com fresnel, iluminação vinda do disco.
- Ativo: brilho e órbita mais rápidos. Ocioso: apagado e translúcido, nunca some. Erro: cintila em vermelho.
- Órbitas sem colisão: distribua os raios sem sobrepor, de forma estável (a posição de um planeta não pode mudar quando outro aparece).

**Luas**

- Nascem no planeta quando a tarefa começa, rotuladas com o projeto.
- Concluída: espirala e cai no disco, deixando rastro. Com erro: fica vermelha e se desfaz.
- Máximo de 8 visíveis por planeta; o excesso vira contador "+N".

**Câmera:** órbita livre com inércia; clique em planeta = voo suave; duplo clique = visão geral. Atalhos: espaço (pausa a animação), H (esconde HUD), 1–9 (foca planetas).

## 5. HUD

- Barra lateral esquerda, recolhível, translúcida:
  - Agentes: status, modelo, tarefas ativas, total; clique leva ao planeta.
  - Sessões/Projetos: filtro por projeto ou todos.
  - Histórico: últimas tarefas concluídas, com detalhes.
  - Ajustes: qualidade, modo estrito, nomes on/off, limite de ociosidade.
- Feed de atividades à direita, discreto.
- Tooltip no hover: agente, modelo, projeto, ação atual, duração.
- Indicador de conexão (ao vivo / reconectando, com reconexão automática) e banner SIMULAÇÃO quando aplicável.
- Estados vazios honestos (ex.: "Aguardando atividade do Claude Code"); nunca preencha com dados de exemplo.

## 6. Desempenho e acessibilidade

- Qualidade alta/média/baixa + modo automático que reduz lente, bloom e resolução se o FPS ficar abaixo de 50 (com histerese, para não oscilar).
- Respeitar `prefers-reduced-motion`.
- Pausar o render quando a aba estiver oculta.

## 7. Testes e critérios de aceite

Testes automatizados (Vitest) para: sanitização/allowlist, máquina de estados, seed→planeta determinístico, distribuição de órbitas, merge/unmerge do settings.json, drenagem do spool, migrações.

Cada critério abaixo precisa de um teste ou script de verificação e eu quero ver a evidência:

- 60 FPS em qualidade alta com 10 planetas e 30 luas (usar `--simulate` com carga sintética; reportar FPS médio e p1 em 60 s, RTX 3060).
- Latência < 1 s do evento real até a tela (medir `ts` do hook → recebido → renderizado; reportar p50/p95).
- Hook sem atraso perceptível: medir o tempo do script (p95) e A/B de uma sessão com e sem hooks. Servidor desligado não gera erro, e os eventos entram pelo spool depois, sem perda nem duplicata.
- `uninstall` deixa o settings.json byte a byte idêntico ao backup (comparar hash), inclusive após `install` repetido.
- Privacidade: consulta SQL + varredura do banco e do spool provando que não há prompt, código ou saída (ex.: injetar canários conhecidos nos payloads de teste e confirmar que não aparecem em lugar nenhum).
- Persistência: reiniciar mantém planetas, contadores e histórico.
- Hooks nunca imprimem em stdout e nunca saem com código ≠ 0, mesmo com stdin inválido ou servidor travado.

## 8. Entregáveis

- Repositório em `%USERPROFILE%\Projetos\agentorbit` com README em português: instalação, `install/start/uninstall`, modo estrito, `--simulate`, privacidade (o que é e o que nunca é gravado), solução de problemas.
- Atalho `.bat` (ou `.lnk`) que inicia o servidor e abre o navegador em `http://127.0.0.1:4747`.
- `.claude/settings.json` do projeto: chefe em Opus com esforço extra; subagentes em `.claude/agents/` (Haiku para tarefas simples, Sonnet para complexas).
- `docs/hooks-verificados.md` e `docs/decisoes.md` (decisões e justificativas).
- Relatório final dos critérios de aceite com as evidências.
