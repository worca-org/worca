import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { readGitPointer } from '../git-pointer.mjs';
import { randomBytes } from 'node:crypto';
import { createDetachedWorktree, removeWorktree, isValidSourceRef } from '../worktree.mjs';

export const REPO_LOOK_DIRNAME = 'auto-look';

export async function openRepoLook(projectDir, baseDir, { signal = null, log = () => {}, ref = 'HEAD' } = {}) {
  try {
    if (!projectDir || !baseDir || !existsSync(join(projectDir, '.git'))) return null;
    if (signal?.aborted) throw new Error('aborted before the checkout');
    if (!(await isValidSourceRef(projectDir, ref))) return null;
    mkdirSync(baseDir, { recursive: true });
    const worktreeDir = join(baseDir, `${REPO_LOOK_DIRNAME}-${randomBytes(4).toString('hex')}`);
    const { commit } = await createDetachedWorktree({ projectDir, worktreeDir, ref, ...(signal ? { signal } : {}) });
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      try {
        const res = await removeWorktree({ projectDir, worktreeDir, branch: null, force: true });
        for (const s of (res.steps || []).filter((x) => !x.ok)) log(`repo look: ${s.step} failed for ${worktreeDir}: ${s.stderr || 'unknown error'}`);
      } catch (err) { log(`repo look: could not remove ${worktreeDir}: ${err && err.message ? err.message : err}`); }
    };
    return { cwd: worktreeDir, commit, close };
  } catch (err) {
    log(`repo look unavailable (${err && err.message ? err.message : err}); classifying from the task text only`);
    return null;
  }
}

export const REPO_LOOK_MAX_MEMBERS = 8;

export async function openWorkspaceRepoLook(members, baseDir, { signal = null, log = () => {}, maxMembers = REPO_LOOK_MAX_MEMBERS, refs = {} } = {}) {
  if (!baseDir || !Array.isArray(members) || !members.length) return null;
  const root = join(baseDir, `${REPO_LOOK_DIRNAME}-${randomBytes(4).toString('hex')}`);
  const made = [];
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    for (const c of made) {
      try {
        const res = await removeWorktree({ projectDir: c.projectDir, worktreeDir: c.worktreeDir, branch: null, force: true });
        for (const s of (res.steps || []).filter((x) => !x.ok)) log(`repo look: ${s.step} failed for ${c.worktreeDir}: ${s.stderr || 'unknown error'}`);
      } catch (err) { log(`repo look: could not remove ${c.worktreeDir}: ${err && err.message ? err.message : err}`); }
    }
    try { rmSync(root, { recursive: true, force: true }); } catch (err) { log(`repo look: could not remove ${root}: ${err && err.message ? err.message : err}`); }
  };
  try {
    mkdirSync(join(root, 'repos'), { recursive: true });
    for (const m of members.slice(0, Math.max(0, maxMembers))) {
      if (signal?.aborted) throw new Error('aborted between checkouts');
      if (!m?.projectKey || !m.projectDir || !existsSync(join(m.projectDir, '.git'))) { log(`repo look: ${m?.projectKey || '?'} has no git repository; fingerprint only`); continue; }
      const ref = refs?.[m.projectKey] || 'HEAD';
      const known = await isValidSourceRef(m.projectDir, ref).catch((err) => err.message);
      if (known !== true) { log(`repo look: ${m.projectKey} ${known ? `could not be checked (${known})` : `has no valid ${ref}`}; fingerprint only`); continue; }
      const worktreeDir = join(root, 'repos', m.projectKey);
      try {
        const { commit } = await createDetachedWorktree({ projectDir: m.projectDir, worktreeDir, ref, ...(signal ? { signal } : {}) });
        made.push({ projectDir: m.projectDir, worktreeDir, projectKey: m.projectKey, commit });
      } catch (err) {
        if (signal?.aborted) throw err;
        log(`repo look: ${m.projectKey} checkout failed (${err && err.message ? err.message : err}); fingerprint only`);
      }
    }
    if (members.length > maxMembers) log(`repo look: ${members.length - maxMembers} member(s) past the ${maxMembers}-checkout cap; fingerprint only`);
    if (!made.length) { await close(); return null; }
    return { cwd: root, members: made.map((c) => c.projectKey), commits: Object.fromEntries(made.map((c) => [c.projectKey, c.commit])), close };
  } catch (err) {
    log(`repo look unavailable (${err && err.message ? err.message : err}); classifying from the task text only`);
    await close();
    return null;
  }
}

export async function sweepRepoLooks(baseDir, { maxAgeMs = 3_600_000, now = Date.now(), log } = {}) {
  const removed = [];
  const failed = [];
  const warn = (msg) => { if (log) log('warn', msg); };
  let entries = [];
  try { entries = baseDir ? readdirSync(baseDir, { withFileTypes: true }) : []; } catch { return { removed, failed }; }
  for (const e of entries) {
    if (!e.isDirectory() || !e.name.startsWith(`${REPO_LOOK_DIRNAME}-`)) continue;
    const dir = join(baseDir, e.name);
    try {
      if (statSync(dir).mtimeMs >= now - maxAgeMs) continue;
      const reposDir = join(dir, 'repos');
      const checkouts = existsSync(join(dir, '.git')) ? [dir]
        : existsSync(reposDir) ? readdirSync(reposDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(reposDir, d.name))
          : [];
      for (const wt of checkouts) {
        const projectDir = sourceRepoOf(wt);
        if (!projectDir) { warn(`repo-look sweep: ${wt} has no readable .git file; deleting the dir only`); continue; }
        const res = await removeWorktree({ projectDir, worktreeDir: realpathOr(wt), branch: null, force: true });
        for (const s of (res.steps || []).filter((x) => !x.ok)) warn(`repo-look sweep: ${s.step} failed for ${wt}: ${s.stderr || 'unknown error'}`);
      }
      rmSync(dir, { recursive: true, force: true });
      (existsSync(dir) ? failed : removed).push(dir);
    } catch (err) {
      warn(`repo-look sweep: could not remove ${dir}: ${err && err.message ? err.message : err}`);
      failed.push(dir);
    }
  }
  return { removed, failed };
}

const realpathOr = (p) => { try { return realpathSync(p); } catch { return p; } };

function sourceRepoOf(worktreeDir) {
  try {
    const adminDir = readGitPointer(join(worktreeDir, '.git'));
    if (!adminDir) return null;
    const repo = dirname(dirname(dirname(adminDir)));
    return isAbsolute(adminDir) && existsSync(join(repo, '.git')) ? repo : null;
  } catch { return null; }
}
