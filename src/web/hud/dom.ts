// Helpers mínimos de DOM para o HUD. Todo texto entra por textContent (nunca innerHTML com dados).

type Child = Node | string | null | undefined | false;

export type Props = { cls?: string; text?: string; attrs?: Record<string, string>; title?: string };

/** Cria um elemento com classe, texto e atributos. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props.cls) el.className = props.cls;
  if (props.text !== undefined) el.textContent = props.text;
  if (props.title) el.title = props.title;
  if (props.attrs) for (const [k, v] of Object.entries(props.attrs)) el.setAttribute(k, v);
  for (const c of children) if (c) el.append(c);
  return el;
}

/** Troca os filhos preservando o foco do teclado (reencontra o elemento pelo data-key). */
export function replaceKeepFocus(container: HTMLElement, nodes: Node[]): void {
  const active = document.activeElement as HTMLElement | null;
  const key = active && container.contains(active) ? active.dataset.key : undefined;
  container.replaceChildren(...nodes);
  if (!key) return;
  for (const n of container.querySelectorAll<HTMLElement>('[data-key]')) {
    if (n.dataset.key === key) {
      n.focus({ preventScroll: true });
      break;
    }
  }
}

/** Corta o texto com reticências. */
export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Botão-interruptor acessível (role=switch). */
export function createSwitch(label: string, onToggle: (next: boolean) => void): { el: HTMLButtonElement; set(on: boolean): void } {
  const el = h('button', { cls: 'hud-switch', attrs: { type: 'button', role: 'switch', 'aria-checked': 'false', 'aria-label': label } }, h('span', { cls: 'knob' }));
  el.addEventListener('click', () => onToggle(el.getAttribute('aria-checked') !== 'true'));
  return { el, set: (on) => el.setAttribute('aria-checked', String(on)) };
}
