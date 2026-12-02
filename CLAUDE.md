# AgentOrbit

Observatório 3D em tempo real da atividade do Claude Code, como um sistema solar: buraco negro = agente principal, planetas = tipos de subagente, luas = tarefas em execução.

- A especificação completa está em `PROMPT.md`. Leia antes de qualquer trabalho e siga-a.
- Estado (02/12/2026): plano aprovado; etapa 1 (coleta + persistência) pronta. Próximo: install real só com autorização explícita do usuário, validar `docs/hooks-verificados.md` ("a validar") com eventos reais, e etapa 2 (servidor + stream) só depois de "segue".
- Decisões em `docs/decisoes.md`. Nunca tocar em `~/.claude/settings.json` sem autorização explícita, e só depois de mostrar o `install --dry-run`.
- Testes: `npm test` (Vitest) e `npm run typecheck`. CLI: `.\agentorbit.cmd install|uninstall|status|drain [--dry-run]`.
- Subagentes do projeto em `.claude/agents/` (verificador Haiku; backend, cena-3d, hud Sonnet). Se o tipo não carregar na sessão, use general-purpose com `model` e mande ler o `.md` do agente.
- Projeto independente: nunca colocar arquivos dele em outros projetos (ex.: a pasta do jogo NARVETH).
- Responder em português, de forma curta e direta.
