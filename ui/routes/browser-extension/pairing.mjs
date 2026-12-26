import { findPipelineRowById } from '../../../src/core/runs/run-rows.mjs';
import { bareWorkspaceKey } from '../../../src/core/runs/run-state.mjs';
import { matchRunningAction, pageOrigin } from '../../../src/core/extension-actions.mjs';
import { extensionInstallInfo } from '../../../src/core/extension-package.mjs';
import { badRequest } from '../http.mjs';

export function register(app, ctx) {
app.get('/api/extension/actions/match', (req, res) => {
  if (!req.worcaExtension) return res.status(403).json({ error: 'forbidden: this route is for the browser extension', code: 'extension-only' });
  const origin = pageOrigin(typeof req.query.origin === 'string' ? req.query.origin : '');
  if (!origin) return badRequest(res, 'origin must be an http(s) origin');
  const match = matchRunningAction(origin, ctx.actions.running(), (runId) => {
    const row = findPipelineRowById(runId);
    return row ? { title: row.title || null, projectKey: row.project_key || null, workspaceId: bareWorkspaceKey(row) || null } : null;
  });
  res.json({ match });
});

function closeExtensionSockets(ids) {
  if (!ids || !ids.length) return;
  const gone = new Set(ids);
  for (const ws of ctx.sockets) {
    if (ws.worcaExtension && gone.has(ws.worcaExtension.id)) { try { ws.close(4003, 'extension pairing ended'); } catch {} }
  }
}

function extensionUiCaller(req, res) {
  if (req.worcaExtensionRoute) { res.status(403).json({ error: 'answered in Worca, not by the extension', code: 'extension-route' }); return false; }
  if (!ctx.terminalSameOrigin(req)) { res.status(403).json({ error: 'forbidden: cross-origin request', code: 'extension-origin' }); return false; }
  if (ctx.agentMayBeCaller(req)) { res.status(403).json({ error: 'Browser extensions cannot be paired or revoked from inside the container while agent isolation is on. Open Worca through its published address.', code: 'extension-agent-blocked' }); return false; }
  return true;
}

app.get('/api/extension/hello', (req, res) => {
  if (!req.worcaExtensionRoute) return res.status(403).json({ error: 'for the browser extension', code: 'extension-origin' });
  res.set('Cache-Control', 'no-store').json({ worca: true });
});

app.post('/api/extension/pair', (req, res) => {
  if (!req.worcaExtensionRoute) return res.status(403).json({ error: 'pairing starts in the browser extension', code: 'extension-origin' });
  const body = req.body || {};
  const r = ctx.extensionPairing.request({ origin: req.worcaExtensionOrigin, name: body.name, browser: body.browser });
  for (const requestId of r.replacedRequestIds || []) ctx.broadcast({ type: 'extension-pairings-changed', requestId });
  if (!r.ok) return res.status(r.status).json({ error: r.error, code: r.code });
  ctx.broadcast({ type: 'extension-pair-request', request: r.public });
  res.status(201).json({ requestId: r.requestId, code: r.code, pollKey: r.pollKey, expiresAt: r.expiresAt });
});

app.get('/api/extension/pair/:requestId', (req, res) => {
  if (!req.worcaExtensionRoute) return res.status(403).json({ error: 'pairing starts in the browser extension', code: 'extension-origin' });
  const r = ctx.extensionPairing.poll(req.params.requestId, { origin: req.worcaExtensionOrigin, pollKey: req.headers['x-worca-pair-poll'] });
  res.set('Cache-Control', 'no-store').status(r.status).json(r.body);
});

app.post('/api/extension/pair/:requestId/:verdict', (req, res, next) => {
  if (req.params.verdict !== 'approve' && req.params.verdict !== 'deny') return next();
  if (!extensionUiCaller(req, res)) return;
  if (ctx.REMOTE_MODE) return res.status(409).json({ error: 'pairing is off while remote access is on', code: 'extension-remote-mode' });
  const r = ctx.extensionPairing.resolve(req.params.requestId, req.params.verdict);
  if (!r.ok) return res.status(r.status).json({ error: r.error, code: r.code });
  closeExtensionSockets(r.replaced);
  ctx.broadcast({ type: 'extension-pairings-changed', requestId: req.params.requestId });
  res.json({ ok: true, state: r.state, ...(r.entry ? { extension: r.entry } : {}) });
});

app.get('/api/extension/pairings', (req, res) => {
  if (!extensionUiCaller(req, res)) return;
  if (ctx.REMOTE_MODE) return res.json({ remoteMode: true, paired: [], pending: [] });
  res.json({ remoteMode: false, ...ctx.extensionPairing.list() });
});

app.get('/api/extension/install', (req, res) => {
  res.set('Cache-Control', 'no-store').json(extensionInstallInfo({ root: ctx.PROJECT_ROOT, remoteMode: ctx.REMOTE_MODE, repoUrl: ctx.APP_REPO_URL, releaseUrl: ctx.APP_INFO.releaseUrl }));
});

app.delete('/api/extension/pairings/:id', (req, res) => {
  if (!extensionUiCaller(req, res)) return;
  const gone = ctx.extensionPairing.revoke(req.params.id);
  if (!gone) return res.status(404).json({ error: 'no such paired extension' });
  closeExtensionSockets([gone.id]);
  ctx.broadcast({ type: 'extension-pairings-changed' });
  res.json({ ok: true, revoked: gone });
});

app.get('/api/extension/status', (req, res) => {
  if (!req.worcaExtension) return res.status(403).json({ error: 'extension token required', code: 'extension-route' });
  res.json({ paired: true, id: req.worcaExtension.id, name: req.worcaExtension.name, serverMock: ctx.serverMockMode(), version: ctx.PKG_VERSION });
});
}
