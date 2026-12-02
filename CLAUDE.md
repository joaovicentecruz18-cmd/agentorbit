# AgentOrbit

Observatório 3D em tempo real da atividade do Claude Code, como um sistema solar: buraco negro = agente principal, planetas = tipos de subagente, luas = tarefas em execução.

- A especificação completa está em `PROMPT.md`. Leia antes de qualquer trabalho e siga-a.
- Estado (02/12/2026): etapas 1 (coleta + persistência), 2 (servidor + stream), 3 (cena 3D) e 4 (HUD) prontas; hooks instalados no `~/.claude/settings.json` com autorização do usuário. Próximo: etapa 5 (polimento + critérios de aceite) só depois de "segue".
- Decisões em `docs/decisoes.md`. Nunca tocar em `~/.claude/settings.json` sem autorização explícita, e só depois de mostrar o `install --dry-run`.
- Testes: `npm test` (Vitest) e `npm run typecheck` (Node + `src/web/tsconfig.json`). Interface: `npm run build` gera `dist/` (o servidor só passa a servi-lo depois de reiniciar); `npm run dev` com `start --dev`. URL aceita `?q=alta|media|baixa|auto` e `?debug` (expõe `window.agentorbit`). CLI: `.\agentorbit.cmd install|uninstall|start|status|drain` (`start --simulate [--profile carga]`, `--dev`, `--dry-run`). Servidor em http://127.0.0.1:4747; contrato em `src/shared/protocol.ts`.
- Subagentes do projeto em `.claude/agents/` (verificador Haiku; backend, cena-3d, hud Sonnet). Se o tipo não carregar na sessão, use general-purpose com `model` e mande ler o `.md` do agente.
- Projeto independente: nunca colocar arquivos dele em outros projetos (ex.: a pasta do jogo NARVETH).
- Responder em português, de forma curta e direta.
