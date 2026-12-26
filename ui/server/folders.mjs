import path from 'node:path';
import { worcaHome } from '../../src/core/projects.mjs';
import { defaultRoot, getProjectsRoot, projectsRootSource } from '../../src/core/settings.mjs';
import { realRoots, realOrNull, checkInside, insideRoots, outsideAllowedMessage, FS_OUTSIDE_ALLOWED } from '../../src/core/fs-scope.mjs';

export function createFolders(ctx) {
// Why: The host guard also lets in pages of every other allowed host: without
// this check any of them could read or push team notes.
function teamOriginOk(req, res) {
  const site = req.headers['sec-fetch-site'];
  if (!ctx.terminalSameOrigin(req) || (site && site !== 'same-origin' && site !== 'none')) {
    res.status(403).json({ error: 'Team memory only answers pages served by this Worca.', code: 'CROSS_ORIGIN' });
    return false;
  }
  if (!ctx.agentMayBeCaller(req)) return true;
  res.status(403).json({ error: 'Team memory cannot be changed from inside the container while agent isolation is on. Open Worca through its published address.', code: 'TEAM_AGENT_BLOCKED' });
  return false;
}

const fsLimitedHere = (req = null) => ctx.REMOTE_MODE && !ctx.terminalEnabledHere(req) && !ctx.actionsEnabledHere(req);
const FS_BROAD_WARNED = new Set();
async function fsAllowedRoots() {
  let home = null;
  try { home = worcaHome(); } catch {}
  const onSkip = (c, r) => {
    if (FS_BROAD_WARNED.has(r)) return;
    FS_BROAD_WARNED.add(r);
    console.warn(`[worca-ui] folder browser: ${r} (from ${c}) is too broad to browse on a hosted Worca; skipped. Set WORCA_PROJECTS_ROOT to a deeper folder.`);
  };
  if (projectsRootSource() !== 'default') return realRoots([getProjectsRoot(), home], { onSkip });
  const today = await realRoots([defaultRoot(), home], { onSkip });
  const own = home ? await realOrNull(home) : null;
  const extra = (await realRoots([getProjectsRoot()], { onSkip })).filter((r) => own && r === path.join(own, 'projects') && !insideRoots(r, today));
  return [...today, ...extra];
}
async function requireFsAllowed(req, res, paths) {
  if (!fsLimitedHere(req)) return true;
  const roots = await fsAllowedRoots();
  for (const p of paths) {
    if (!p) continue;
    if ((await checkInside(p, roots)).inside) continue;
    res.status(403).json({ error: outsideAllowedMessage(p), code: FS_OUTSIDE_ALLOWED });
    return false;
  }
  return true;
}

return { teamOriginOk, fsLimitedHere, fsAllowedRoots, requireFsAllowed };
}
