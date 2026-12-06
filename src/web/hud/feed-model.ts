// Modelo do feed: junta o começo e o fim da mesma chamada e marca onde a hora muda.
// Puro (sem DOM): testado em tests/hud-visual.test.ts. Nada é inventado: só esconde linhas
// redundantes e calcula quais rótulos mostrar.
import type { FeedEvent } from '../../shared/protocol.ts';

/** Quantos começos sem fim guardar ao procurar o par de um fim (o feed só mostra algumas dezenas). */
const PENDING_LIMIT = 40;

const callKey = (e: FeedEvent): string => `${e.sessionId}|${e.agent ?? ''}|${e.tool ?? ''}`;

/** Campos que, quando os dois lados os trazem, precisam ser iguais (o fim nem sempre repete tudo). */
const sameWhenKnown = (a: string | null, b: string | null): boolean => a === null || b === null || a === b;

/**
 * Começos de chamada (`tool_start`) que já têm o fim (`tool_end` ou `tool_error`) logo adiante:
 * o fim aparece sozinho, com o ícone de pronto ou de erro, e o começo sai da lista.
 * O par é a chamada mais recente, sem fim, da mesma sessão, do mesmo ator e da mesma ferramenta
 * (e do mesmo alvo, skill e tarefa, quando os dois trazem). Começo sem fim continua visível.
 * Recebe os eventos do mais novo para o mais antigo (como `feedRows`) e devolve os `uid` a esconder.
 */
export function hiddenStarts(newestFirst: readonly FeedEvent[]): Set<string> {
  const hidden = new Set<string>();
  const pending: FeedEvent[] = [];
  for (let i = newestFirst.length - 1; i >= 0; i--) {
    const e = newestFirst[i] as FeedEvent;
    if (e.kind === 'tool_start') {
      pending.push(e);
      if (pending.length > PENDING_LIMIT) pending.shift();
    } else if (e.kind === 'tool_end' || e.kind === 'tool_error') {
      const key = callKey(e);
      for (let j = pending.length - 1; j >= 0; j--) {
        const s = pending[j] as FeedEvent;
        if (callKey(s) !== key) continue;
        if (!sameWhenKnown(s.target, e.target) || !sameWhenKnown(s.skill, e.skill) || !sameWhenKnown(s.taskId, e.taskId)) continue;
        hidden.add(s.uid);
        pending.splice(j, 1);
        break;
      }
    }
  }
  return hidden;
}

export type FeedMark = {
  /** Mostra a hora: na primeira linha e sempre que o minuto muda em relação à linha de cima. */
  showTime: boolean;
};

/**
 * Marcas por linha (mais nova primeiro): a hora só aparece quando o minuto muda. O ator não entra
 * aqui: cada linha traz o seu, discreto, e não há linha de cabeçalho por ator.
 */
export function feedMarks(newestFirst: readonly FeedEvent[]): FeedMark[] {
  return newestFirst.map((e, i) => {
    const prev = i > 0 ? (newestFirst[i - 1] as FeedEvent) : null;
    return { showTime: prev === null || Math.floor(prev.ts / 60_000) !== Math.floor(e.ts / 60_000) };
  });
}
