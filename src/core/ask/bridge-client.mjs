// src/core/ask/bridge-client.mjs
// The chat child's way back to the Worca server: the command, tab, proxy and security tools whose live state is in the
// server post each call to a loopback address with this turn's token. The address rides mcpServers.env (not secret), the
// token the spawn's own env (it never touches disk).

/**
 * The bridge this turn was handed, or null: no address, one that is not this machine's loopback, or no token.
 * @param {{ env?: Record<string, string>, cfgVar: string, tokenVar: string, header: string, fetchImpl?: typeof fetch }} o
 *   `cfgVar` holds `{"url": …}` and may carry more fields for its own tools; `header` carries the token.
 * @returns {{ cfg: object, call: (op: string, body?: object) => Promise<any> } | null}
 */
export function loopbackBridge({ env = process.env, cfgVar, tokenVar, header, fetchImpl = globalThis.fetch }) {
  let cfg = null;
  try { cfg = JSON.parse(env[cfgVar] || 'null'); } catch { cfg = null; }
  const token = typeof env[tokenVar] === 'string' ? env[tokenVar] : '';
  // The token goes to this machine only, whatever the address says.
  if (!cfg || typeof cfg.url !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+\//.test(cfg.url) || !token) return null;
  return {
    cfg,
    call: async (op, body = {}) => {
      const res = await fetchImpl(cfg.url, { method: 'POST',
        headers: { 'content-type': 'application/json', [header]: token },
        body: JSON.stringify({ ...body, op }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `worca answered HTTP ${res.status}`);
      return j.result;
    },
  };
}
