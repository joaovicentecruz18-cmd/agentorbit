// Textos amigáveis do HUD (pt-BR): nomes de ferramenta e resumo em linguagem natural.
// Puro (sem DOM): testado em tests/hud-visual.test.ts. Só trabalha com nomes já sanitizados pelo hook.

/** Ferramentas nativas do Claude Code, em português curto (substantivos: o ícone mostra o estado). */
const BUILTIN_TOOL: Record<string, string> = {
  Read: 'Leitura',
  Edit: 'Edição',
  MultiEdit: 'Edição',
  Write: 'Escrita',
  NotebookEdit: 'Notebook',
  NotebookRead: 'Notebook',
  Bash: 'Terminal',
  BashOutput: 'Saída do terminal',
  KillShell: 'Terminal',
  KillBash: 'Terminal',
  Grep: 'Busca no código',
  Glob: 'Busca de arquivos',
  LS: 'Listagem de pasta',
  WebFetch: 'Página web',
  WebSearch: 'Pesquisa na web',
  Task: 'Subagente',
  Agent: 'Subagente',
  TodoWrite: 'Lista de tarefas',
  ExitPlanMode: 'Plano',
  AskUserQuestion: 'Pergunta',
};

/** Servidores MCP conhecidos (chave sem maiúsculas, com "_" no lugar de "-" e espaços). */
const MCP_SERVER: Record<string, string> = {
  claude_browser: 'Navegador',
  claude_in_chrome: 'Chrome',
  computer_use: 'Computador',
};

const normalizeKey = (s: string): string => s.toLowerCase().replace(/[-\s]+/g, '_');

/** "ccd_turn" → "Ccd turn". Só separadores viram espaço; o resto fica como veio. */
function humanize(s: string): string {
  const t = s.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t === '' ? s : t.charAt(0).toUpperCase() + t.slice(1);
}

/** "update_plan" → "update plan"; "getPageText" → "get page text". */
function humanizeTool(s: string): string {
  const t = s
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return t === '' ? s : t;
}

/** "mcp__servidor__ferramenta" → partes; null se não for uma ferramenta MCP. */
export function parseMcpTool(tool: string): { server: string; name: string } | null {
  const m = /^mcp__(.+?)__(.+)$/.exec(tool);
  return m ? { server: m[1] as string, name: m[2] as string } : null;
}

/** Nome do servidor MCP para exibir: conhecido, sem prefixo de plugin e sem repetição. */
export function mcpServerLabel(server: string): string {
  const known = MCP_SERVER[normalizeKey(server)];
  if (known) return known;
  let s = server;
  if (/^plugin_/i.test(s)) {
    const parts = s.slice('plugin_'.length).split('_');
    // plugin_github_github → github
    if (parts.length >= 2 && parts[0]?.toLowerCase() === parts[1]?.toLowerCase()) parts.splice(1, 1);
    s = parts.join('_');
  }
  s = s.replace(/^claude[_-]/i, '');
  return humanize(s);
}

/**
 * Nome de ferramenta para pessoas. Nativas em português curto ("Read" → "Leitura"), MCP como
 * "Servidor · ferramenta" ("mcp__Claude_Browser__computer" → "Navegador · computer"),
 * skills como "Skill · nome". Nunca inventa: nome desconhecido volta como veio.
 */
export function toolLabel(tool: string | null | undefined, skill?: string | null): string {
  if (!tool) return 'Ferramenta';
  if (tool === 'Skill') return skill ? `Skill · ${skill}` : 'Skill';
  const mcp = parseMcpTool(tool);
  if (mcp) return `${mcpServerLabel(mcp.server)} · ${humanizeTool(mcp.name)}`;
  return BUILTIN_TOOL[tool] ?? tool;
}

/** "1 agente" / "2 agentes". */
export function pluralize(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export type SummaryCounts = {
  /** Planetas com tarefa em execução (ativos ou com várias tarefas). */
  working: number;
  /** Alguma sessão com evento recente (o agente principal está trabalhando). */
  mainActive: boolean;
  /** Sessões abertas (as mesmas dos cometas). */
  open: number;
};

/** Resumo da marca do menu (dica e leitor de tela): "2 agentes trabalhando · 3 sessões abertas" ou "Tudo calmo". */
export function summaryText(c: SummaryCounts): string {
  const open = c.open > 0 ? pluralize(c.open, 'sessão aberta', 'sessões abertas') : '';
  let head: string;
  if (c.working > 0) head = `${c.working} ${c.working === 1 ? 'agente trabalhando' : 'agentes trabalhando'}`;
  else if (c.mainActive) head = 'Claude trabalhando';
  else head = 'Tudo calmo';
  return open ? `${head} · ${open}` : head;
}
