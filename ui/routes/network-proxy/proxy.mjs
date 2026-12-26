import { upstreamEnv } from '../../../src/core/proxy-credentials.mjs';
import { PROXY_AGENT_TEXT } from '../../../src/core/proxy-host.mjs';
import process from 'node:process';

export function register(app, ctx) {
const proxyStatusPayload = async () => ctx.proxyHost.status();

function refuseProxyAgent(req, res) {
  if (!ctx.agentMayBeCaller(req)) return false;
  res.status(403).json({ error: PROXY_AGENT_TEXT, code: 'PROXY_AGENT_BLOCKED' });
  return true;
}

function refuseNonJson(req, res) {
  if (req.is('application/json')) return false;
  res.status(415).json({ error: 'proxy: send the body as application/json', code: 'JSON_REQUIRED' });
  return true;
}
const owns = (o, k) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);

app.get('/api/proxy/status', async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await proxyStatusPayload());
});
app.get('/api/proxy/detect', async (req, res) => {
  if (refuseProxyAgent(req, res)) return;
  const side = ctx.proxyHost.sidecar();
  if (side) { res.set('Cache-Control', 'no-store').json(await side.detect()); return; }
  // Why: After the proxy swap process.env names Worca's own proxy, so detection needs the start values.
  res.set('Cache-Control', 'no-store').json(await ctx.detectSystemProxyImpl({ env: upstreamEnv(ctx.egressNow()?.sourceEnv ?? process.env) }));
});

app.post('/api/proxy/login', async (req, res) => {
  if (refuseProxyAgent(req, res)) return;
  const body = req.body || {};
  const login = { domain: body.domain, user: body.user, password: typeof body.password === 'string' ? body.password : '' };
  // Why: Cleared so that nothing later in this request can log or keep the typed password.
  body.password = undefined;
  // Why: An error message can hold the home path, so only its code goes out.
  try {
    const r = await ctx.proxyHost.login(login);
    res.status(r.status).json(r.body);
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ error: `the login could not be saved (${err && typeof err.code === 'string' ? err.code : 'error'})` });
  } finally { login.password = undefined; }
});

app.post('/api/proxy/logout', async (req, res) => {
  if (refuseProxyAgent(req, res)) return;
  try {
    const r = await ctx.proxyHost.logout();
    res.status(r.status).json(r.body);
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ error: `the login could not be deleted (${err && typeof err.code === 'string' ? err.code : 'error'})` });
  }
});

app.post('/api/proxy/test', async (req, res) => {
  if (refuseProxyAgent(req, res) || refuseNonJson(req, res)) return;
  const body = req.body || {};
  const r = await ctx.proxyHost.test(owns(body, 'networkProxy') ? body.networkProxy : undefined,
    { record: true, ...(owns(body, 'login') ? { login: body.login } : {}) });
  res.status(r.status).json(r.body);
});

app.put('/api/proxy/settings', async (req, res) => {
  if (refuseProxyAgent(req, res) || refuseNonJson(req, res)) return;
  if (!owns(req.body, 'networkProxy')) return res.status(400).json({ error: 'networkProxy is required (null clears it)', field: 'networkProxy' });
  try {
    const r = await ctx.proxyHost.saveSettings(req.body.networkProxy);
    if (r.refused) return res.status(r.refused.status).json(r.refused.body);
    ctx.emitChanged('settings-changed');
    res.json(r);
  } catch (err) {
    res.status(400).json({ error: err && err.message ? err.message : String(err), field: 'networkProxy' });
  }
});
}
