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

## Etapa 2 — servidor e stream

| Decisão | Por quê |
|---|---|
| Fastify em 127.0.0.1; todo request precisa de `Host` = `127.0.0.1:<porta>` ou `localhost:<porta>` | Bloqueia DNS rebinding (um site externo apontando o próprio domínio para 127.0.0.1). |
| `/ingest` recusa qualquer request com `Origin`, sem `X-AgentOrbit: 1` ou sem `application/json`; limite de 64 KB | O hook nunca manda `Origin`; navegador sempre manda. Sem CORS, o preflight não libera nada. |
| `/stream` só aceita `Origin` do próprio servidor (mais o Vite com `--dev`); recusa destrói o socket | Impede outra página de ler o stream (cross-site WebSocket hijacking). |
| CSP `default-src 'self'` + `nosniff`, `no-referrer`, `DENY` | A interface só carrega código próprio. |
| Protocolo: `hello` com snapshot completo, depois `event` só com as linhas que mudaram; `stats` a cada 1 s; `update` do reaper | O cliente reconecta e se recompõe só com o snapshot. Contrato em `src/shared/protocol.ts`. |
| Estado visual (ativo/ocioso/erro) derivado no navegador com `state-machine.ts` | Depende do relógio; o servidor manda os tempos e os limites (`ClientConfig`). |
| Spool drenado ao subir e a cada 2 s, transmitido como `replay` | Eventos atrasados não contam na latência e a cena pode tratá-los sem animação em massa. |
| Tarefa sem eventos por 60 min (`staleTaskMs`) vira `interrupted` (checagem a cada 60 s) | Processo do Claude Code morto não deixa lua girando para sempre. |
| `--simulate`: banco `simulate.db`, `/ingest` responde 503 | O hook guarda os eventos reais no spool para o servidor real; os bancos nunca se misturam. |
| Perfil `carga` do simulador: 10 planetas, ~30 luas, ~48 eventos/s | Mede a cena, não o banco (ritmo real do Claude Code é bem menor). |
| CLI importa o servidor só no `start` | `status`, `drain` e `install` não carregam o Fastify. |
| Página provisória em `/` até existir `dist/` | Mostra conexão e feed reais enquanto a cena 3D não existe (etapa 3). |

## Etapa 3 — cena 3D

| Decisão | Por quê |
|---|---|
| Unidades da cena: raio de Schwarzschild = 1; buraco negro na origem, disco no plano XZ de r = 3 a 9 | Os shaders de lente e Doppler ficam com as fórmulas diretas. |
| Órbita do planeta = `15 + slot × 6.5`; o slot é a ordem de chegada e nunca muda | Posição independe dos outros planetas. 6.5 > 2 × extensão máxima (Opus com anéis e 8 luas ≈ 2.81): sistemas vizinhos nunca se tocam (testado). |
| Tipo, paleta, anéis, inclinação (≤ 10°), fase e rotação vêm só de `mulberry32(seed)`; o modelo muda só o tamanho | Mesmo agente → mesmo planeta sempre, mesmo se o modelo for descoberto depois. |
| Luas visíveis = as 8 tarefas em execução mais antigas; o resto vira "+N" | Uma lua na tela não some porque outra começou. |
| Lente por ray marching no passe de tela, só dentro de uma esfera de influência; disco calculado dentro do ray march | Custo só nos pixels perto do buraco negro; o lado de trás do disco aparece curvado. Planetas na frente são preservados pela profundidade. |
| Qualidade alta/média/baixa + automático: desce com FPS médio < 50 por 3 s, sobe com > 57 por 15 s, não volta a um nível que falhou há menos de 60 s | Histerese evita oscilar. Parâmetros em `src/web/scene/quality.ts` (testado). |
| Qualidade por `?q=` (`alta`, `media`, `baixa` ou `auto`) até o seletor do HUD (etapa 4) | Permite medir FPS em nível fixo. |
| Atividade do buraco negro = eventos/min com média móvel exponencial (τ = 5 s) no navegador | Mudanças suaves sem depender da cadência do `stats`. |
| Eventos `replay` (spool) aplicam o estado final sem animação | Um lote atrasado não dispara dezenas de espirais ao mesmo tempo. |
| `ack` de latência enviado depois do primeiro quadro que desenhou o evento | Mede até a tela, não só até o WebSocket. |
| Atalhos: espaço pausa, H esconde HUD e rótulos, 1–9 focam planetas, Esc visão geral, F mostra FPS | Espaço/H/1–9 vêm da especificação; Esc e F ajudam a navegar e medir. O banner SIMULAÇÃO nunca some. |
| `npm run dev` (Vite 5173) faz proxy de `/stream` e `/api` para 4747 com `changeOrigin` | O servidor recusa Host diferente; o Origin do Vite só é aceito com `start --dev`. |
| Calibração: bloom com limiar 1.3, raio 0.45 e força 0.6 (alta) / 0.45 (média); brilho do disco reduzido; rastro da espiral de ~0.8 s | Com a atividade máxima a imagem estourava em branco e os rastros longos poluíam a lente. |
| Rótulos CSS2D de planetas e luas somem quando o objeto está atrás da sombra do buraco negro | Os rótulos são DOM e não sabem de profundidade; sem isso apareciam sobre a sombra. |
| `?debug` expõe `window.agentorbit` (world, system, store) | Diagnóstico e medição de FPS da etapa 5 sem mudar o código. |
| Medição preliminar (RTX 3060, 1920×1080, 10 planetas, 35 luas): 1.6–2.5 ms por quadro em alta | Medido com renderização forçada e `readPixels`; o painel do app limita o rAF quando está em segundo plano, então o teste de 60 FPS com rAF real fica para a etapa 5. |

## Etapa 4 — HUD

| Decisão | Por quê |
|---|---|
| `POST /api/config` (`{ strict?, idleAfterMs? }`) exige `Origin` permitido (o mesmo do `/stream`, mais o Vite com `--dev`), `X-AgentOrbit: 1` e `application/json`; corpo até 4 KB; sem CORS | O HUD roda no navegador, então o Origin é obrigatório (o oposto do `/ingest`). Outra página não consegue mudar os ajustes. |
| Só aceita as chaves `strict` (booleano) e `idleAfterMs` (inteiro em `IDLE_AFTER_LIMITS`, o mesmo limite de `config.ts`); qualquer outra coisa ou `{}` dá 400 sem mudar nada | Contrato mínimo e fácil de testar; a validação não diverge da leitura do arquivo. |
| Persiste em `config.json` mesclando só as chaves alteradas (preserva `port` etc.), gravação atômica (tmp + rename); arquivo corrompido dá 500 e nada muda | Não apaga a configuração do usuário às cegas; grava primeiro e só então aplica em memória. |
| No modo simulação o ajuste vale só em memória (`persisted: false`) e o `config.json` nunca é gravado | O hook real lê esse arquivo; a simulação não pode mudar o comportamento real. |
| A mudança é transmitida a todos os clientes (`{ type: 'config', config, persisted }`) e o próximo `hello` já sai com os valores novos | Várias abas ficam em sincronia. |
| Modo estrito vale também na drenagem do spool (servidor e `drain` da CLI, que lê a config com `loadConfig`), pela mesma função `applyStrict` do `/ingest` | O hook pode ter gravado `target`/`description` no spool antes do servidor subir. |
| Ligar o modo estrito não reescreve o passado: eventos já gravados no banco ficam como estão | A regra descarta dados na entrada; apagar histórico seria uma ação destrutiva separada. |
| Filtro de projeto vive no `Store` do navegador (`projectFilter`): filtra luas, contagens dos agentes, sessões, histórico e feed; planetas continuam todos visíveis | Planeta é global entre projetos (§2); o filtro só muda o que se vê, nada no servidor. |
| Preferências de interface (qualidade, nomes, aba, painéis, filtro) no `localStorage`, validadas campo a campo; `?q=` na URL tem prioridade | São do navegador; ajustes que mudam a gravação (estrito, ociosidade) ficam no servidor. |
| HUD em DOM puro, sem framework; todo texto vindo do servidor via `textContent`; listas e feed atualizam em lote (~4–5×/s) e só a aba visível | Sem dependências novas; dados de hook nunca viram HTML; aguenta os ~48 eventos/s do perfil de carga. |
| Clique na cena foca o planeta (lua → planeta dela); na visão geral o hover prefere o planeta | Luas são pequenas demais para mirar de longe; de perto o tooltip da lua aparece. |
| Simulador: ids com prefixo por execução, e `start --simulate` zera o `simulate.db` | Com seed fixa, uma segunda execução repetia os uids (tudo virava duplicata) e tarefas antigas ficavam "em execução" para sempre. Só apaga arquivo chamado `simulate.db`. |
| Eventos simulados também passam por `applyStrict` | A interface da simulação reflete o modo estrito como a real. |
| Qualidade automática mede o intervalo entre quadros | Navegador que limita o rAF (aba ou painel em segundo plano) faz o modo automático descer; ele volta a subir depois de 15 s acima de 57 FPS (respeitando os 60 s de espera do nível que falhou). |

## Etapa 5 — aceite

| Decisão | Por quê |
|---|---|
| `SubagentStart` sobre tarefa terminada (completed, error ou interrupted) reabre a lua (`running`) **somente se o `ts` do start for posterior ao `ended_at`** da tarefa | O app desktop retoma o subagente (SendMessage) com o mesmo `agent_id`. Hooks async chegam fora de ordem: um start atrasado (ts ≤ fim) não pode reabrir. `nextTaskStatus` recebe o contexto `{ ts, endedAt }`; sem contexto nunca reabre. |
| Reabertura zera `ended_at` e `duration_ms`; `started_at` fica no primeiro início; o novo fim recalcula a duração (inclui o intervalo parado entre as execuções). `total_tasks` **não** sobe de novo | A linha da tarefa é a mesma: uma lua por `agent_id`. |
| `total_errors` conta tarefas **atualmente** em erro/interrompidas: reabrir uma tarefa com erro faz -1; se terminar em erro de novo, +1. O `last_error_at` do planeta não volta atrás | O contador acompanha o estado atual (mesma regra da correção de eventos fora de ordem); o histórico do erro continua no feed e no `last_error_at`. |
| Limitação conhecida: se o `SubagentStop` da segunda execução chegar antes do `SubagentStart` dela (async fora de ordem), a lua fica `running` até o fim da sessão ou até a varredura de tarefas paradas (60 min) | Distinguir exigiria guardar o último stop (nova migração); fora do escopo. |
| Scripts de aceite sem navegador em `scripts/aceite/` (`npm run aceite`): cada um roda isolado (`AGENTORBIT_HOME` temporário, porta livre ≠ 4747/4748) e grava `docs/aceite/<nome>.json` | Evidência reproduzível. A única leitura do `~/.agentorbit` real é a auditoria somente-leitura da privacidade (só contagens, nunca valores). |
| Achado do aceite, corrigido: `unmerge` apaga uma lista vazia do usuário num evento nosso (`"PostToolUse": []`) e um `"hooks": {}` vazio, e o `uninstall` deixava de reconhecer o backup. Agora a busca do backup tenta a igualdade exata e, se não achar, compara ignorando esses contêineres vazios (`withoutEmptyHooks`); o arquivo volta byte a byte | O `unmerge` sozinho não tem como saber se o contêiner vazio já existia; o backup sabe. Contêineres vazios não mudam o comportamento do Claude Code, então restaurar o backup é seguro. |
| FPS medido num Chrome de verdade, controlado pelo DevTools Protocol com `fetch`/`WebSocket` nativos do Node (`scripts/aceite/navegador.ts`), perfil temporário, flags contra throttling de janela oculta | O painel embutido do app pausa o `requestAnimationFrame` quando fica oculto; sem dependência nova (nada de Puppeteer/Playwright). |
| Modo `?bench=60` na própria página (`src/web/bench.ts`): espera a carga pedida (planetas/luas), aquece, mede os intervalos de rAF e expõe `window.__bench` | Mede o quadro real (cena + HUD + pós) no mesmo código que o usuário roda; só liga com o parâmetro. |
| Latência usa o protocolo que já existia (`ack` depois do primeiro quadro que desenhou o evento → `/api/latency`), com o hook real; o script espera o primeiro quadro antes de mandar eventos e reporta a partida à parte | A primeira medição misturou a partida a frio do navegador (p95 14,6 s) com a latência de regime (p95 46 ms). |
| A/B com `claude -p --model haiku`, hooks ligados × `--settings {"disableAllHooks":true}`, ambiente limpo das variáveis da sessão do app e `AGENTORBIT_HOME` temporário com porta morta | Mede o custo dos hooks sem tocar no `settings.json` nem no banco real, e de quebra testa servidor fora do ar → spool e o `SessionEnd`. A CLI avulsa estava sem login: a cobertura ficou parcial (documentada em `aceite.md`). |
| Atalho `AgentOrbit.bat`: sobe o servidor com `start "AgentOrbit" /min` e só abre o navegador quando `/health` responde `"app":"agentorbit"` | Fechar a janela minimizada para o servidor; não fica processo escondido. Se já estiver no ar, só abre o navegador. |
| Risco residual documentado: `tool_input.description` (Agent/Bash) é texto escrito pelo Claude e pode citar um caminho absoluto; a sanitização não mascara caminhos | O modo estrito remove a descrição; a auditoria do banco real conta esses casos como aviso. |

## App no PC

- **Janela `--app` do Chrome/Edge, não Electron.** O Electron seria uma dependência de ~100 MB e outro Chromium para manter; o `--app` reaproveita o navegador instalado (o mesmo dos 164 FPS do aceite), sem abas nem barra de endereço. Perfil próprio em `%LOCALAPPDATA%\AgentOrbit\janela` para não misturar com o navegador do usuário; maximizada só na primeira vez (depois o navegador lembra o tamanho).
- **Lançador em C# compilado na máquina.** `app-install` compila `app/launcher.cs` com o `csc.exe` do .NET Framework 4, que vem no Windows: um .exe de janela (sem console) com o ícone, que roda `node src/cli/main.ts app` e mostra a mensagem de erro do Node numa caixa de aviso. O .exe não vai para o git; o fonte e o ícone vão.
- **Quem sobe o servidor desliga.** O processo `app` só encerra o servidor que ele mesmo subiu, quando a janela fecha e não há nenhuma aba conectada por 10 s. Se o servidor já estava no ar (`start`, `.bat` ou outra abertura), o `app` só abre a janela e sai. Duas aberturas ao mesmo tempo: quem perde a porta (`EADDRINUSE`) usa o servidor da outra.
- **Atalhos via WScript.Shell** pelo PowerShell, com os caminhos passados em variáveis de ambiente e a saída em base64 de UTF-8 (o PowerShell 5.1 escreve no código de página do console e estragaria "Área de Trabalho"). `app-uninstall` só apaga atalho que aponta para o nosso .exe.
- **Ícone gerado por código** (`scripts/icone.ts`, sem dependências): buraco negro com disco, órbita e planeta, desenhado em cada tamanho do ICO (16 a 256). Nos tamanhos até 24 px o buraco negro é ampliado e a órbita sai. O ICO leva bitmaps até 128 px e PNG no de 256. O mesmo desenho vira o favicon, que o Chrome usa como ícone da janela na barra de tarefas.

- **Abertura automática pela pasta Inicializar** (`app-autostart on|off`), não pelo registro nem por tarefa agendada: é o mesmo atalho do Menu Iniciar, aparece em Gerenciador de Tarefas → Aplicativos de inicialização (onde o usuário pode desligar) e sai com `app-autostart off` ou `app-uninstall`. Ao entrar no Windows o app abre a janela normalmente; fechá-la desliga o servidor como em qualquer abertura.

## Cinturão de agentes instalados

- **Pedido do usuário:** ver todos os agentes instalados (58 globais em 02/12/2026), não só os que já rodaram. Isso muda o PROMPT.md §planeta ("criado na primeira vez em que o tipo é visto") apenas para os agentes que ainda não rodaram: eles aparecem, mas **fora** do sistema de órbitas.
- **Por que um cinturão e não uma órbita para cada um:** com uma órbita por agente (ORBIT_GAP 6,5) o sistema passaria de raio ~50 para ~420, e o buraco negro sumiria na visão geral. Também não dá para pôr vários planetas na mesma órbita, porque planeta ativo gira mais rápido (PROMPT.md: "órbita mais rápida") e alcançaria o vizinho. No cinturão todos giram juntos (rígido, período de 600 s), então não há colisão; a posição de cada um vem do beltSlot × ângulo de ouro e não muda quando outro entra.
- **Primeiro uso:** o corpo sai do cinturão e o planeta voa até a próxima órbita livre (2 s). O raio do cinturão acompanha a última órbita deslizando para fora.
- **Dados:** tabela `catalog` (migração v2) só com nome, família do modelo, belt_slot, first_seen e present. O belt_slot nunca muda, nem se o agente for apagado e reinstalado. A leitura usa só `name` e `model` dos primeiros 4 KB do frontmatter, com a mesma validação de nome do hook (`cleanId`) (desde 05/12/2026 lê também `description`, só em memória: ver "Descrições de agentes e skills"). Releitura a cada 15 s; a mensagem `catalog` (protocolo 2) só sai quando algo muda. No modo simulação o catálogo é vazio e a pasta não é lida, para dados reais nunca aparecerem na simulação.
- **Só a pasta global.** Os agentes de projeto ficam de fora até rodarem: o servidor guarda só o nome da pasta do projeto, não o caminho, então não tem onde procurar.
- **Visual:** um único InstancedMesh com o mesmo shader dos planetas (mesmo tipo e paleta que o agente terá na órbita), mais apagado que um planeta ocioso; até 24 nomes por vez, os mais próximos da câmera, sem texto sobreposto.

## Visual 2: poeira, cometas e HUD azul-marinho

- **Pedido do usuário (03/12/2026):** cena no nível de duas referências que ele mandou (anéis finos dourados em volta de um buraco negro; buraco negro estilo cinema com cometas em órbitas grandes). Inspiração de estilo, sem copiar nomes, textos nem layout.
- **Poeira com anéis finos** (`dust.ts`, `shaders/dust*.glsl`): cerca de 150 anéis em escala logarítmica com bandas, falhas e granulado, dourados por dentro e cinza-azulados por fora, girando devagar (Kepler). É decoração, como o céu, mas o brilho segue a atividade real (0,55 + 0,45 × atividade) e cada planeta abre uma lacuna na sua órbita, com entrada suave quando ele aparece. Anéis menores que o pixel viram a média (fwidth) para não cintilar ao longe.
- **Poeira e lente sem costura:** dentro da esfera da lente (R_INF = 14) a poeira é calculada no próprio ray marching, inclusive o trecho reto depois que o raio sai da esfera. O mesh da poeira é desenhado depois da lente, numa cena própria, e descarta todo pixel cujo raio de visão toca a esfera, para não contar em dobro.
- **Rastro anamórfico** (`post.streak*.glsl`): faixa horizontal quente tirada só das partes mais brilhantes do disco, na alta e na média. A força cai quando o disco ocupa muito da tela e tem teto de brilho, para não estourar de perto. Na baixa não há rastro.
- **Cometas = sessões abertas do Claude Code** (`comets.ts`, `store.liveSessions()`): dado real, um cometa por sessão sem SessionEnd e com evento nos últimos 30 min (uma sessão que caiu sem SessionEnd some sozinha), respeitando o filtro de projeto. Órbita grande fora do cinturão, inclinação de no máximo 7° (com mais, a órbita aparece de perfil e a cauda risca a cena), fase, nó e sentido pelo fnv1a32 do id. Sessão ativa é mais brilhante e mais rápida. Os cometas não entram no enquadramento da visão geral e somem perto da câmera.
- **Câmera e rótulos:** visão geral a 40° (antes 30°), para os anéis lerem como concêntricos. Os rótulos não têm caixa e trazem uma segunda linha com o estado ("2 em execução", "ocioso · Sonnet"); com o planeta ativo, o nome fica dourado. Os nomes das luas só aparecem com a câmera perto.
- **HUD azul-marinho e dourado:** a paleta fica em variáveis de `style.css` (`--gold`, `--gold-dim`, `--gold-line`, `--navy`, `--navy-line`), usadas também pelos rótulos da cena (`scene/labels.css`). As cores de estado continuam distintas (verde, azul, cinza, vermelho) e com contraste AA. Barra de controles embaixo (afastar, aproximar, visão geral, pausar, tela cheia) e tooltip de cometa.
- **Desempenho:** alta com 10 planetas e 31 luas: 164,8 FPS de média (a tela trava em 165 Hz), quadro p99 6,2 ms e máximo 6,3 ms, sem quadro acima de 20 ms.

## Skills (03/12/2026) e correções de erro falso

- **Skills:** protocolo 3, migração v3 (`events.skill` e tabela `skills`: nome, slot que nunca muda, installed, first_seen, last_used_at, uses, errors, running). O hook lê só `tool_input.skill` da ferramenta `Skill` (nunca `args`, que é texto livre) com `cleanId`; nome com cara de segredo é descartado.
- **Modo estrito mantém o nome da skill:** é identificador (tipo), como `subagentType`; estrito remove só alvo e descrição.
- **Catálogo de skills:** `~/.claude/skills/<pasta>/SKILL.md`, só o `name` do frontmatter (4 KB; sem name, a pasta; desde 05/12/2026 lê também `description`, só em memória: ver "Descrições de agentes e skills"). Releitura a cada 15 s junto com os agentes; a mensagem `skills` sai só quando algo muda. Skill removida da pasta mas já usada continua na lista (`installed = false`); nunca usada, sai da lista (a linha e o slot ficam no banco). Na simulação a pasta não é lida. Uso conta no `tool_start`, erro no `tool_error` (interrupção não conta); `running` é contador e o reaper zera os que ficaram sem fim.
- **Pareamento tarefa x chamada Agent:** uma chamada que já terminou (`ended_at`) antes de a tarefa começar não pode tê-la gerado e não é casada. Caso real: Agent(buscador) falhou na hora (tipo ainda não carregado) e a chamada seguinte, bem-sucedida, foi casada com a falha, deixando a tarefa em erro com fim antes do início.
- **Planeta só pisca erro quando uma TAREFA termina com erro** (`last_error_at` só muda em `adjustErrors`). Erro de ferramenta dentro do subagente (Bash com código ≠ 0, grep sem resultado) é normal; o feed continua mostrando "falhou".
- **Migração v4 (reparo):** desfaz pares com chamada que terminou antes da tarefa, tenta casar com a chamada certa, recalcula o status da tarefa pelos eventos (`subagent_stop` = concluída com fim e duração; senão em andamento até o reaper) e recalcula `total_errors` (tarefas em erro ou interrompidas) e `last_error_at` (maior fim dessas tarefas, ou NULL) de todos os planetas.
- **Backup antes de migrar:** banco existente com versão menor que a do código é copiado com `VACUUM INTO` (seguro com WAL) para `backups/<nome>-v<atual>-antes-v<alvo>.db` ao lado do banco (ex.: `agentorbit-v2-antes-v4.db`). A cópia é sempre feita: se o nome já existe, ganha sufixo de data e hora, sem sobrescrever. Banco novo não gera backup.
- **Religação por agentId desfaz o fim herdado:** quando a resposta da chamada Agent certa (com `agentId`) religa a tarefa, o fim que veio da chamada errada (erro, interrupção ou conclusão) sai e a tarefa volta ao que os próprios eventos dizem (`subagent_stop` = concluída; senão em andamento), com `total_errors` e `last_error_at` acertados. Era o caso real do buscador: a v4 não o pegava porque a tarefa já estava ligada à chamada certa.
- **Migração v5 (reparo):** tarefa só entra em erro por uma chamada Agent ligada a ela com erro. Tarefas em erro sem essa chamada, ou com fim antes do início, são refeitas pelos eventos e pela chamada ligada; os contadores de erro de todos os planetas são recalculados.
- **Arco de skills na cena:** arco vertical no plano z = 0, à direita do sistema (6 unidades além do cinturão), raio 44, passo de 5,2°, 17 nós por faixa e até 5 faixas (85 skills); o slot 0 fica no meio e os seguintes alternam para cima e para baixo, então o lugar só depende do slot. Nós num `InstancedMesh`, linha num `LineSegments` e feixes de uso num segundo instanciado (12 vagas, 1,5 s); 3 draw calls fixos. Eventos de replay não animam. Rótulos num pool de CSS2D (16/12/8 por qualidade) escolhido por relevância a cada 250 ms. Com skills, a visão geral enquadra sistema + arco + rótulos entre os painéis (margem extra de 60 px à esquerda para o rótulo do planeta da borda).

## Planetas 2 (03/12/2026)

- **Pedido do usuário:** os planetas pareciam "massinha", genéricos e repetidos. A meta passou a ser variedade de verdade e acabamento de cena espacial, sem perder FPS.
- **11 variantes dentro dos 4 tipos** (`planet-look.ts`): rochoso (terrestre, oceânico, árido, crateras), gasoso (joviano, netuniano, nebuloso), gelado (glacial, fraturado) e vulcânico (sulfuroso, magma). O tipo continua vindo do mesmo sorteio; a variante usa o sorteio que antes escolhia a paleta, então a ordem dos sorteios em `planetParams` não mudou e todo planeta já visto mantém órbita, fase, rotação e inclinação. Só a aparência muda.
- **Aparência num segundo fluxo:** `planetLook(variante, seed ^ 0x5bd1e995)` sorteia paleta em HSL com faixas por variante (matizes com peso, inclusive raros como lava azul em 12% dos magmas), parâmetros de superfície, atmosfera, pôr do sol e anel. Módulo puro, testado em `tests/planet-look.test.ts`. A chance de anel é por variante (gigantes ~0,6; rochosos ~0,1).
- **Shader do planeta:** esfera exata por interseção do raio de visão (silhueta e relevo não dependem da malha). Ruído com derivadas analíticas (relevo por bump sem diferenças finitas), fbm com oitavas que somem pelo `fwidth` (não cintila ao longe), camada de crateras por Voronoi de 8 células e linhas por cruzamento de zero do ruído (cânions, fraturas de gelo, fendas de lava). Cada variante tem seu ramo: continentes com umidade por latitude, calotas e nuvens em faixas de circulação com furacão no oceânico; árido com cânions, dunas e poeira; crateras com raios de ejeção; joviano com faixas, turbulência e grande tempestade; netuniano com mancha escura; glacial com rifte; fraturado com lineae; sulfuroso com caldeiras ativas que brilham; magma com crosta em placas, fendas em zonas de rifte e lagos com casca e margem quente.
- **Luz:** a cor do disco entra só 20% na luz dos planetas (o resto é branco quente), para mostrar a cor real da superfície. Escurecimento de borda (Minnaert) nos gasosos, sombra do anel no planeta e do planeta no anel, sombra das nuvens na superfície (alta e média), brilho do sol no mar e tom de pôr do sol no terminador só onde há atmosfera.
- **Atmosfera:** casca com espalhamento simples (Rayleigh + Mie, 6 a 8 passos pela qualidade), cor e espessura por variante, aditiva. Planetas sem ar (crateras) não têm casca.
- **Anéis:** perfil de densidade compartilhado com o planeta (`ringprofile.glsl`, usado também na sombra), dois estilos (largo com divisões e estreitos), cor variando com o raio, face iluminada × luz atravessando as partes finas. **Luas:** mares escuros, duas camadas de crateras, relevo e um tom próprio por lua.
- **Cinturão:** usa o mesmo fragment shader; os 8 uniforms por corpo viram varyings de mesmo nome. Um teste confere que eles existem no `planet.frag` e no `belt.vert`, e outro barra palavras reservadas do GLSL como nome de variável (`active` quebrou a compilação no ANGLE).
- **Desempenho (alta, 1600×900, RTX 3060):** 164,8 FPS de média (a tela trava em 165 Hz), quadro p99 6,2 ms, zero quadros lentos, tanto na visão geral quanto com um planeta ocupando a tela.
- **Desenvolvimento:** `vite.config.ts` lê `AGENTORBIT_PORT` para apontar o proxy para um servidor de simulação em outra porta, sem mexer no servidor real em 4747.

## Buraco negro 2 (03/12/2026)

- **O que estava ruim:** de perto o disco passava de ~20× o limiar do bloom e tudo estourava em branco, inclusive a sombra, que ficava cinza. O disco era liso e borrado porque as 3 camadas de turbulência eram somadas por média simples, o que lava o contraste. Além disso usava ruído de valor de frequência baixa. E não tinha espessura nenhuma de lado.
- **Textura do disco:** ruído de gradiente (`noise.glsl`, o mesmo dos planetas) em coordenadas que giram com o gás: ângulo no círculo (sem costura) e raio esticado 3,2×, que viram filamentos ao longo da órbita, mais grumos redondos e faixas que dependem só do raio. As 3 camadas com fase reiniciada continuam (o gás enrola sem acumular voltas). A soma agora é dividida pela raiz da soma dos pesos² (constante, 9/8), que mantém o contraste em qualquer instante.
- **Sem cintilação:** cada oitava some quando fica menor que o pixel no plano do disco (tamanho do pixel × distância ÷ |inclinação do raio|). Nas imagens secundárias (raio que já cruzou o disco), o pixel conta 4× maior, porque a lente as comprime.
- **Teto suave de brilho:** acima de 2 (HDR linear), o brilho do disco é comprimido até no máximo ~7, guardando o matiz. O detalhe aparece e o bloom não lava a tela.
- **Bloom pela proximidade:** com o raio aparente do disco, a força do bloom cai (até 35%) e o limiar sobe de 1,3 para 3,1. Na visão geral nada muda (lava, cometas e feixes continuam brilhando); de perto a sombra fica preta. Sem isso, o bloom de uma área grande e brilhante preenchia a sombra.
- **Halo de gás (espessura):** gaussiana vertical acima e abaixo do disco (altura 0,03 + 0,03·r) com Doppler e cor de corpo negro. É integrada exatamente em cada passo do ray marching (erf aproximada), sem faixas mesmo com passo grande, e absorve um pouco (o disco fica semiopaco de lado). Liga na alta e na média (`diskHaze`); na baixa fica de fora.
- **Desempenho (alta, 1600×900, RTX 3060):** com o buraco negro ocupando a tela, 158 FPS de média (vista 3/4) e 146 (de lado, rente ao disco, o pior caso do halo), sem quadro acima de 20 ms. Na visão geral nada mudou.

## Céu do Blender (03/12/2026)

- **O que mudou:** o fundo deixou de ser só a nebulosa procedural e passou a ser uma Via Láctea renderizada no Blender 5.3 (Cycles). Tem bojo, nuvens de estrelas, faixas de poeira com a fenda central, nebulosas de emissão (H-alfa e OIII) e três camadas de estrelas com cor por temperatura. É decoração com seed fixa e não representa dado nenhum. As estrelas com paralaxe da cena continuam por cima.
- **Gerar de novo:** `blender -b --factory-startup --python scripts/blender/ceu.py -- src/web/public/ceu.webp [largura=4096] [amostras=64]`. Só o mundo é renderizado, numa câmera panorâmica equiretangular. A imagem atual tem 4096 × 2048 e 32 amostras: levou 65 s numa RTX 3060 (OptiX) e pesa 414 KB em WebP.
- **Composição:** o polo e o centro galáctico (`N` e `C` no script) foram escolhidos para a visão geral. Com a câmera padrão, a faixa cruza a tela na diagonal atrás do buraco negro e o bojo fica à direita e acima. De perto, a lente curva a faixa em volta da sombra.
- **Convenção da imagem:** para uma direção `d` do three.js, `u = 0,5 + atan(d.x, −d.z)/2π` e `v = 0,5 + asin(d.y)/π`. A regra foi medida na própria imagem gerada: a direção `C` cai no bojo e a direção `N` fica escura. Um teste com marcadores nos eixos sugeria `atan(x, z)`, e essa fórmula deixou o céu espelhado. Ao mudar `N` ou `C`, confira de novo. Um teste trava a fórmula no shader e no script.
- **Na cena:** a panorâmica é gravada uma vez no cubemap de fundo, que também é o céu visto pela lente. O cubemap tem 1024 por face, sRGB de 8 bits e nenhum mipmap, e ocupa 25 MB; antes eram 512 por face em half-float, com 12,6 MB. O shader `sky.pano.frag.glsl` aplica o ganho de 0,4, para que a imagem use os 8 bits inteiros com precisão.
- **Fallback:** até a imagem chegar, ou se ela faltar, fica a nebulosa procedural. Na qualidade baixa o fundo continua preto, como antes.
- **Desempenho:** a medição ficou pendente porque a GPU estava ocupada por um jogo. O custo por quadro é o mesmo de antes, uma leitura de cubemap no fundo e outra na lente; só mudam o tamanho e o formato da textura.

## HUD 3 (04/12/2026)

- **Pedido do usuário:** "esse hud tá muito robótico" e "barra lateral enxuta". Mesma paleta azul-marinho e dourado; muda a forma. Só a pasta `src/web/hud` e os testes: cena e servidor intactos.
- **Superfícies:** vidro com gradiente azul-marinho, blur de 14 px (era 10), borda fina, cantos de 16 px e sombra leve; transições de 0,15 s. Há alternativa sólida quando o navegador não tem `backdrop-filter` ou com `prefers-reduced-transparency`. Sem serifa e sem caixa-alta com espaçamento: títulos em frase normal (`AgentOrbit`, `Atividade`). Monoespaçada só na hora do feed.
- **Barra lateral:** o topo traz a marca e um resumo em linguagem natural calculado dos dados reais (`hudSummary`): "2 agentes trabalhando · 3 sessões abertas", "Claude trabalhando" quando só o agente principal tem evento recente e "Tudo calmo" sem nada. Conexão e eventos/min foram para a dica (`title`) do resumo. O agente vira uma linha: ponto de estado (brilho suave só quando ativo, feito de pseudo-elemento animado só em opacidade e escala), nome e modelo discreto; o modelo some se for desconhecido. A segunda linha só existe com tarefas em execução ou erros; o resto (estado, total de tarefas, atalho) fica na dica e no `aria-label`. Quem trabalha vem primeiro, os ociosos ficam esmaecidos, e dentro de cada grupo vale a ordem das órbitas (a lista não pula a cada evento).
- **Atalho 1–9:** o número que ficava em cada cartão é a posição da órbita (`focusPlanet(n-1)` em `main.ts`), não a da lista; com a lista reordenada ele confundiria. Agora só aparece ao passar o mouse ou focar a linha (no lugar do modelo) e na dica. O atalho continua igual.
- **Abas:** frase normal, sem espaçamento de letras, em um segmento arredondado; a aba ativa ganha fundo dourado suave e as quatro cabem em 280 px (reticências no pior caso). A barra recolhida virou um botão de 44 px (antes era uma faixa alta e fina).
- **Feed:** uma linha por chamada. O começo (`tool_start`) some quando o fim (`tool_end` ou `tool_error`) chega, pareando por sessão, ator e ferramenta (e alvo, skill e tarefa quando os dois lados trazem); começo sem fim continua visível e nada é inventado (`feed-model.ts`). O estado é ícone e cor (check verde, X vermelho com aviso "falhou" ou "interrompida" em texto, anel neutro); sucesso leva "concluída" só para leitores de tela. O ator aparece uma vez por sequência ("Agente principal" com anel, subagente com ponto dourado), a hora HH:MM só quando o minuto muda, e a duração só de chamada com 2 s ou mais. Texto longo sai com reticências e `title` completo; a lista rolável é focável (`tabindex`, região com nome). Linhas novas entram com um deslize curto (só se chegarem poucas de uma vez e depois da primeira carga).
- **Nomes de ferramenta** (`friendly.ts`): nativas em português curto ("Read" → "Leitura", "Bash" → "Terminal", "Grep" → "Busca no código"); MCP vira "Servidor · ferramenta" (`mcp__Claude_Browser__computer` → "Navegador · computer", `mcp__ccd_turn__update_plan` → "Ccd turn · update plan"), com tradução só para três servidores conhecidos (Navegador, Chrome, Computador) e prefixo `plugin_` removido; skill é "Skill · nome"; nome desconhecido volta como veio. O tooltip da cena usa o mesmo nome em "Situação".
- **Privacidade:** nada novo na tela. O feed mostra o mesmo `target` e `detail` de antes (já sanitizados pelo hook e vazios no modo estrito); os nomes de ferramenta eram exibidos antes e continuam sendo só o nome, nunca argumentos.
- **Acessibilidade:** foco dourado visível em tudo, contraste medido contra um fundo de painel pessimista, `#1f2a48` (texto fraco `#8e99b4` com 5,0:1, texto secundário `#a9b4cc` com 6,8:1, dourado, verde e vermelho acima de 7,4:1), `prefers-reduced-motion` desliga o brilho pulsante, o deslize e as transições (o brilho fica estático), alternativa para `forced-colors`.
- **Testes:** `tests/hud-visual.test.ts` (nomes de ferramenta, resumo, ordem da lista, pareamento do feed, ator e hora, privacidade) e `tests/hud.test.ts` ajustado ao novo texto. `describeEvent` agora devolve também `icon`, `flag` e `state`, e o ator sem subagente é "Agente principal" (era "principal").
- **Desempenho:** medida rápida de 3 s, em janela de 1440 × 900 com a simulação e os painéis abertos: rAF a 162 por segundo, perto dos 165 Hz da tela. O FPS completo (`aceite:fps`) não foi refeito.

## HUD 3.1: revisão com ui-review (04/12/2026)

- **Como:** revisão na tela real (simulação em 1440 × 900, capturas de cada aba, feed, dicas e estado vazio) com as skills `ui-review` e design; 7 itens aprovados pelo usuário vendo as capturas de antes. Só `src/web/hud` e os testes.
- **Histórico:** o título da linha é a descrição da tarefa (sem descrição, o agente). Embaixo, `há Y · levou X · agente · projeto`: o tempo vem primeiro porque as reticências cortam o fim, e o "há 1 min" é o que mais importa. Sem duração não aparece "levou" (`historyLabels` em `format.ts`).
- **Feed:** uma linha por ação, sem cabeçalho de ator; o ator fica no fim da linha, discreto ("Principal" com anel, subagente com ponto dourado; leitor de tela ouve "Agente principal"). Linha de 24 px; cabem cerca do dobro de ações.
- **Dicas da cena:** grade de duas colunas com a mesma fonte, tudo em português ("Situação", "Tarefas: 1 em execução · 22 no total"); cometa com "Começou" e "Último evento"; lua com título "Tarefa de <agente>".
- **Barra lateral:** uma só barra de rolagem por aba (Skills e "Disponíveis" perderam a rolagem própria). As abas ganharam folga igual nas pontas (a regra `.hud-sidebar button { font: inherit }` vencia a da aba; agora `.sb-tabs .sb-tab`).
- **Etiquetas só quando informam:** "concluída" (Histórico) e "ativa" (Sessões) saíram da tela e ficaram no `aria-label`; erro e interrompida continuam em vermelho; a origem da skill só aparece se a lista misturar origens (sempre no `title`).
- **Estado vazio:** a frase "Aguardando atividade do Claude Code" fica só no centro; o feed vazio diz "As ações vão aparecer aqui." e a aba Sessões vazia "Nenhuma sessão ainda.".

## HUD 4: menu de bolinhas (04/12/2026)

- **Pedido do usuário:** no canto superior esquerdo só o nome "AgentOrbit"; clicando nele descem bolinhas meio transparentes (Agentes, Skills, Sessões, Histórico, Ajustes) e, clicando numa, a lista abre ao lado. Escolheu as 5 bolinhas e a tela livre quando nada está aberto.
- **Como ficou:** a barra lateral e as abas viraram um menu. Fechado, só a marca (o resumo "2 agentes trabalhando…" foi para a dica da marca e para leitor de tela). Aberto, 5 bolinhas de 44 px descem em cascata; o nome aparece ao lado enquanto não há painel e só ao passar o mouse ou focar quando há. O painel abre à direita das bolinhas, com título, botão de fechar e uma única rolagem; a bolinha ativa fica dourada; clicar na mesma fecha, noutra troca.
- **Skills** ganhou painel próprio (saiu de Agentes); "Disponíveis — nunca usados" continua em Agentes.
- **Esc:** com painel aberto fecha só o painel e devolve o foco à bolinha; sem painel segue para a cena (listener na janela em fase de captura, em `sidebar.ts`, sem mexer em `main.ts`).
- **Preferências:** `navOpen` e `panel` substituem `sidebarOpen` e `tab`; prefs antigas são ignoradas e o menu começa fechado. Em telas com menos de 900 px, painel e feed não ficam abertos juntos.
- **Removido:** a barra recolhida de 44 px, o chevron e as abas. Testes novos em `tests/hud-nav.test.ts` (com `tests/fake-dom.ts`, DOM falso para o ambiente `node`).
- **HUD 4.1 (05/12/2026), menu transparente:** a pedido do usuário ("faz transparente em vez de azul"), a marca, as bolinhas, os nomes ao lado delas e o painel perderam o fundo azul-marinho: vidro claro (`--clear`, branco a 3,5 %, borda branca a 20 %, desfoque de 10 px) com sombra de texto leve para a leitura sobre a cena. O dourado continua no ícone e na bolinha ativa. Sem `backdrop-filter` ou com `prefers-reduced-transparency`, volta o fundo sólido. Logo depois o usuário pediu o mesmo para todo o HUD: os tokens `--glass*` de `hud.css` viraram o mesmo vidro claro, então feed, dicas da cena, barra de controles, indicador "Ao vivo" e as mensagens do centro ("Aguardando atividade…", "Pausado") também ficaram transparentes. O azul-marinho sobra só no fundo sólido de reserva (`--panel-solid`) e nos rótulos da cena.

## Descrições de agentes e skills (05/12/2026)

- **Pedido do usuário:** ao clicar num agente ou numa skill, o HUD mostra uma descrição da função dela. Isso muda a decisão antiga de ler só nome e modelo ("nunca a descrição"): agora o servidor também lê o campo `description` do frontmatter. O corpo do arquivo continua nunca sendo lido.
- **Leitura:** os mesmos primeiros 4 KB de `~/.claude/agents/*.md` e `~/.claude/skills/<pasta>/SKILL.md`, só chaves no início da linha dentro do bloco `---` (`parseFrontmatter`, em `core/catalog.ts`). Aceita valor numa linha, entre aspas simples ou duplas (nas duplas, `\n`, `\"` e `\uXXXX`, comuns em agentes), bloco `>` ou `|` (também `>-` e `|+`) e texto em várias linhas indentadas. Texto fora do bloco é ignorado.
- **Saneamento (`cleanDescription`):** usa o `cleanText` do hook (controles viram espaço, espaços e quebras são juntados, query de URL e padrões de segredo são mascarados) e tira caracteres invisíveis (zero-width e bidirecionais). Máximo de 400 caracteres, com "…" no corte; vazio vira null.
- **Só em memória, sem migração:** o banco continua na v5 e nada da descrição vai para ele (um teste confere os bytes do `.db` e do WAL). Os textos ficam em mapas nome → texto por banco (`WeakMap` em `catalog.ts`), trocados por inteiro a cada releitura de 15 s. `catalogViews`, `skillViews` e `agentViews` leem desses mapas: o planeta que já rodou ganha a descrição do catálogo pelo nome, também nas mensagens `event`. Agente embutido (Explore), de plugin ou de projeto, e skill só usada (plugin, projeto ou removida da pasta) ficam com null.
- **Quando muda:** mudar só a descrição conta como mudança em `syncCatalog` e `syncSkills`, então a mensagem `catalog` ou `skills` sai de novo. Para os planetas que existem sai também um `update` com os `agents` mudados e `tasks` vazio, para o `AgentView.description` no cliente não ficar velho. Sem mudança, nada é reenviado.
- **Protocolo 4:** `description: string | null` em `AgentView`, `CatalogEntry` e `SkillView`; os comentários que diziam "nunca a descrição" foram trocados. `readSkillsDir` e `syncSkills` passam a usar `SkillDef` (`{ name, description? }`) em vez de só nomes.
- **Simulação:** a pasta real continua não sendo lida e o catálogo continua vazio. Os 10 agentes e as 8 skills simulados têm descrições fictícias em português ("Simulação: planeja tarefas grandes em passos menores.") em `simulate.ts` (`SIM_AGENT_DESCRIPTIONS`, `SIM_SKILL_DESCRIPTIONS`), carregadas pelo `createServer` ao subir em modo simulação. `sim-plugin:lint` fica sem descrição de propósito, como uma skill de plugin de verdade, para a tela poder testar o estado vazio.
- **Privacidade:** é texto que o próprio usuário escreveu nos arquivos de configuração dele e só vai ao navegador local (127.0.0.1); não entra em banco, spool, log nem evento do hook. Risco residual: o texto pode citar um caminho, que a sanitização não mascara.
- **Testes:** `tests/descriptions.test.ts` (leitura, saneamento, memória, snapshot, mensagens, simulação); `catalog.test.ts` e `skills.test.ts` ajustados; os dados de teste de HUD e store ganharam `description: null` e `protocol: 4`.
- **No HUD (05/12/2026):** clicar num agente (planeta ou "Disponíveis") ou numa skill abre logo abaixo da linha um bloco com a descrição; clicar de novo fecha, só um aberto por painel, e o aberto continua aberto quando a lista se atualiza (guardado pelo nome). O clique continua voando até o planeta ou a skill. Sem descrição: "Sem descrição. Adicione description: no arquivo do agente." (agente de `~/.claude/agents`), "Sem descrição (skill de plugin ou de projeto)." (skill não instalada) ou "Sem descrição.". A dica da cena ganhou a linha "Função", cortada em 120 caracteres e só quando há descrição. Testes em `tests/hud-descriptions.test.ts`.
