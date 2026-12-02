// Modo estrito: regra única usada pelo /ingest, pela drenagem do spool (servidor e CLI).
// Descarta `target` e `description` do evento. Só vale para eventos novos: o que já
// está gravado no banco não é reescrito quando o modo estrito é ligado depois.
export function applyStrict(body: unknown): unknown {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return body;
  const { target: _t, description: _d, ...rest } = body as Record<string, unknown>;
  return rest;
}
