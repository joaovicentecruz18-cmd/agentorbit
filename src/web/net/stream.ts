// Conexão WebSocket com o servidor, com reconexão automática (backoff).
import type { ClientMessage, ServerMessage } from '../../shared/protocol.ts';
import type { Store } from '../state/store.ts';

const BACKOFF_MS = [500, 1000, 2000, 4000, 8000];

export type StreamHandle = {
  send(msg: ClientMessage): void;
  close(): void;
};

export function connectStream(store: Store, url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/stream`): StreamHandle {
  let ws: WebSocket | null = null;
  let attempt = 0;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const open = (): void => {
    if (closed) return;
    ws = new WebSocket(url);
    ws.onmessage = (ev) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(ev.data)) as ServerMessage;
      } catch {
        return;
      }
      if (msg.type === 'hello') attempt = 0;
      store.apply(msg);
    };
    ws.onclose = () => {
      ws = null;
      if (closed) return;
      store.setConnection('reconnecting');
      const wait = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)] as number;
      attempt++;
      timer = setTimeout(open, wait);
    };
    ws.onerror = () => ws?.close();
  };

  // Aba voltou a ficar visível com a conexão caída: tenta já, sem esperar o backoff.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !ws && !closed) {
      clearTimeout(timer);
      open();
    }
  });

  open();
  return {
    send(msg) {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    },
    close() {
      closed = true;
      clearTimeout(timer);
      ws?.close();
    },
  };
}
