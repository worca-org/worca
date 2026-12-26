export function loopbackBridge({ env = process.env, cfgVar, tokenVar, header, fetchImpl = globalThis.fetch }) {
  let cfg = null;
  try { cfg = JSON.parse(env[cfgVar] || 'null'); } catch { cfg = null; }
  const token = typeof env[tokenVar] === 'string' ? env[tokenVar] : '';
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
