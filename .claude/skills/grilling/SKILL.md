---
name: grilling
description: "Interroga o usuário sobre um plano ou ideia do AgentOrbit até não sobrar dúvida: uma pergunta por vez, com recomendação, apontando furos, contradições e decisões em aberto. Use quando ele pedir para ser questionado, sabatinado ou \"grelhado\", ou antes de começar uma mudança grande sem plano claro."
---

# Grilling (sabatina do plano)

Objetivo: chegar a um entendimento comum e completo do que vai ser feito, **antes** de escrever código. Durante a sabatina não edite nada no projeto.

1. **Prepare-se antes de perguntar:** leia o que o pedido toca (`PROMPT.md`, `docs/decisoes.md`, o `CLAUDE.md` e o código envolvido). Não pergunte o que o código ou os documentos já respondem; diga o que encontrou e siga.
2. **Uma pergunta por vez:** espere a resposta antes da próxima. Pergunta curta, concreta, com no máximo 3 opções quando couber.
3. **Sempre com recomendação:** junto da pergunta, diga a resposta que você daria e o porquê em uma linha. O usuário confirma, troca ou explica.
4. **Siga a árvore de decisões:** resolva primeiro o que as outras decisões dependem (objetivo e critério de pronto → escopo → dados → visual/UX → desempenho → testes). Não pule para detalhe enquanto a base estiver aberta.
5. **Cubra o que costuma ficar de fora:**
   - o que é "pronto" e como vamos conferir (teste, captura de tela, número de FPS);
   - casos de borda: zero agentes, centenas de eventos, sessão que nunca fecha, erro no meio, servidor fora do ar;
   - dados: de onde vem cada coisa mostrada; **zero dado fictício na visualização** (`--simulate` é só para desenvolvimento);
   - desempenho: custo por quadro na qualidade alta, média e baixa;
   - privacidade: nada de conteúdo de prompts, argumentos ou caminhos sensíveis gravado ou mostrado;
   - regras fixas: `~/.claude/settings.json` só com autorização e depois do `install --dry-run`; dependência nova só com a lista completa (nome, versão, motivo, licença) numa única pergunta;
   - o que **não** vai ser feito agora.
6. **Aperte o que estiver vago:** "melhorar", "mais bonito", "rápido" viram perguntas sobre o quê, quanto e como medir. Aponte quando uma resposta contradiz outra anterior ou uma decisão em `docs/decisoes.md`.
7. **Não ceda por educação:** se a ideia tem um risco real, diga qual é e proponha a alternativa. A decisão final é do usuário.
8. **Mantenha a conta:** a cada poucas respostas, resuma em 2–3 linhas o que já está decidido.
9. **Termine quando** não houver decisão em aberto que mude o trabalho, ou quando o usuário disser que chega. Entregue:
   - **Decidido:** lista curta;
   - **Em aberto:** o que ficou para depois e por quê;
   - **Riscos:** o que pode dar errado e como perceber cedo;
   - **Próximo passo:** a primeira tarefa concreta.

   Pergunte se deve registrar as decisões em `docs/decisoes.md` antes de começar a implementar.
