// ui/server/team-errors.mjs — team metrics, team policy and project sync: a refusal's status and words.
import { listProjects } from '../../src/core/projects.mjs';
import { PROJECT_KEY_RE as TM_PROJECT_KEY_RE } from '../../src/core/metrics/read.mjs';
import { remoteInfo, isSafeBranchName, scrubGitTail, RUN_TIMEOUT_MS } from '../../src/core/git-sync.mjs';
import { projectSyncBlock, effectiveSyncSettings, projectSyncEvents } from '../../src/core/project-sync.mjs';
import { badRequest, sendMapped } from '../routes/http.mjs';

export function createTeamErrors(ctx) {
// ---- Team metrics (team-metrics-design.md §4.6–§4.10) ----------------------------------
function metricsErrorStatus(code) {
  if (typeof code === 'string' && code.startsWith('GITHUB_')) return 502;
  switch (code) {
    case 'BAD_REQUEST': case 'NO_ORIGIN': return 400;
    case 'DELEGATE_INVALID': return 409;                 // a configuration state, not a malformed request
    case 'NOT_FOUND': case 'NOT_ENABLED': return 404;
    case 'PUSH_REJECTED': case 'FETCH_FAILED': case 'REMOTE_UNREACHABLE': case 'PUSH_RETRIES_EXHAUSTED': return 502;
    case 'LOCK_TIMEOUT': return 503;
    case 'GIT_MISSING': return 409;
    case 'REPO_REQUIRED': return 400;
    default: return 500;
  }
}
function sendMetricsError(res, err) {
  const code = (err && err.code) || 'INTERNAL';
  sendMapped(res, err, metricsErrorStatus(code), {
    code,
    ...(err && err.stderr ? { stderr: scrubGitTail(err.stderr) } : {}),
    ...(err && err.hint ? { hint: err.hint } : {}),
  });
}
async function tmProject(req, res) {
  if (!TM_PROJECT_KEY_RE.test(req.params.key)) { badRequest(res, 'invalid project key'); return null; }
  const p = (await listProjects()).find((x) => x.key === req.params.key);
  if (!p) { res.status(404).json({ error: 'project not found', code: 'NOT_FOUND' }); return null; }
  return p;
}

// ---------------------------------------------------------------------------
// Team policy (team-policy design §11): scopes/statuses, the effective document for one
// scope, publish, notes for the New pipeline form, enable / follow, workspace routing.
// ---------------------------------------------------------------------------
const POLICY_ERROR_STATUS = {
  BAD_REQUEST: 400, NOT_FOUND: 404, NO_ORIGIN: 400, DELEGATE_INVALID: 400, NOT_HOME: 409, NOT_ENABLED: 409,
  REMOTE_UNREACHABLE: 502, FETCH_FAILED: 502, WORKTREE_FAILED: 500, COMMIT_FAILED: 500,
  PUSH_REJECTED: 409, PUSH_RETRIES_EXHAUSTED: 409, GIT_MISSING: 409, REPO_REQUIRED: 400,
};
function sendPolicyError(res, err) {
  const code = (err && err.code) || 'INTERNAL';
  sendMapped(res, err, POLICY_ERROR_STATUS[code] || (String(code).startsWith('GITHUB_') ? 502 : 500), {
    code,
    ...(err && err.stderr ? { stderr: scrubGitTail(err.stderr) } : {}),
    ...(err && err.hint ? { hint: err.hint } : {}),
    ...(err && Array.isArray(err.warnings) ? { warnings: err.warnings } : {}),
  });
}

// ── Sync before run (#527) ───────────────────────────────────────────────────
/** A status read for a base sync never touches (e.g. "plus+branch"): 200 with state 'unknown', so
 *  the pill reads Unknown for THAT base and the browser logs no failed request. No git runs with it. */
async function unsyncableBlock(dir, projectKey, base) {
  const s = effectiveSyncSettings(projectKey);
  const info = await remoteInfo(dir, s.remote);
  return { base, remote: info.ok ? info.name : null, ...(info.ok ? { remoteLabel: info.label } : {}),
    state: 'unknown', reason: 'not-a-branch', settings: { beforeRun: s.beforeRun, onDiverged: s.onDiverged } };
}
async function syncProjectAction(res, p, body) {
  // A remote NAME from settings only — the body can never name a remote or a URL.
  if (Object.hasOwn(body, 'remote') || Object.hasOwn(body, 'url')) return badRequest(res, 'sync never takes a remote or URL from the request; configure sync.remote');
  const mode = ctx.syncMode(body.mode || 'ff');
  if (!mode) return badRequest(res, 'mode must be "fetch" or "ff"');
  const base = typeof body.base === 'string' && body.base ? body.base : null;
  if (base && !isSafeBranchName(base)) return badRequest(res, 'base is not a branch name');
  // A registered project whose folder is gone: never run git in a dead cwd.
  if (p.exists === false) return badRequest(res, `project path is missing: ${p.path}`);
  // A person clicked Sync: the long bound (a SIGKILLed fetch can leave *.lock files behind).
  const sync = await projectSyncBlock({ dir: p.path, projectKey: p.key, base, mode, details: true, maxAgeMs: 0, timeoutMs: RUN_TIMEOUT_MS });
  res.json({ sync });     // 200 even when ff refused: sync.ff = { ok:false, kind } drives the UI copy
  // After the answer. The WS frame can still overtake the HTTP response, so the UI does not rely
  // on this order: its own Sync action ignores frames while in flight.
  projectSyncEvents.emit('changed', { projectKey: p.key });
}

return { sendMetricsError, tmProject, sendPolicyError, unsyncableBlock, syncProjectAction };
}
