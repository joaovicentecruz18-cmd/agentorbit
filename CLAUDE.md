# AgentOrbit

Observatório 3D em tempo real da atividade do Claude Code, como um sistema solar: buraco negro = agente principal, planetas = tipos de subagente, luas = tarefas em execução.

- A especificação completa está em `PROMPT.md`. Leia antes de qualquer trabalho e siga-a.
- Estado (02/12/2026): etapas 1 a 5 prontas (coleta, servidor, cena 3D, HUD, polimento + aceite); hooks instalados no `~/.claude/settings.json` com autorização do usuário. Relatório de aceite em `docs/aceite.md` (evidências em `docs/aceite/*.json`). Pendente: A/B com chamada de API (a CLI avulsa estava sem login) e backfill (opcional).
- Decisões em `docs/decisoes.md`. Nunca tocar em `~/.claude/settings.json` sem autorização explícita, e só depois de mostrar o `install --dry-run`.
- Testes: `npm test` (Vitest) e `npm run typecheck` (Node + `src/web/tsconfig.json`). Interface: `npm run build` gera `dist/` (o servidor só passa a servi-lo depois de reiniciar); `npm run dev` com `start --dev`. URL aceita `?q=alta|media|baixa|auto`, `?debug` (expõe `window.agentorbit`) e `?bench=60` (mede FPS em `window.__bench`). Aceite: `npm run aceite` (sem navegador) e `npm run aceite:fps|aceite:latencia|aceite:ab` (abrem o Chrome ou rodam `claude -p`; tudo em `AGENTORBIT_HOME` temporário). App no PC: `.\agentorbit.cmd app-install` compila `AgentOrbit.exe` (gitignored, de `app/launcher.cs`) e cria atalhos na Área de Trabalho e no Menu Iniciar; o comando `app` sobe o servidor se preciso, abre a janela `--app` do Chrome/Edge e desliga o servidor ao fechar. Ícone: `node scripts/icone.ts`. Atalho antigo: `AgentOrbit.bat`. CLI: `.\agentorbit.cmd install|uninstall|start|status|drain|app|app-install|app-uninstall` (`start --simulate [--profile carga]`, `--dev`, `--dry-run`). Servidor em http://127.0.0.1:4747; contrato em `src/shared/protocol.ts`.
- Subagentes do projeto em `.claude/agents/` (verificador Haiku; backend, cena-3d, hud Sonnet). Se o tipo não carregar na sessão, use general-purpose com `model` e mande ler o `.md` do agente.
- Projeto independente: nunca colocar arquivos dele em outros projetos (ex.: a pasta do jogo NARVETH).
- Responder em português, de forma curta e direta.
