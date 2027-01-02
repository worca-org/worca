import { nativeDialogAvailable, pickFolderNative } from '../../../src/core/folder-dialog.mjs';
import { listFolders } from '../../../src/core/fs-browse.mjs';
import { FS_OUTSIDE_ALLOWED } from '../../../src/core/fs-scope.mjs';
import { isSharedIdentity, profileNameOf, resolveIdentity } from '../../../src/core/identity.mjs';
import { isInContainer } from '../../../src/core/remote-access.mjs';
import { UI_HEALTH_NAME } from '../../../src/core/ui-instance.mjs';
import process from 'node:process';
import { badRequest, sendError } from '../http.mjs';

export function register(app, ctx) {
app.get('/api/fs/pick-folder', (req, res) => {
  res.json({ available: !ctx.REMOTE_MODE && nativeDialogAvailable() });
});
app.post('/api/fs/pick-folder', async (req, res) => {
  if (ctx.fsLimitedHere(req)) return res.json({ status: 'unsupported' });
  const purpose = typeof req.body?.purpose === 'string' ? req.body.purpose : undefined;
  const multiple = req.body?.multiple === true;
  res.json(await pickFolderNative({ purpose, multiple }));
});

app.get('/api/fs/dirs', async (req, res) => {
  try {
    const roots = ctx.fsLimitedHere(req) ? await ctx.fsAllowedRoots() : null;
    res.json(await listFolders(typeof req.query.path === 'string' ? req.query.path : '', { roots }));
  } catch (err) {
    if (err && err.code === 'BAD_REQUEST') return badRequest(res, err.message);
    if (err && err.code === FS_OUTSIDE_ALLOWED) return res.status(403).json({ error: err.message, code: FS_OUTSIDE_ALLOWED });
    sendError(res, err);
  }
});
const startedAtIso = () => ctx.uiControl.startedAt || null;

app.get('/api/health', (req, res) => {
  if (ctx.REMOTE_MODE && !isInContainer(req)) return res.json({ name: UI_HEALTH_NAME, version: ctx.PKG_VERSION });
  const addr = req.socket && req.socket.localPort;
  res.json({
    name: UI_HEALTH_NAME,
    version: ctx.PKG_VERSION,
    pid: process.pid,
    host: ctx.HOST,
    port: addr || ctx.PORT,
    startedAt: startedAtIso(),
  });
});

app.get('/api/whoami', (req, res) => {
  const who = resolveIdentity(req);
  if (who.source === 'local') return res.json({ name: null, source: 'local', shared: false });
  const profileName = who.source === 'access' ? profileNameOf(req) : null;
  res.json({ ...who, shared: isSharedIdentity(who.source), ...(profileName ? { profileName } : {}) });
});

app.post('/api/shutdown', (req, res) => {
  if (!ctx.uiControl.token || typeof ctx.uiControl.onShutdown !== 'function') {
    return res.status(503).json({ error: 'shutdown is only available on a server started with `worca ui`' });
  }
  if (!ctx.bearerMatches(req.headers.authorization, ctx.uiControl.token)) {
    return res.status(401).json({ error: 'shutdown requires the bearer token from the instance file' });
  }
  res.status(202).json({ ok: true, pid: process.pid });
  setImmediate(() => ctx.uiControl.onShutdown('request'));
});
}
