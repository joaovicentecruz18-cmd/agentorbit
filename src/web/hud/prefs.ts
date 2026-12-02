// Preferências locais da interface (localStorage). Ajustes que afetam a gravação
// (modo estrito, ociosidade) ficam no servidor: POST /api/config.
import type { QualityMode } from '../scene/quality.ts';

export type SidebarTab = 'agentes' | 'sessoes' | 'historico' | 'ajustes';
export const SIDEBAR_TABS: readonly SidebarTab[] = ['agentes', 'sessoes', 'historico', 'ajustes'];

export type Prefs = {
  quality: QualityMode;
  /** Nomes (rótulos) de planetas e luas na cena. */
  labels: boolean;
  sidebarOpen: boolean;
  tab: SidebarTab;
  feedOpen: boolean;
  /** Filtro de projeto (null = todos). */
  project: string | null;
};

export const DEFAULT_PREFS: Readonly<Prefs> = Object.freeze({
  quality: 'auto',
  labels: true,
  sidebarOpen: true,
  tab: 'agentes',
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
  if (typeof o.sidebarOpen === 'boolean') p.sidebarOpen = o.sidebarOpen;
  if (typeof o.feedOpen === 'boolean') p.feedOpen = o.feedOpen;
  if (SIDEBAR_TABS.includes(o.tab as SidebarTab)) p.tab = o.tab as SidebarTab;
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
