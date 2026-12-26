import { existsSync } from 'node:fs';
import { delimiter, dirname } from 'node:path';
import { membersOfRow, checkoutPathFor } from '../checkout.mjs';
import { checkoutRecordsFor } from '../runs/run-state.mjs';
import { actionBaseEnv } from '../actions/spawn.mjs';
import { pickBackendSecrets } from '../host-credentials.mjs';
import { withNoGitPath } from '../nogit-stub.mjs';
import { RUN_ROOT_REMOVE as FINISHED } from '../worktree.mjs';
import { workModeOfRow } from '../project-kind.mjs';
import { isNoProjectKey, noProjectWorkDir } from '../store.mjs';

export const LIVE_WARNING = 'This pipeline is still running and changing these files. Changes you make here are committed with the run when it ends.';

export function terminalTargets(row, { isLive = () => false, exists = existsSync } = {}) {
  const live = !!isLive(row.id);
  const finished = FINISHED.has(row.status) && !live;
  const recs = finished ? (checkoutRecordsFor(row)?.members || []) : [];
  const folder = workModeOfRow(row) === 'folder';
  const none = isNoProjectKey(row.project_key);
  const members = membersOfRow(row).map((m) => {
    const base = { projectKey: m.projectKey, projectName: m.projectName || m.projectKey, branch: m.br?.feature || null };
    if (folder || m.br?.workMode === 'folder') {
      const copy = m.br?.copyDir || null;
      // Why: A leftover copy can outlive Apply or Discard, and work typed in it would be lost.
      const useCopy = !!copy && exists(copy) && (m.br?.changes?.state === 'pending' || live);
      return { ...base, state: 'worktree', cwd: useCopy ? copy : (m.br?.realDir || m.projectDir) };
    }
    if (none) {
      let work = null;
      try { work = noProjectWorkDir(row.id); } catch { work = null; }
      return !finished && work && exists(work) ? { ...base, state: 'worktree', cwd: work }
        : { ...base, state: 'unavailable', cwd: null, reason: 'This run has no folder.' };
    }
    if (finished) {
      const rec = recs.find((r) => r.projectKey === m.projectKey);
      return rec ? { ...base, state: 'checkout', cwd: rec.worktreeDir, ...(rec.external ? { external: true } : {}) }
        : { ...base, state: 'needs-checkout', cwd: null };
    }
    let dir = null;
    // Why: Throws for an old run without a project folder; unguarded, the whole terminal list fails.
    try { dir = checkoutPathFor(row, m); } catch { dir = null; }
    if (!dir || !exists(dir)) return { ...base, state: 'unavailable', cwd: null, reason: 'This run has no folder yet.' };
    return { ...base, state: 'worktree', cwd: dir, ...(live ? { warning: LIVE_WARNING } : {}) };
  });
  return { runId: row.id, status: row.status, live, finished, workspace: row.target === 'workspace', members };
}

const envPart = (s) => String(s).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');

export function terminalEnv({ base = process.env, sessionId, mode, runId = null, member = null, projectKey = null, branch = null,
  cwd, workspace = false, actionSnaps = [], shellEnv = {}, agent = false }) {
  const env = withNoGitPath({ ...actionBaseEnv(base), ...(agent ? {} : pickBackendSecrets(base)), ...shellEnv,
    TERM: mode === 'pty' ? 'xterm-256color' : 'dumb', COLORTERM: 'truecolor',
    WORCA_TERMINAL: '1', WORCA_TERMINAL_SESSION: sessionId, WORCA_WORKTREE: cwd });
  delete env.PORT;
  if (mode !== 'pty' || agent) { env.PAGER = 'cat'; env.GIT_PAGER = 'cat'; }
  if (agent) { env.GIT_TERMINAL_PROMPT = '0'; env.WORCA_TERMINAL_NORC = '1'; }
  if (runId) env.WORCA_RUN_ID = runId;
  if (branch) env.WORCA_BRANCH = branch;
  if (projectKey) env.WORCA_PROJECT_KEY = projectKey;
  if (member) env.WORCA_MEMBER = member;
  if (isNoProjectKey(projectKey) && cwd) env.GIT_CEILING_DIRECTORIES = [dirname(cwd), env.GIT_CEILING_DIRECTORIES].filter(Boolean).join(delimiter);
  for (const s of actionSnaps) {
    const who = workspace && s.member ? envPart(s.member) : null;
    for (const [name, port] of Object.entries(s.ports || {})) {
      env[['WORCA_PORT', who, envPart(s.actionId), envPart(name)].filter(Boolean).join('_')] = String(port);
    }
    if (s.url) env[['WORCA_URL', who, envPart(s.actionId)].filter(Boolean).join('_')] = s.url;
  }
  return env;
}
