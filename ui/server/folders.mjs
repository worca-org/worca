// ui/server/folders.mjs — which folders of this machine a request may name.
import path from 'node:path';
import { worcaHome } from '../../src/core/projects.mjs';
import { defaultRoot, getProjectsRoot, projectsRootSource } from '../../src/core/settings.mjs';
import { realRoots, realOrNull, checkInside, insideRoots, outsideAllowedMessage, FS_OUTSIDE_ALLOWED } from '../../src/core/fs-scope.mjs';

export function createFolders(ctx) {
/** These routes push notes off the machine or rewrite them: a browser page must be served by THIS Worca —
 *  isLocalRequest checks the hostname, never the port, and a body-less POST needs no CORS preflight (decision E8).
 *  A possible agent is refused too, as on the Update routes: seeding is the person's consent (E3). */
function teamOriginOk(req, res) {
  // An <img> or a link from another page sends no Origin, but a browser marks it with Sec-Fetch-Site (another localhost
  // port is `same-site`): the seed preview GET fetches and follows, so it must not be triggered that way either.
  const site = req.headers['sec-fetch-site'];
  if (!ctx.terminalSameOrigin(req) || (site && site !== 'same-origin' && site !== 'none')) {
    res.status(403).json({ error: 'Team memory only answers pages served by this Worca.', code: 'CROSS_ORIGIN' });
    return false;
  }
  if (!ctx.agentMayBeCaller(req)) return true;
  res.status(403).json({ error: 'Team memory cannot be changed from inside the container while agent isolation is on. Open Worca through its published address.', code: 'TEAM_AGENT_BLOCKED' });
  return false;
}

// ---------------------------------------------------------------------------
// Filesystem browsing for the add-project folder selector. Hybrid picker:
// POST /api/fs/pick-folder opens the native OS dialog (the server runs on the
// user's machine); when it reports `unsupported` the UI falls back to an
// in-app modal fed by GET /api/fs/dirs. Localhost-only like every route here
// (global isLocalRequest middleware).
//
// Hosted (remote mode) with the terminal and actions off, a signed-in person may
// browse, add and install into Worca's own folders only: the projects root and the
// Worca home (<base>/.worca-cc, the data dir), hidden folders below them excluded
// (src/core/fs-scope.mjs). Registered projects do NOT widen this: an entry added before
// the limit existed (even `/`) must not re-open the disk, and hosted projects are cloned
// under the projects root. WORCA_DATA_DIR itself is not a root either: on a single-volume
// host it also holds HOME with Claude Code's login. WORCA_TERMINAL_REMOTE=1 or
// WORCA_ACTIONS_REMOTE=1 already grant more than a listing, so either lifts the limit.
const fsLimitedHere = (req = null) => ctx.REMOTE_MODE && !ctx.terminalEnabledHere(req) && !ctx.actionsEnabledHere(req);
const FS_BROAD_WARNED = new Set();
/** Worca's own folders as real paths: the projects root and the Worca home. While no projects root is configured
 *  (the default <worcaHome>/projects, U6) the roots are TODAY's — the OS home (it WAS the default root; S50 keeps the
 *  hosted Folder-add limit at today's rule) with the Worca home folded into it when it lies there, so the Worca home's
 *  runs/, store/ and settings stay a hidden folder — plus the default projects folder itself once it exists (New and
 *  Clone fill it; fs-scope insideRoots accepts any containing root, so its projects are not "hidden"). A broad one is
 *  skipped (logged once). */
async function fsAllowedRoots() {
  let home = null;
  try { home = worcaHome(); } catch { /* no resolvable home (node:test without WORCA_HOME) */ }
  const onSkip = (c, r) => {
    if (FS_BROAD_WARNED.has(r)) return;
    FS_BROAD_WARNED.add(r);
    console.warn(`[worca-ui] folder browser: ${r} (from ${c}) is too broad to browse on a hosted Worca; skipped. Set WORCA_PROJECTS_ROOT to a deeper folder.`);
  };
  if (projectsRootSource() !== 'default') return realRoots([getProjectsRoot(), home], { onSkip });
  const today = await realRoots([defaultRoot(), home], { onSkip });
  // The folder itself only: a link at <worcaHome>/projects (to store/, or ~/.ssh) must not make its target a root.
  const own = home ? await realOrNull(home) : null;
  const extra = (await realRoots([getProjectsRoot()], { onSkip })).filter((r) => own && r === path.join(own, 'projects') && !insideRoots(r, today));
  return [...today, ...extra];
}
/** True when every path may be used here; otherwise answers 403 FS_OUTSIDE_ALLOWED and returns false. */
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
