# AgentOrbit

Observatório 3D, em tempo real, da atividade do Claude Code, desenhado como um sistema solar:

- **buraco negro** = o agente principal (o brilho do disco acompanha os eventos por minuto);
- **planetas** = tipos de subagente (`Explore`, `general-purpose`, os seus `.claude/agents/*`…): o tamanho vem do modelo (Haiku, Sonnet, Opus) e o visual (rochoso, gasoso, gelado, vulcânico, cores, anéis) é gerado a partir do nome do tipo, sempre igual para o mesmo tipo; planeta ocioso fica translúcido;
- **luas** = tarefas em execução; ao terminar, a lua espirala até o disco de acreção (erro: vermelha).

Tudo roda na sua máquina: hooks do Claude Code → servidor local em `127.0.0.1` → SQLite em `~/.agentorbit` → navegador.

## Requisitos

- Windows 10/11, macOS ou Linux com **Node.js 24** ou mais novo (o Node roda o TypeScript direto e já traz `node:sqlite`).
- Navegador com WebGL 2 (Chrome, Edge ou Firefox recentes).
- Claude Code com suporte a hooks.

## Instalação

```powershell
cd caminho\para\agentorbit
npm install
npm run build
```

`npm run build` gera a interface em `dist/`. Repita depois de atualizar o código da interface e reinicie o servidor.

### Ligar os hooks no Claude Code

O `install` acrescenta os hooks do AgentOrbit ao `~/.claude/settings.json` sem mexer no resto do arquivo e guarda antes um backup byte a byte em `~/.agentorbit/backups`. Confira o diff antes de gravar:

```powershell
.\agentorbit.cmd install --dry-run
```

```powershell
.\agentorbit.cmd install
```

Os hooks valem para sessões **novas** do Claude Code. Rodar `install` de novo não duplica nada. Os hooks apontam para `hook\agentorbit-hook.mjs` desta pasta: se mover a pasta, rode `install` de novo.

### App no PC (Windows)

Uma vez só, na pasta do projeto:

```powershell
.\agentorbit.cmd app-install
```

Isso compila o `AgentOrbit.exe` (com o compilador do .NET Framework que já vem no Windows, sem instalar nada) e cria o atalho **AgentOrbit** na Área de Trabalho e no Menu Iniciar. Para fixar na barra de tarefas: botão direito no atalho do Menu Iniciar → *Fixar na barra de tarefas*. Use `--dry-run` para ver antes o que seria criado.

Ao abrir pelo atalho:

- se o servidor não estiver no ar, o app sobe o servidor, sem janela de console;
- abre uma janela própria do Chrome (ou do Edge), sem abas nem barra de endereço e com perfil separado do seu navegador (`%LOCALAPPDATA%\AgentOrbit\janela`);
- ao fechar a janela, o servidor desliga uns 10 s depois, a menos que outra aba ainda esteja conectada. Com o servidor parado os hooks guardam os eventos no spool, e eles aparecem na próxima abertura;
- se algo der errado (Node ausente, porta ocupada, interface não compilada), aparece um aviso. O registro fica em `~/.agentorbit/app.log` (só horários, porta e caminho do navegador).

Para o app abrir sozinho quando você entrar no Windows:

```powershell
.\agentorbit.cmd app-autostart on
```

Isso põe um atalho na pasta Inicializar do usuário (`shell:startup`), que aparece em Gerenciador de Tarefas → *Aplicativos de inicialização*. Para desligar: `.\agentorbit.cmd app-autostart off`.

O `AgentOrbit.exe` precisa ficar na pasta do projeto. Se mover a pasta, rode `app-install` de novo (ele também atualiza a abertura automática, se estiver ligada). Para tirar o app: `.\agentorbit.cmd app-uninstall` (apaga o .exe, os atalhos, inclusive o da inicialização, e o perfil da janela; os dados e os hooks continuam). Outro navegador: aponte `AGENTORBIT_BROWSER` para o executável.

### Abrir o observatório sem o app

Dê dois cliques em **`AgentOrbit.bat`**: ele sobe o servidor numa janela minimizada chamada "AgentOrbit" e abre `http://127.0.0.1:4747` no navegador padrão. Se o servidor já estiver no ar, só abre o navegador. Para parar, feche a janela "AgentOrbit".

Pelo terminal:

```powershell
.\agentorbit.cmd start
```

Sem o servidor no ar, nada se perde: o hook guarda os eventos em `~/.agentorbit/spool` e o servidor os grava quando subir (ou com `.\agentorbit.cmd drain`).

### Desinstalar

```powershell
.\agentorbit.cmd uninstall --dry-run
```

```powershell
.\agentorbit.cmd uninstall
```

Remove só os hooks do AgentOrbit. Se o arquivo não mudou desde o `install`, ele volta **byte a byte** ao backup. Se você editou o `settings.json` nesse meio-tempo, só os nossos hooks saem e o resto fica como está. Os dados em `~/.agentorbit` ficam até você apagar a pasta.

## Comandos

| Comando | O que faz |
|---|---|
| `install [--dry-run]` | instala os hooks (com backup) |
| `uninstall [--dry-run]` | remove os hooks e restaura o original |
| `start [--port n]` | sobe o servidor em `127.0.0.1` (padrão 4747) |
| `start --simulate [--profile carga]` | modo simulação (ver abaixo) |
| `status` | servidor, hooks, spool e eventos por minuto |
| `drain` | grava no banco o que estiver no spool |
| `app` | abre a janela do app (sobe o servidor se preciso e o desliga ao fechar) |
| `app-install [--dry-run]` | cria o `AgentOrbit.exe` e os atalhos (Windows) |
| `app-autostart on\|off [--dry-run]` | abre (ou não) o app ao entrar no Windows |
| `app-uninstall [--dry-run]` | remove o `.exe`, os atalhos e o perfil da janela |

`install`, `uninstall` e `status` aceitam `--settings <arquivo>` para usar outro `settings.json`.

## Usando a interface

- **Clique** num planeta (ou numa lua) para voar até ele; **duplo clique** ou **Esc** volta à visão geral; arraste para girar e use a roda para aproximar.
- **1–9** focam os planetas, **espaço** pausa, **H** esconde o HUD e **F** mostra o FPS. A barra embaixo, no centro, faz o mesmo com o mouse: afastar, aproximar, visão geral, pausar e tela cheia.
- **Cometas:** cada sessão aberta do Claude Code é um cometa numa órbita grande, fora do cinturão. Sessão ativa brilha mais e anda mais rápido. O cometa some quando a sessão termina ou fica 30 min sem eventos. Passe o mouse na cabeça para ver o projeto e há quanto tempo a sessão começou.
- **Poeira:** os anéis finos em volta do buraco negro são decoração, mas brilham mais com mais atividade, e cada planeta abre uma faixa vazia na sua órbita.
- **Cinturão externo:** os agentes instalados em `~/.claude/agents` que ainda não rodaram aparecem como planetas pequenos num cinturão além da última órbita, e na aba Agentes em "Disponíveis — nunca usados". Na primeira vez que um deles roda, ele sai do cinturão e ganha órbita própria. Agentes novos ou apagados na pasta aparecem ou somem em até 15 s. Agentes de projeto (`.claude/agents` dentro de um projeto) só aparecem quando rodam.
- **Arco de skills:** cada skill é um nó num arco vertical à direita do sistema, sempre no mesmo lugar (até 17 por faixa, até 5 faixas). Nó só com contorno = instalada e nunca usada; preenchido = já usada, mais forte quanto mais recente; itálico e mais pálido = veio de plugin ou projeto (fora de `~/.claude/skills`); vermelho por alguns segundos = erro. Quando uma skill é usada, o nó brilha e sai um feixe até o buraco negro (ou até o planeta do subagente que a usou). Clique no nó ou na aba Agentes, em "Skills", para voar até ele; o hover mostra usos, erros e último uso. Skills novas ou apagadas na pasta aparecem ou somem em até 15 s.
- Barra lateral: agentes, sessões e projetos (filtro por projeto), histórico das últimas tarefas e ajustes (qualidade gráfica, nomes na cena, modo estrito, tempo para ocioso).
- Feed à direita: os eventos ao vivo.
- Qualidade: **Automática** (padrão) baixa o nível se o FPS cair abaixo de 50 e volta quando sobra folga. Para fixar pela URL use `?q=alta`, `?q=media` ou `?q=baixa`.

## Privacidade

O AgentOrbit grava **metadados**, nunca conteúdo. Cada hook passa por uma lista de campos permitidos antes de gravar ou enviar.

**É gravado:** horário; sessão; nome do projeto (só o nome da pasta); tipo de evento; nome da ferramenta; caminho **relativo** do arquivo dentro do projeto; só o host de URLs acessadas (sem caminho nem query); tipo e modelo do subagente; nome da skill usada; duração; status (concluída, erro, interrompida); a descrição curta que o próprio Claude dá às chamadas `Agent`/`Bash` (até 80 caracteres, sem quebras de linha, com segredos mascarados).

**Da pasta `~/.claude/agents`** o servidor lê só o `name`, o `model` e a `description` do cabeçalho de cada arquivo (primeiros 4 KB); o resto do arquivo nunca é lido. **De `~/.claude/skills`** lê só o `name` e a `description` do `SKILL.md` de cada pasta. A descrição fica só na memória do servidor (para o HUD explicar a função de cada agente e skill) e nunca vai para o banco. No modo simulação nenhuma das duas pastas é lida.

**Skills:** quando o Claude usa uma skill, fica só o nome dela (`tool_input.skill`). Os argumentos (`args`) são texto livre e nunca são lidos. O nome da skill continua no modo estrito, como o tipo do subagente.

**Nunca é gravado:** prompts (de `UserPromptSubmit` só fica o fato de que houve um), código, conteúdo de arquivos, saídas de ferramentas, comandos completos, URLs com query, transcripts, mensagens dos subagentes, títulos de sessão, argumentos de skills.

A descrição passa por sanitização: quebras de linha removidas, texto truncado e padrões de segredo mascarados (`sk-…`, `ghp_…`, `Bearer …`, chaves longas). Como é texto escrito pelo Claude, ela ainda pode citar um caminho absoluto. Se isso incomoda, use o modo estrito.

**Modo estrito:** grava só o nome da ferramenta (sem caminhos nem descrições). Ligue na aba **Ajustes** ou em `~/.agentorbit/config.json`:

```json
{ "strict": true }
```

Vale para eventos novos, inclusive os que estiverem no spool.

**Rede:** o servidor escuta só em `127.0.0.1`, confere `Host` e `Origin` (o WebSocket recusa outras origens) e não envia nada para fora.

## Modo simulação

Só para desenvolvimento e testes de desempenho:

```powershell
.\agentorbit.cmd start --simulate --profile carga --port 4748
```

- Gera eventos fictícios (perfil `normal` ou `carga`: 10 planetas e cerca de 30 luas).
- Usa um banco separado (`~/.agentorbit/simulate.db`, recriado a cada início). O banco real nunca é tocado.
- A faixa laranja **SIMULAÇÃO** fica visível o tempo todo.
- Ajustes feitos na interface valem só na memória (não alteram o `config.json`).

## Solução de problemas

| Sintoma | O que fazer |
|---|---|
| "Aguardando atividade do Claude Code" e nada aparece | Rode `.\agentorbit.cmd status`. Os hooks precisam estar instalados e a sessão do Claude Code precisa ter começado **depois** do `install`. |
| `status` diz que o hook não foi encontrado | A pasta mudou de lugar: rode `install` de novo. |
| Eventos de quando o servidor estava parado não aparecem | Estão no spool; suba o servidor ou rode `drain`. |
| "A porta 4747 está ocupada por outro programa" | Use outra porta: `start --port 4800` e `{ "port": 4800 }` no `config.json` (o hook lê a porta de lá). No atalho: `AgentOrbit.bat 4800`. |
| A página abre em branco ou com aviso de interface ausente | Rode `npm run build` e reinicie o servidor. |
| "Este navegador não conseguiu iniciar o WebGL 2" | Ative a aceleração de hardware do navegador ou atualize o driver de vídeo. |
| FPS baixo | Deixe a qualidade em Automática ou use `?q=media` / `?q=baixa`. Abas em segundo plano ficam pausadas de propósito. |
| O atalho do app não abre nada ou mostra um aviso | Leia o aviso e o `~/.agentorbit/app.log`. Pelo terminal, `.\agentorbit.cmd app` mostra a mesma mensagem. |
| Quero remover tudo | `app-uninstall`, `uninstall` e depois apague `~/.agentorbit`. |

## Desenvolvimento

```powershell
npm test
npm run typecheck
npm run dev
```

`npm run dev` sobe o Vite em `http://127.0.0.1:5173`; use junto com `.\agentorbit.cmd start --dev`. Com `?debug` na URL a página expõe `window.agentorbit` no console.

### Critérios de aceite

Os scripts gravam a evidência em `docs/aceite/*.json`; o relatório está em [`docs/aceite.md`](docs/aceite.md).

```powershell
npm run aceite
```

Roda hook (tempo, spool sem perda nem duplicata, servidor travado), robustez, uninstall, persistência e privacidade, tudo num diretório temporário.

```powershell
npm run aceite:fps
```

```powershell
npm run aceite:latencia
```

```powershell
npm run aceite:ab
```

`aceite:fps` e `aceite:latencia` abrem o Chrome (tela cheia no FPS) e precisam da janela visível; rode `npm run build` antes. `aceite:ab` roda sessões curtas do `claude -p` com e sem hooks, com um diretório temporário no lugar do `~/.agentorbit`.

Decisões de projeto em [`docs/decisoes.md`](docs/decisoes.md); o que foi verificado nos payloads reais dos hooks em [`docs/hooks-verificados.md`](docs/hooks-verificados.md).
