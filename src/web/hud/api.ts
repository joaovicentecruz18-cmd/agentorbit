// Chamadas HTTP do HUD ao servidor local.
import type { ConfigPatch, ConfigResponse } from '../../shared/protocol.ts';

/** POST /api/config. O cabeçalho X-AgentOrbit força preflight: outra página não consegue chamar. */
export async function postConfig(patch: ConfigPatch): Promise<ConfigResponse> {
  let res: Response;
  try {
    res = await fetch('/api/config', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-agentorbit': '1' },
      body: JSON.stringify(patch),
    });
  } catch {
    throw new Error('Servidor indisponível. Tente de novo quando reconectar.');
  }
  if (!res.ok) {
    let msg = `O servidor recusou o ajuste (${res.status}).`;
    try {
      const body = (await res.json()) as { error?: unknown };
      if (typeof body.error === 'string') msg = `O servidor recusou o ajuste: ${body.error}.`;
    } catch {
      // corpo sem JSON: fica a mensagem genérica
    }
    throw new Error(msg);
  }
  return (await res.json()) as ConfigResponse;
}
