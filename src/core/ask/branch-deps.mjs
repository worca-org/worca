import { existsSync } from 'node:fs';
import { listBranches, syncStatus, commitsBetween, lastFetchedAt, isSafeBranchName, isSafeRemoteName, INTERACTIVE_TIMEOUT_MS } from '../git-sync.mjs';
import { effectiveSyncSettings, chipBase } from '../project-sync.mjs';
import { listProjects } from '../projects.mjs';
import { readWorkspace } from '../workspaces.mjs';
import { mapWithCap, fanoutCap } from '../fanout.mjs';
import { ASK_LIMITS } from './limits.mjs';

const MISSING = 'project folder is missing on disk';

async function projectOf(key) {
  const p = (await listProjects()).find((x) => x.key === key);
  if (!p) return null;
  return p.exists ? p : { key, missing: true };
}

const CHILD_AUTH_NOTE = 'could not sign in to the remote from the Ask tool process; showing the last fetch (see fetchedAt)';
const NO_CREDENTIAL = /could not read (?:Username|Password)|terminal prompts disabled/i;
const withNote = (r) => (r && r.fetchError && r.fetchError.kind === 'auth' && NO_CREDENTIAL.test(String(r.fetchError.message || ''))
  ? { ...r, fetchError: { kind: 'auth', message: CHILD_AUTH_NOTE } } : r);

export function defaultBranchDeps({ workspaceMs = ASK_LIMITS.branchListWorkspaceMs || 15_000 } = {}) {
  return {
    branches: {
      async list(projectKey, opts) {
        const p = await projectOf(projectKey);
        if (!p) return null;
        if (p.missing) return { projectKey, ok: false, error: MISSING };
        return withNote({ projectKey, ...(await listBranches(p.path, { ...opts, remote: effectiveSyncSettings(p.key).remote })) });
      },
      async listWorkspace(workspaceId, opts) {
        const ws = await readWorkspace(workspaceId);
        if (!ws) return null;
        const members = ws.projectPaths.map((dir, i) => ({ dir, key: ws.projectKeys[i], gone: ws.exists && ws.exists[i] === false }));
        const limit = opts.limit || 100;
        const per = Math.max(1, Math.ceil(limit / Math.max(1, members.length)));
        const deadline = Date.now() + workspaceMs;
        const wantFresh = opts.fresh !== false;
        const out = await mapWithCap(members, fanoutCap(), async (m) => {
          if (m.gone) return { projectKey: m.key, ok: false, error: MISSING };
          const remote = effectiveSyncSettings(m.key).remote;
          const left = deadline - Date.now();
          const fresh = wantFresh && left > 0;
          const r = await listBranches(m.dir, { ...opts, limit: per, remote, fresh,
            ...(fresh ? { timeoutMs: Math.min(INTERACTIVE_TIMEOUT_MS, left) } : {}) });
          const skipped = wantFresh && !fresh && r.ok && r.remote && !r.stale
            ? { stale: true, fetchError: { kind: 'timeout', message: 'not fetched: the workspace listing ran out of time; showing the last fetch (see fetchedAt)' } } : {};
          return withNote({ projectKey: m.key, remote, ...r, ...skipped });
        });
        let spare = limit - out.reduce((n, r) => n + (r.ok !== false ? (r.branches || []).length : 0), 0);
        const short = out.filter((r) => r.ok !== false && r.truncated);
        for (let i = 0; i < short.length && spare > 0 && Date.now() < deadline; i++) {
          const r = short[i];
          const extra = Math.ceil(spare / (short.length - i));
          const more = await listBranches(members.find((m) => m.key === r.projectKey).dir,
            { ...opts, fresh: false, remote: r.remote || effectiveSyncSettings(r.projectKey).remote, limit: r.branches.length + extra });
          if (!more.ok) continue;
          spare -= more.branches.length - r.branches.length;
          r.branches = more.branches; r.total = more.total; r.truncated = more.truncated;
        }
        return out;
      },
      async status(projects) {
        const live = projects.filter((p) => p && p.path && existsSync(p.path));
        const rows = await mapWithCap(live, fanoutCap(), async (p) => {
          const base = await chipBase(p.path);
          if (!base) return null;
          const s = await syncStatus(p.path, { base, remote: effectiveSyncSettings(p.key).remote });
          return s.ok && s.hasRemote && !s.uncompared ? { base, ahead: s.ahead, behind: s.behind, dirty: s.dirty, fetchedAt: s.fetchedAt } : null;
        });
        return new Map(live.map((p, i) => [p.key, rows[i]]));
      },
      async baseMoved({ projectDir, projectKey, source, baseSha, remote: recorded = null }) {
        if (!projectDir || !source || !baseSha || !isSafeBranchName(source)) return null;
        const remote = isSafeRemoteName(recorded) ? recorded : effectiveSyncSettings(projectKey).remote;
        if (!isSafeRemoteName(remote)) return null;
        const [commits, fetchedAt] = await Promise.all([
          commitsBetween(projectDir, baseSha, `refs/remotes/${remote}/${source}`),
          lastFetchedAt(projectDir, { remote }),
        ]);
        return { commits, fetchedAt };
      },
    },
  };
}
