// Contrato do HUD: main.ts cria com createHud(opts) (src/web/hud/index.ts).
import type { ConfigPatch, ConfigResponse } from '../../shared/protocol.ts';
import type { HoverTarget, WorldApi } from '../scene/types.ts';
import type { Store } from '../state/store.ts';
import type { Prefs } from './prefs.ts';

/** O que o HUD usa do sistema orbital (cena). */
export interface SceneControls {
  /** Voo da câmera até o planeta do agente. */
  focusAgent(name: string): void;
  /** Hover na cena (planeta, lua, buraco negro ou nada). Devolve a função para cancelar. */
  onHover(cb: (target: HoverTarget | null, clientX: number, clientY: number) => void): () => void;
}

export type HudOptions = {
  /** Contêiner #hud (escondido inteiro pela tecla H via body.hud-hidden). */
  root: HTMLElement;
  store: Store;
  /** Só leitura: world.quality / qualityMode / fps para mostrar nos ajustes. */
  world: Pick<WorldApi, 'quality' | 'qualityMode' | 'fps'>;
  scene: SceneControls;
  /** Preferências atuais (cópia). */
  prefs: Prefs;
  /**
   * O HUD chama com as preferências novas quando o usuário muda algo
   * (qualidade, nomes, aba, painel aberto/fechado, filtro de projeto).
   * main.ts aplica (qualidade, rótulos, filtro no store) e salva no localStorage.
   */
  onPrefsChange(next: Prefs): void;
  /** POST /api/config (modo estrito, ociosidade). Rejeita com Error(mensagem em pt-BR). */
  postConfig(patch: ConfigPatch): Promise<ConfigResponse>;
};

export type Hud = {
  dispose(): void;
};
