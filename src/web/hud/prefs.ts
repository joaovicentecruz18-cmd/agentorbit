// Preferências locais da interface (localStorage). Ajustes que afetam a gravação
// (modo estrito, ociosidade) ficam no servidor: POST /api/config.
import type { QualityMode } from '../scene/quality.ts';

/** Assuntos do menu lateral: cada um é uma bolinha que abre um painel ao lado. */
export type SidebarTab = 'agentes' | 'skills' | 'sessoes' | 'historico' | 'ajustes';
export const SIDEBAR_TABS: readonly SidebarTab[] = ['agentes', 'skills', 'sessoes', 'historico', 'ajustes'];

export type Prefs = {
  quality: QualityMode;
  /** Nomes (rótulos) de planetas e luas na cena. */
  labels: boolean;
  /** Bolinhas do menu visíveis (a marca "AgentOrbit" aberta). */
  navOpen: boolean;
  /** Painel aberto ao lado das bolinhas (null = só as bolinhas, ou tudo fechado). */
  panel: SidebarTab | null;
  feedOpen: boolean;
  /** Filtro de projeto (null = todos). */
  project: string | null;
};

export const DEFAULT_PREFS: Readonly<Prefs> = Object.freeze({
  quality: 'auto',
  labels: true,
  navOpen: false,
  panel: null,
  feedOpen: true,
  project: null,
});

const KEY = 'agentorbit:prefs:v1';
const QUALITY_MODES: readonly QualityMode[] = ['auto', 'alta', 'media', 'baixa'];

/** Valida campo a campo; lixo ou versão antiga caem no padrão. */
export function parsePrefs(raw: unknown): Prefs {
  const p: Prefs = { ...DEFAULT_PREFS };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return p;
  const o = raw as Record<string, unknown>;
  if (QUALITY_MODES.includes(o.quality as QualityMode)) p.quality = o.quality as QualityMode;
  if (typeof o.labels === 'boolean') p.labels = o.labels;
  // `sidebarOpen` e `tab` eram da barra lateral antiga: ficam de fora de propósito, para o menu começar fechado
  if (typeof o.navOpen === 'boolean') p.navOpen = o.navOpen;
  if (typeof o.feedOpen === 'boolean') p.feedOpen = o.feedOpen;
  if (SIDEBAR_TABS.includes(o.panel as SidebarTab)) p.panel = o.panel as SidebarTab;
  // painel sem menu aberto não existe
  if (!p.navOpen) p.panel = null;
  if (typeof o.project === 'string' && o.project.length > 0 && o.project.length <= 200) p.project = o.project;
  return p;
}

export function loadPrefs(storage: Pick<Storage, 'getItem'> | null = safeStorage()): Prefs {
  try {
    const raw = storage?.getItem(KEY);
    return parsePrefs(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function savePrefs(p: Prefs, storage: Pick<Storage, 'setItem'> | null = safeStorage()): void {
  try {
    storage?.setItem(KEY, JSON.stringify(p));
  } catch {
    // modo privado/cota cheia: segue sem persistir
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
