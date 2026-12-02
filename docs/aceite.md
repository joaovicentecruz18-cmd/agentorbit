# Relatório de aceite — etapa 5

Data: 02/12/2026. Critérios de `PROMPT.md` §7. Cada linha tem um script reproduzível e a evidência bruta em `docs/aceite/*.json`.

**Máquina:** Windows 11 Pro (26200), AMD Ryzen 7 5800X, NVIDIA GeForce RTX 3060 (driver 32.0.16.1742), monitor 2560×1440 a 164 Hz, Node 24.16.0, Chrome 158, Claude Code 2.1.334.

## Resumo

| Critério | Resultado | Evidência | Situação |
|---|---|---|---|
| 60 FPS em alta com 10 planetas e 30 luas | **164,8 FPS** médios; 1% mais lento **160,5 FPS**; p99 do quadro **6,2 ms**; 0 quadros acima de 20 ms em 60 s (9.891 quadros, 2560×1440) | `fps.json` | OK |
| Latência evento → tela < 1 s | **p50 24 ms, p95 46 ms** (hook → servidor p95 33 ms; servidor → quadro desenhado p95 17 ms), 81/81 eventos | `latencia.json` | OK |
| Hook sem atraso perceptível: tempo do script | p95 **160 ms** com servidor no ar, **150 ms** desligado, **458 ms** com servidor travado; sempre saída 0 e nada no stdout/stderr | `hook.json` | OK |
| Hook sem atraso perceptível: A/B de sessão | com hooks, **+29 a +126 ms** no tempo da sessão fora da API e **+79 a +244 ms** no tempo total (4 rodadas, 29 sessões por grupo); 3 das 4 rodadas dentro do limite de 200 ms. Sem chamada de API: veja as observações | `ab-sessao*.json` | Parcial |
| Servidor fora do ar → spool, sem perda nem duplicata | 60/60 eventos no banco depois de drenar, 60 linhas = 60 uids; drenar de novo aplica 0 (60 duplicatas ignoradas) | `hook.json` | OK |
| `uninstall` byte a byte, mesmo após `install` repetido | SHA-256 igual ao original e ao backup em 9 cenários (`install` ×3, `uninstall` ×2) | `uninstall.json` | OK |
| Privacidade | 41 canários em 23 payloads, 4 cenários (no ar, spool, estrito no ar, estrito no spool): 0 ocorrências por SQL (57 colunas, 5 tabelas) e por varredura de bytes (.db/-wal/-shm e spool). Banco e spool reais: 0 problemas | `privacidade.json` | OK |
| Persistência após reinício | snapshot idêntico depois de 2 reinícios (planetas, contadores, histórico, sessões); 21 → 21 eventos | `persistencia.json` | OK |
| Hook nunca imprime nem sai ≠ 0 | 29 entradas inválidas ou ambientes estranhos: saída 0, 0 bytes de saída, ≤ 192 ms (stdin nunca fechado: sai sozinho em 1,6 s) | `robustez-hook.json` | OK |

## Como reproduzir

```powershell
npm run build
```

```powershell
npm run aceite
```

```powershell
npm run aceite:fps
```

```powershell
npm run aceite:latencia
```

```powershell
npm run aceite:ab
```

Todos rodam num `AGENTORBIT_HOME` temporário e em portas livres. O banco real, o `config.json` real e o `~/.claude/settings.json` não são tocados; a única leitura do `~/.agentorbit` real é a auditoria de privacidade, que só conta (nunca grava nem imprime valores).

## Detalhes

### FPS (`scripts/aceite/navegador.ts fps`)

O script sobe o servidor em modo simulação com o perfil `carga` e abre o Chrome em tela cheia (perfil temporário, controlado pelo DevTools Protocol) em `?q=alta&bench=60`. O modo `?bench` (`src/web/bench.ts`) espera a cena ter ao menos 10 planetas e 27 luas em execução, aquece 5 s e mede os intervalos entre quadros por 60 s.

- Durante toda a medição: 10 planetas e de 27 a 31 luas; 102 draw calls e 94 mil triângulos por quadro; qualidade fixa em alta.
- O FPS fica preso aos 164 Hz do monitor (vsync). Folga da GPU: o quadro mais lento levou 7,7 ms, e a CPU gasta 1,4 ms por quadro em média (p99 3,4 ms).
- Renderer: ANGLE sobre Direct3D 11.

### Latência (`navegador.ts latencia`)

O script sobe um servidor normal (sem simulação) num diretório temporário e abre o Chrome em janela. Depois chama o **hook real** 81 vezes, a cada ~250 ms, como numa sessão. A sequência tem SessionStart e prompt, ferramentas do agente principal e três subagentes; cada subagente cria um planeta novo. O servidor mede com o próprio protocolo: o `ts` gravado pelo hook, o recebimento no servidor e a confirmação (`ack`) que o navegador manda depois do primeiro quadro que desenhou o evento.

- Primeiro quadro em 2,4 s depois de abrir o navegador. Isso inclui compilar os shaders.
- A primeira execução de todas mediu **p95 14,6 s**. Naquela versão os eventos começavam assim que o WebSocket conectava, antes de a página desenhar o primeiro quadro. Os eventos ficaram esperando esse quadro. Causa provável: a abertura e a compilação a frio do Chrome; não foi reproduzida nas execuções seguintes (p95 35–46 ms). Agora o script espera o primeiro quadro e reporta a partida à parte.
- O processo do hook leva p95 190 ms do spawn à saída (inclui a partida do Node). O Claude Code roda o hook em modo async, então esse tempo não entra na sessão; o `ts` é gravado assim que o hook começa.

### Hook (`scripts/aceite/hook.ts`, `robustez-hook.ts`)

| Cenário (60 execuções) | p50 | p95 | máx |
|---|---|---|---|
| Servidor no ar | 135 ms | 160 ms | 167 ms |
| Servidor desligado (vai para o spool) | 134 ms | 150 ms | 151 ms |
| Servidor travado (aceita a conexão e não responde) | 438 ms | 458 ms | 502 ms |

Quase todo o tempo é a partida do Node (~90–120 ms nesta máquina). No servidor travado, o hook espera os 300 ms do timeout e grava no spool.

### A/B de sessão (`scripts/aceite/ab-sessao.ts`)

Cada rodada tem 8 sessões alternadas de `claude -p --model haiku` em cada grupo (a rodada 4, 5):

- **A**, com os hooks do `settings.json`: `AGENTORBIT_HOME` temporário apontando para uma porta sem servidor, então os eventos vão para o spool.
- **B**, sem hooks: `--settings {"disableAllHooks":true}`.

Medianas de cada rodada, com hooks (A) e sem hooks (B):

| Rodada | Fora da API A / B | Diferença | Tempo total A / B | Diferença | Limite de 200 ms |
|---|---|---|---|---|---|
| 1 (`ab-sessao.json`) | 338,5 / 300,5 ms | +38 ms | 1.591,5 / 1.490 ms | +101,5 ms | dentro |
| 2 (`ab-sessao-rodada2.json`) | 1.067,5 / 941,5 ms | +126 ms | 3.637,5 / 3.394 ms | +243,5 ms | **acima** no tempo total |
| 3 (`ab-sessao-rodada3.json`) | 1.053 / 962,5 ms | +90,5 ms | 3.510,5 / 3.365,5 ms | +145 ms | dentro |
| 4 (`ab-sessao-rodada4.json`, rodada pelo usuário no próprio terminal) | 229 / 200 ms | +29 ms | 1.307 / 1.228 ms | +79 ms | dentro |

Nas 29 sessões com hooks, SessionStart, prompt e SessionEnd chegaram ao spool; nas 29 sem hooks, o spool ficou vazio.

- **Cobertura parcial.** A única CLI na máquina é a do app desktop, e ela respondeu "Not logged in" nas quatro rodadas, inclusive rodando no terminal do usuário (`auth status`: `loggedIn: false`). A sessão abre, recebe o prompt e encerra, mas não chama a API nem a ferramenta. Por isso o A/B mede a partida e a saída com hooks, não uma volta completa com ferramenta. O custo por ferramenta aparece no critério de latência (mesmo hook, mesmo processo).
- **A diferença varia com a carga da máquina.** Nas rodadas 2 e 3 a máquina estava mais lenta: o grupo sem hooks levou 3,4 s contra 1,2–1,5 s nas rodadas 1 e 4. A maior parte da diferença no tempo total vem da saída: o Claude Code espera o hook do `SessionEnd` terminar, e esse tempo é a partida de um processo Node, que fica mais lenta com a máquina carregada. Durante a sessão, os hooks rodam em modo async.
- O A/B confirmou que o `SessionEnd` chega com o servidor fora do ar e vai para o spool.

### Uninstall (`scripts/aceite/uninstall.ts`)

A CLI rodou com `--settings` temporário em 9 cenários. Nenhum toca o arquivo real.

- Conteúdo do usuário em três formatos: 4 espaços com CRLF e sem quebra final; tabs com BOM; 2 espaços.
- Arquivo ausente, arquivo vazio e arquivo só com espaços.
- `{}`.
- `"PostToolUse": []` e `"hooks": {}` vazios do usuário. Esses dois foram um achado desta etapa: o `uninstall` regravava o JSON sem os contêineres vazios. Agora a busca do backup os ignora (`withoutEmptyHooks`) e o arquivo volta byte a byte.

### Privacidade (`scripts/aceite/privacidade.ts`)

Os canários foram colocados em todos os campos proibidos:

- prompt e título de sessão;
- `content`, `old_string`, `new_string` e `command`;
- saída das ferramentas e transcript;
- URL com `?token=`;
- descrição com quebra de linha e segredos `sk-…`, `ghp_…` e `Bearer …`;
- caminho absoluto fora do projeto.

Os payloads passaram pelo hook real. Um controle positivo prova que a varredura acha um canário plantado em texto, em UTF-16 e dentro do SQLite. O que **é** gravado confere com a allowlist: caminho relativo, `…/arquivo` para o que está fora do projeto, só o host das URLs e só o nome da pasta do projeto. No modo estrito não sobra nenhum alvo nem descrição.

### Persistência (`scripts/aceite/persistencia.ts`)

21 eventos passaram pelo hook real: 3 planetas, 4 tarefas (uma com erro e uma em execução, mais um subagente retomado) e 2 sessões. O snapshot ficou idêntico depois de 2 reinícios, sem contar `serverTime` e `eventsPerMin`.

## Limitações conhecidas

- **A/B sem chamada de API:** é preciso o login da CLI (veja acima). Para repetir com uma volta completa: rode `claude.exe auth login` num PowerShell comum, confira `auth status` (`loggedIn: true`) e rode `npm run aceite:ab` (ou `--claude <caminho do claude.exe>`).
- **Custo do `SessionEnd` na saída:** de +80 a +240 ms no tempo total de cada sessão, conforme a carga da máquina. Acontece uma vez, ao encerrar.
- **Subagente retomado fora de ordem:** se o `SubagentStop` da retomada chegar antes do `SubagentStart` dela, a lua fica em execução até o fim da sessão ou até a varredura de tarefas paradas (60 min).
- **Descrições:** a descrição curta de `Agent`/`Bash` é escrita pelo Claude e pode citar um caminho absoluto. O modo estrito a remove.
- **Backfill** (opcional no `PROMPT.md`) não foi implementado.
