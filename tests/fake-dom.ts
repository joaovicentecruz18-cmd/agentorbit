// DOM mínimo para testar o HUD no ambiente `node` (o projeto não usa jsdom). Cobre só o que o HUD usa:
// atributos, classes, filhos, eventos com subida, foco (que respeita hidden/inert), consulta simples e a janela
// com a ordem de captura e subida do teclado. Sem tipos do DOM: o tsc dos testes não tem a lib `dom`.
import { vi } from 'vitest';

type Listener = { fn: (ev: FakeEvent) => void; capture: boolean };

export type FakeEvent = {
  type: string;
  target: FakeElement | null;
  key?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  defaultPrevented: boolean;
  stopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
};

let activeDoc: FakeDocument | null = null;

export class FakeText {
  parent: FakeElement | null = null;
  data: string;
  constructor(data: string) {
    this.data = data;
  }
  get textContent(): string {
    return this.data;
  }
}

type Child = FakeElement | FakeText;

/** Seletor simples (sem combinadores): tag, #id, .classe e [attr] ou [attr="valor"], em qualquer combinação. */
function matches(el: FakeElement, sel: string): boolean {
  const re = /([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/y;
  let pos = 0;
  while (pos < sel.length) {
    re.lastIndex = pos;
    const m = re.exec(sel);
    if (!m || (m[1] !== undefined && pos !== 0)) throw new Error(`seletor não suportado pelo DOM falso: ${sel}`);
    pos = re.lastIndex;
    if (m[1] !== undefined && el.tagName !== m[1].toUpperCase()) return false;
    if (m[2] !== undefined && el.getAttribute('id') !== m[2]) return false;
    if (m[3] !== undefined && !el.classList.contains(m[3])) return false;
    if (m[4] !== undefined) {
      const v = el.getAttribute(m[4]);
      const want = m[5] ?? m[6] ?? m[7];
      if (v === null || (want !== undefined && v !== want)) return false;
    }
  }
  return true;
}

export class FakeElement {
  parent: FakeElement | null = null;
  children: Child[] = [];
  readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Listener[]>();
  /** Valor de select/option (propriedade, não atributo). */
  value = '';
  disabled = false;
  readonly tagName: string;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  // atributos e propriedades que o HUD usa
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  get className(): string {
    return this.getAttribute('class') ?? '';
  }
  set className(v: string) {
    this.setAttribute('class', v);
  }
  get title(): string {
    return this.getAttribute('title') ?? '';
  }
  set title(v: string) {
    this.setAttribute('title', v);
  }
  get hidden(): boolean {
    return this.hasAttribute('hidden');
  }
  set hidden(v: boolean) {
    if (v) this.setAttribute('hidden', '');
    else this.removeAttribute('hidden');
  }
  get tabIndex(): number {
    return Number(this.getAttribute('tabindex') ?? -1);
  }
  set tabIndex(v: number) {
    this.setAttribute('tabindex', String(v));
  }
  get dataset(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of this.attrs) {
      if (k.startsWith('data-')) out[k.slice(5).replace(/-(\w)/g, (_m, c: string) => c.toUpperCase())] = v;
    }
    return out;
  }
  readonly classList = {
    contains: (c: string): boolean => this.className.split(/\s+/).includes(c),
    add: (c: string): void => {
      if (!this.classList.contains(c)) this.className = `${this.className} ${c}`.trim();
    },
    remove: (c: string): void => {
      this.className = this.className.split(/\s+/).filter((x) => x && x !== c).join(' ');
    },
    toggle: (c: string, force?: boolean): boolean => {
      const on = force ?? !this.classList.contains(c);
      if (on) this.classList.add(c);
      else this.classList.remove(c);
      return on;
    },
  };

  // árvore
  private adopt(n: Child | string): Child {
    const node = typeof n === 'string' ? new FakeText(n) : n;
    node.parent?.removeChild(node);
    node.parent = this;
    return node;
  }
  append(...nodes: Array<Child | string>): void {
    for (const n of nodes) this.children.push(this.adopt(n));
  }
  replaceChildren(...nodes: Array<Child | string>): void {
    for (const c of this.children) c.parent = null;
    this.children = [];
    this.append(...nodes);
  }
  insertBefore(n: Child, ref: Child | null): void {
    const node = this.adopt(n);
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(node);
    else this.children.splice(i, 0, node);
  }
  removeChild(n: Child): void {
    this.children = this.children.filter((c) => c !== n);
    n.parent = null;
  }
  remove(): void {
    this.parent?.removeChild(this);
  }
  get textContent(): string {
    return this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this.replaceChildren(...(v === '' ? [] : [v]));
  }
  contains(n: Child | null): boolean {
    for (let cur: Child | FakeElement | null = n; cur; cur = cur.parent) if (cur === this) return true;
    return false;
  }
  closest(sel: string): FakeElement | null {
    for (let cur: FakeElement | null = this; cur; cur = cur.parent) if (matches(cur, sel)) return cur;
    return null;
  }
  querySelectorAll(sel: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (e: FakeElement): void => {
      for (const c of e.children) {
        if (c instanceof FakeElement) {
          if (matches(c, sel)) out.push(c);
          walk(c);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): FakeElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }

  // eventos
  addEventListener(type: string, fn: (ev: FakeEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = opts === true || (typeof opts === 'object' && opts.capture === true);
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), { fn, capture }]);
  }
  removeEventListener(type: string, fn: (ev: FakeEvent) => void): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((l) => l.fn !== fn));
  }
  /** Dispara no alvo e sobe até a raiz, como um evento de interface (respeita stopPropagation). */
  dispatch(type: string, init: Partial<FakeEvent> = {}): FakeEvent {
    const ev = makeEvent(type, this, init);
    for (let cur: FakeElement | null = this; cur && !ev.stopped; cur = cur.parent) {
      for (const l of cur.listeners.get(type) ?? []) l.fn(ev);
    }
    return ev;
  }
  click(): FakeEvent {
    if (this.disabled || this.isDisabledByAncestor()) throw new Error('clique em elemento fora de uso (hidden ou inert)');
    return this.dispatch('click');
  }
  /** Fora da tela para o foco e para o clique: ele ou um ancestral está com hidden ou inert. */
  isDisabledByAncestor(): boolean {
    for (let cur: FakeElement | null = this; cur; cur = cur.parent) if (cur.hidden || cur.hasAttribute('inert')) return true;
    return false;
  }
  focus(): void {
    if (this.isDisabledByAncestor() || !activeDoc) return;
    activeDoc.focused = this;
  }
}

function makeEvent(type: string, target: FakeElement | null, init: Partial<FakeEvent> = {}): FakeEvent {
  const ev: FakeEvent = {
    type,
    target,
    defaultPrevented: false,
    stopped: false,
    preventDefault() {
      ev.defaultPrevented = true;
    },
    stopPropagation() {
      ev.stopped = true;
    },
    ...init,
  };
  return ev;
}

export class FakeDocument {
  body = new FakeElement('body');
  documentElement = new FakeElement('html');
  hidden = false;
  focused: FakeElement | null = null;
  createElement(tag: string): FakeElement {
    return new FakeElement(tag);
  }
  createElementNS(_ns: string, tag: string): FakeElement {
    return new FakeElement(tag);
  }
  createTextNode(t: string): FakeText {
    return new FakeText(t);
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  /** Como o navegador: um foco que ficou escondido ou fora do documento volta para o body. */
  get activeElement(): FakeElement {
    const f = this.focused;
    return f && f.isDisabledByAncestor() ? this.body : (f ?? this.body);
  }
}

export class FakeWindow {
  readonly listeners: Array<Listener & { type: string }> = [];
  /** Escuta de tecla na fase de subida (faz o papel do handler do main.ts). */
  addEventListener(type: string, fn: (ev: FakeEvent) => void, opts?: boolean | { capture?: boolean }): void {
    this.listeners.push({ type, fn, capture: opts === true || (typeof opts === 'object' && opts.capture === true) });
  }
  removeEventListener(type: string, fn: (ev: FakeEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = opts === true || (typeof opts === 'object' && opts.capture === true);
    const i = this.listeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === capture);
    if (i >= 0) this.listeners.splice(i, 1);
  }
  /** Tecla como no navegador: captura da janela primeiro; se ninguém interrompeu, a subida até a janela. */
  press(key: string, target: FakeElement | null = null, mods: Partial<FakeEvent> = {}): FakeEvent {
    const ev = makeEvent('keydown', target, { key, ...mods });
    for (const phase of [true, false]) {
      for (const l of [...this.listeners]) {
        if (ev.stopped) return ev;
        if (l.type === 'keydown' && l.capture === phase) l.fn(ev);
      }
    }
    return ev;
  }
}

export type FakeDomHandle = {
  doc: FakeDocument;
  win: FakeWindow;
  /** Muda a consulta `(max-width: 899px)` e avisa quem escuta. */
  setNarrow(v: boolean): void;
  restore(): void;
};

/** Instala document, window e matchMedia falsos como globais do teste. */
export function installFakeDom(opts: { narrow?: boolean } = {}): FakeDomHandle {
  const doc = new FakeDocument();
  const win = new FakeWindow();
  activeDoc = doc;
  let narrow = opts.narrow ?? false;
  const mqListeners: Array<() => void> = [];
  const matchMedia = (_q: string) => ({
    get matches() {
      return narrow;
    },
    addEventListener: (_t: string, fn: () => void) => void mqListeners.push(fn),
    removeEventListener: (_t: string, fn: () => void) => {
      const i = mqListeners.indexOf(fn);
      if (i >= 0) mqListeners.splice(i, 1);
    },
  });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  vi.stubGlobal('matchMedia', matchMedia);
  return {
    doc,
    win,
    setNarrow(v) {
      narrow = v;
      for (const fn of [...mqListeners]) fn();
    },
    restore() {
      activeDoc = null;
      vi.unstubAllGlobals();
    },
  };
}
