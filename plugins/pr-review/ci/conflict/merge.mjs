import { devNull, tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RESOLVE_LIMITS, WRITE_ROLES, listFiles, limitReason, mergeableOf, load as loadTexts } from './texts.mjs';

const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SHA_RE = /^[0-9a-f]{40,64}$/i;
const PLAIN_MODES = new Set(['100644', '100755']);
const MAX_BLOB = 8 * 1024 * 1024;
const STOP_GRACE_MS = 6000;
const LEFT_OPEN_MS = 500;
const KEPT_GIT_KEYS = new Set(['GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_SSH_VARIANT']);
const HOST_CONFIG_KEYS = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM'];
const FRESH_ENV = Object.freeze({ GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull, GIT_NO_REPLACE_OBJECTS: '1', GIT_ATTR_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' });
const { GIT_CONFIG_NOSYSTEM: _noSystem, GIT_CONFIG_GLOBAL: _noGlobal, ...NETWORK_ENV } = FRESH_ENV;
const QUIET_ENV = Object.freeze({ LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', GIT_PAGER: 'cat', GIT_OPTIONAL_LOCKS: '0' });
const FIX_KEYS = ['version', 'setup', 'test', 'timeoutMs'];

const cleanGitEnv = (env) => Object.fromEntries(Object.entries(env || {}).filter(([k]) => !k.startsWith('GIT_') || KEPT_GIT_KEYS.has(k)));
const hostConfigEnv = (env) => Object.fromEntries(HOST_CONFIG_KEYS.filter((k) => env?.[k] !== undefined).map((k) => [k, env[k]]));
const quietRemove = (dir) => rm(dir, { recursive: true, force: true }).catch(() => {});
const minutesText = (ms) => { const n = Math.max(1, Math.round(ms / 60_000)); return `${n} minute${n === 1 ? '' : 's'}`; };
const hasMarkers = (text) => /^(?:<{7,}|\|{7,}|>{7,})(?: |\r?$)/m.test(text);
const privateRefs = (id) => [`refs/worca-resolve/${id}/head`, `refs/worca-resolve/${id}/base`];
const resolveBranchOf = (id) => `worca-resolve/${id}`;

function repoFileError(path) {
  if (typeof path !== 'string' || !path.trim()) return 'must be a repository path';
  if (path.length > 200) return 'must be at most 200 characters';
  if (path.includes('\0') || path.includes('\\')) return 'must not contain a backslash or NUL';
  if (path.startsWith('/') || path.startsWith('-')) return 'must be relative and must not start with "-"';
  if (path.split('/').some((s) => s === '' || s === '.' || s === '..')) return 'must not contain empty, "." or ".." segments';
  if (!path.endsWith('.json')) return 'must name a .json file';
  return null;
}

export function validateFixConfig(obj) {
  const errors = [];
  const err = (m) => errors.push(`fix.json: ${m}`);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, errors: ['fix.json: must be an object'] };
  for (const k of Object.keys(obj)) if (!FIX_KEYS.includes(k)) err(`unknown key "${k}"`);
  if (obj.version !== 1) err('"version" must be 1');
  if (typeof obj.test !== 'string' || !obj.test.trim()) err('"test" must be a non-empty string');
  else if (obj.test.length > 2000) err('"test" must be at most 2000 characters');
  if (obj.setup !== undefined && (typeof obj.setup !== 'string' || obj.setup.length > 2000)) err('"setup" must be a string of at most 2000 characters');
  if (obj.timeoutMs !== undefined && (!Number.isInteger(obj.timeoutMs) || obj.timeoutMs < 1000 || obj.timeoutMs > 7_200_000)) err('"timeoutMs" must be a whole number from 1000 to 7200000');
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { version: 1, setup: obj.setup ?? '', test: obj.test, timeoutMs: obj.timeoutMs ?? 1_800_000 } };
}

export function fixTestEnv({ home, tmp, base = process.env }) {
  return { PATH: base.PATH, LANG: base.LANG || 'C.UTF-8', CI: 'true', HOME: home, TMPDIR: tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
}

const imp = (app, file) => import(pathToFileURL(join(app, file)).href);

export async function load(app) {
  const { runGit } = await imp(app, 'src/core/git-run.mjs');
  const { guardedWorktreeAdd } = await imp(app, 'src/core/git-guard.mjs');
  const { hookFreeArgs, startConflictMerge, remoteInfo, scrubGitText, RUN_TIMEOUT_MS } = await imp(app, 'src/core/git-sync.mjs');
  const { gitEnvFor, stripHostCredentials } = await imp(app, 'src/core/host-credentials.mjs');
  const { worcaHome } = await imp(app, 'src/core/home.mjs');
  const { killTree } = await imp(app, 'src/core/graph/script-runner.mjs');
  const { isSafeBranchName } = await imp(app, 'src/shared/branch-name.mjs');
  const { runShellStep } = await imp(app, 'src/core/workflow-tests/shell-step.mjs');
  const { forgeOfRepo } = await imp(app, 'src/core/automations.mjs');
  const { classifyFetchError } = await imp(app, 'src/core/git-sync.mjs');
  const { result } = await loadTexts(app);

  const conflictGit = (args, { cwd, env = {}, timeout = RESOLVE_LIMITS.gitMs, network = false } = {}) => runGit(cwd, [...hookFreeArgs(), ...args],
    { hooks: false, guard: true, timeout, fullEnv: { ...cleanGitEnv(process.env), ...(network ? hostConfigEnv(process.env) : {}), ...env, ...(network ? NETWORK_ENV : FRESH_ENV) } });

  const firstError = (r, fallback) => scrubGitText(String(r?.stderr || '').trim() || fallback, 300).slice(0, 300);

  async function fetchRefs(dir, { remote = 'origin', refspecs = [], timeoutMs = RUN_TIMEOUT_MS } = {}) {
    if (!dir || !Array.isArray(refspecs) || !refspecs.length) return { ok: false, kind: 'failed', error: 'a project and refspecs are required' };
    const info = await remoteInfo(dir, remote);
    if (!info.ok) return info;
    const cred = await gitEnvFor('read', info.url, { readAsPerson: true });
    const r = { timedOut: false, ...await runGit(dir, ['fetch', '--no-tags', info.name, ...refspecs], { timeout: timeoutMs, fullEnv: { ...(cred.env || stripHostCredentials(process.env)), ...QUIET_ENV }, kill: 'term', group: true }) };
    if (r.ok) return { ok: true };
    return { ok: false, kind: r.timedOut ? 'timeout' : classifyFetchError(r.stderr),
      error: scrubGitText(r.stderr) || (r.timedOut ? `git fetch timed out after ${timeoutMs} ms` : `git fetch exited ${r.code}`) };
  }

  const prFacts = (pr) => ({
    number: pr.number ?? null, state: pr.state, merged: Boolean(pr.merged || pr.merged_at), title: pr.title || '', url: pr.html_url || null,
    head: { sha: pr.head?.sha || null, ref: pr.head?.ref || null, repo: pr.head?.repo?.full_name || null },
    base: { ref: pr.base?.ref || null, repo: pr.base?.repo?.full_name || null },
    fork: pr.head?.repo?.full_name !== pr.base?.repo?.full_name, mergeable: mergeableOf(pr),
  });

  async function conflictCheck({ host, repo, number, login, counts = null, limits = RESOLVE_LIMITS, projectDir = null }) {
    const part = 'check';
    if (forgeOfRepo(repo) !== 'github') return result(part, 'refused', 'not-github');
    if (!String(login || '').trim()) return result(part, 'refused', 'not-allowed');
    let perm;
    try { perm = await host.permission({ projectDir, repo, login }); } catch { perm = null; }
    if (!perm?.ok) return result(part, 'unknown', 'permission-unread');
    const role = String(perm.role || '').toLowerCase();
    if (!WRITE_ROLES.includes(role)) return result(part, 'refused', 'not-allowed', { permission: { login, role } });
    let got;
    try { got = await host.getPr({ projectDir, repo, number }); } catch { got = null; }
    if (!got?.ok || !got.pr) return result(part, 'unknown', 'pr-unread', { permission: { login, role } });
    const pr = prFacts(got.pr);
    const facts = { pr, permission: { login, role } };
    const base = pr.base.ref;
    if (pr.state !== 'open') return result(part, 'refused', pr.merged ? 'merged' : 'closed', facts);
    if (pr.fork) return result(part, 'refused', 'fork', facts);
    const limited = limitReason(counts, limits);
    if (limited) return result(part, 'refused', limited, facts);
    if (pr.mergeable === 'MERGEABLE') return result(part, 'refused', 'no-conflict', facts, { ctx: { base } });
    if (!isSafeBranchName(base) || !isSafeBranchName(pr.head.ref) || !pr.head.sha) return result(part, 'refused', 'branch-names', facts);
    return result(part, 'yes', null, { ...facts, message: 'the conflicts can be fixed' });
  }

  async function conflictedFiles(dir, headSha, baseSha, git = conflictGit) {
    const r = await git(['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', headSha, baseSha], { cwd: dir });
    const parts = String(r.stdout || '').split('\0');
    const tree = parts[0]?.trim();
    if ((!r.ok && r.code !== 1) || !/^[0-9a-f]{40,64}$/i.test(tree || '')) return { ok: false, error: String(r.stderr || '').trim().slice(0, 300) || 'git merge-tree failed' };
    const conflicted = [];
    for (const name of parts.slice(1)) { if (!name) break; conflicted.push(name); }
    return { ok: true, tree, conflicted };
  }

  async function entryOf(git, dir, rev, path) {
    const r = await git(['ls-tree', '-z', rev, '--', path], { cwd: dir });
    if (!r.ok) return { error: String(r.stderr || '').trim().slice(0, 300) || 'git ls-tree failed' };
    const m = /^(\d+) (\w+) ([0-9a-f]+)\t/.exec(String(r.stdout || ''));
    return m ? { mode: m[1], sha: m[3] } : { missing: true };
  }

  async function notPlainText(git, dir, rev, path) {
    const e = await entryOf(git, dir, rev, path);
    if (e.missing) return false;
    if (e.error) return true;
    if (!PLAIN_MODES.has(e.mode)) return true;
    const size = await git(['cat-file', '-s', e.sha], { cwd: dir });
    if (!size.ok || Number(String(size.stdout).trim()) > MAX_BLOB) return true;
    const blob = await git(['cat-file', 'blob', e.sha], { cwd: dir });
    return !blob.ok || String(blob.stdout).slice(0, 8000).includes('\0');
  }

  async function markerSized(git, dir, conflicted, revs) {
    if (!conflicted.length) return { files: [] };
    const folder = await mkdtemp(join(tmpdir(), 'worca-fix-attr-'));
    try {
      const env = { GIT_INDEX_FILE: join(folder, 'index') };
      const hit = new Set();
      for (const rev of revs) {
        const read = await git(['read-tree', rev], { cwd: dir, env });
        if (!read.ok) return { error: firstError(read, 'git read-tree failed') };
        const attr = await git(['-c', `core.attributesFile=${devNull}`, 'check-attr', '--cached', '-z', 'conflict-marker-size', '--', ...conflicted], { cwd: dir, env });
        if (!attr.ok) return { error: firstError(attr, 'git check-attr failed') };
        const toks = String(attr.stdout || '').split('\0');
        for (let i = 0; i + 2 < toks.length; i += 3) if (toks[i + 2] !== 'unspecified') hit.add(toks[i]);
      }
      return { files: conflicted.filter((p) => hit.has(p)) };
    } finally { await quietRemove(folder); }
  }

  async function unfit(git, dir, conflicted, revs, attrRevs = revs) {
    const workflow = conflicted.filter((p) => p.startsWith('.github/'));
    if (workflow.length) return { reason: 'workflow-files', files: workflow };
    const binary = [];
    for (const p of conflicted) {
      for (const rev of revs) if (await notPlainText(git, dir, rev, p)) { binary.push(p); break; }
    }
    if (binary.length) return { reason: 'binary', files: binary };
    const sized = await markerSized(git, dir, conflicted, attrRevs);
    if (sized.error) return { error: sized.error };
    return sized.files.length ? { reason: 'marker-size', files: sized.files } : null;
  }

  async function readFixConfig({ dir, baseSha, path, git = conflictGit }) {
    const part = 'tests';
    const ctx = { path: path || '', base: String(baseSha || '').slice(0, 7) };
    if (!path) return result(part, 'refused', 'no-tests', {}, { ctx });
    const bad = (error) => result(part, 'refused', 'bad-tests', {}, { ctx: { ...ctx, error }, detail: error });
    const pathError = repoFileError(path);
    if (pathError) return bad(`the path ${pathError}`);
    const e = await entryOf(git, dir, baseSha, path);
    if (e.error) return result(part, 'unknown', 'git-failed', {}, { detail: e.error, prefer: 'fail' });
    if (e.missing) return result(part, 'refused', 'no-tests', {}, { ctx });
    if (!PLAIN_MODES.has(e.mode)) return bad('it is not a regular file');
    const size = await git(['cat-file', '-s', e.sha], { cwd: dir });
    if (!size.ok) return result(part, 'unknown', 'git-failed', {}, { detail: size.stderr, prefer: 'fail' });
    if (Number(String(size.stdout).trim()) > 64 * 1024) return bad('it is larger than 64 KiB');
    const blob = await git(['cat-file', 'blob', e.sha], { cwd: dir });
    if (!blob.ok) return result(part, 'unknown', 'git-failed', {}, { detail: blob.stderr, prefer: 'fail' });
    let parsed;
    try { parsed = JSON.parse(String(blob.stdout)); } catch (err) { return bad(`fix.json: ${err.message}`); }
    const v = validateFixConfig(parsed);
    if (!v.ok) return bad(v.errors[0]);
    return result(part, 'yes', null, { message: 'the tests are named', config: v.value, path });
  }

  function insideHome() {
    let home;
    try { home = worcaHome(); } catch { return false; }
    const rel = relative(home, tmpdir());
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  }

  async function runTests({ dir, commit, tests, runShell, git, fail, broken }) {
    if (insideHome()) return { stop: broken('the temporary folder is inside Worca\'s home') };
    const folders = [];
    const children = [];
    const recorder = (...args) => {
      const child = spawn(...args);
      children.push(child);
      let timer = null;
      child.once('exit', () => {
        timer = setTimeout(() => { killTree(child); child.stdout?.destroy(); child.stderr?.destroy(); }, LEFT_OPEN_MS);
      });
      child.once('close', () => clearTimeout(timer));
      return child;
    };
    const endChildren = () => { for (const child of children) killTree(child); };
    try {
      const clone = await mkdtemp(join(tmpdir(), 'worca-fix-tests-')); folders.push(clone);
      const init = await git(['init', '--quiet', '--template=', '.'], { cwd: clone });
      if (!init.ok) return { stop: broken(firstError(init, 'git init failed')) };
      const got = await git(['fetch', '--no-tags', '--no-write-fetch-head', dir, `${commit}:refs/worca/tests`], { cwd: clone, timeout: RESOLVE_LIMITS.fetchMs });
      if (!got.ok) return { stop: broken(firstError(got, 'git fetch failed')) };
      const out = await git(['checkout', '--quiet', '--detach', commit], { cwd: clone });
      if (!out.ok) return { stop: broken(firstError(out, 'git checkout failed')) };
      const home = await mkdtemp(join(tmpdir(), 'worca-fix-home-')); folders.push(home);
      const tmp = await mkdtemp(join(tmpdir(), 'worca-fix-tmp-')); folders.push(tmp);
      const env = fixTestEnv({ home, tmp });
      const t0 = Date.now();
      for (const [kind, command] of [['setup', tests.setup], ['test', tests.test]]) {
        if (!command) continue;
        const left = tests.timeoutMs - (Date.now() - t0);
        let r = { ok: false, timedOut: true, exitCode: null };
        if (left > 0) {
          let timer;
          const deadline = new Promise((done) => { timer = setTimeout(() => done({ ok: false, timedOut: true, exitCode: null }), left + STOP_GRACE_MS); });
          try { r = await Promise.race([runShell({ command, cwd: clone, env, timeoutMs: left, spawnImpl: recorder }), deadline]); } finally { clearTimeout(timer); }
        }
        endChildren();
        if (r.ok) continue;
        const name = kind === 'setup' ? 'setup-failed' : 'tests-failed';
        if (r.timedOut) return { stop: fail('tests-timeout', `\`${command}\` ran out of time after ${minutesText(tests.timeoutMs)}`) };
        return { stop: fail(name, `\`${command}\` exited ${r.exitCode ?? 'without a code'}${r.tail ? `: ${String(r.tail).split(/\r?\n/).slice(-3).join(' | ').slice(0, 300)}` : ''}`) };
      }
      return { ms: Date.now() - t0 };
    } finally {
      endChildren();
      for (const d of folders) await quietRemove(d);
    }
  }

  const revOf = async (git, dir, rev) => {
    const r = await git(['rev-parse', '--verify', `${rev}^{commit}`], { cwd: dir });
    return r.ok ? String(r.stdout || '').trim() : null;
  };

  async function dropResolveRefs(dir, id, git = conflictGit) {
    for (const ref of privateRefs(id)) { try { await git(['update-ref', '-d', ref], { cwd: dir }); } catch {} }
  }

  async function conflictPrepare({ dir, remote = 'origin', number, base, headSha, id, into = null, git = conflictGit, fetchRefs: fetchRefsOf = fetchRefs }) {
    const part = 'prepare';
    if (!ID_RE.test(String(id || '')) || !isSafeBranchName(base) || !SHA_RE.test(String(headSha || '')) || !Number.isInteger(Number(number))) {
      return result(part, 'refused', 'branch-names');
    }
    const [headRef, baseRef] = privateRefs(id);
    const branch = resolveBranchOf(id);
    let madeBranch = false;
    const undo = async () => {
      await dropResolveRefs(dir, id, git);
      if (madeBranch) { try { await git(['branch', '-D', branch], { cwd: dir }); } catch {} }
    };
    const stop = async (status, reason, facts, o) => { await undo(); return result(part, status, reason, facts, o); };
    const f = await fetchRefsOf(dir, { remote, refspecs: [`+refs/pull/${Number(number)}/head:${headRef}`, `+refs/heads/${base}:${baseRef}`] });
    if (!f?.ok) return stop('unknown', 'fetch-failed', { stage: 'fetch' }, { detail: f?.error });
    const fetchedHead = await revOf(git, dir, headRef);
    const baseSha = await revOf(git, dir, baseRef);
    if (!fetchedHead || !baseSha) return stop('unknown', 'fetch-failed', { stage: 'fetch' }, { detail: 'the fetched branches are not there' });
    if (fetchedHead !== headSha) return stop('refused', 'moved', { headSha, baseSha });
    const merged = await conflictedFiles(dir, headSha, baseSha, git);
    if (!merged.ok) return stop('unknown', 'git-failed', { stage: 'merge-tree' }, { detail: merged.error });
    if (!merged.conflicted.length) return stop('refused', 'no-conflict', { headSha, baseSha }, { ctx: { base } });
    const unfitFiles = await unfit(git, dir, merged.conflicted, [headSha, baseSha]);
    if (unfitFiles?.error) return stop('unknown', 'git-failed', { stage: 'attributes' }, { detail: unfitFiles.error });
    if (unfitFiles) return stop('refused', unfitFiles.reason, { files: unfitFiles.files }, { ctx: { files: listFiles(unfitFiles.files) } });
    const made = await git(['branch', branch, headSha], { cwd: dir });
    if (!made.ok) return stop('unknown', 'git-failed', { stage: 'branch' }, { detail: made.stderr });
    madeBranch = true;
    let worktree = null;
    if (into) {
      const add = await guardedWorktreeAdd(dir, into, branch, { configArgs: hookFreeArgs(), env: { ...cleanGitEnv(process.env), ...FRESH_ENV } });
      if (!add.ok) return stop('unknown', 'git-failed', { stage: 'worktree' }, { detail: String(add.stderr || '').trim().slice(0, 300) });
      worktree = into;
      const started = await startConflictMerge(into, { feature: branch, baseSha, baseRef: base });
      if (!started?.ok) {
        await git(['worktree', 'remove', '--force', into], { cwd: dir });
        return stop('unknown', 'git-failed', { stage: 'merge' }, { detail: started?.error });
      }
    }
    return result(part, 'yes', null, { message: 'the branch is ready', id, branch, refs: { head: headRef, base: baseRef }, headSha, baseSha, conflicted: merged.conflicted, worktree });
  }

  async function conflictVerify({ dir, headSha, baseSha, commit, prHead, git = conflictGit, tests = null, runShell = runShellStep }) {
    const part = 'verify';
    const fail = (reason, detail, facts) => result(part, 'refused', reason, facts, { detail, prefer: 'fail' });
    const broken = (detail) => result(part, 'unknown', 'git-failed', {}, { detail, prefer: 'fail' });
    const out = async (args) => { const r = await git(args, { cwd: dir }); return r.ok ? String(r.stdout || '').trim() : null; };
    if (!SHA_RE.test(String(headSha || '')) || !SHA_RE.test(String(baseSha || ''))) return broken('the head and the base must be full commit ids');
    const newSha = await revOf(git, dir, commit);
    if (!newSha) return broken(`the commit ${String(commit).slice(0, 40)} is not there`);
    if (prHead !== headSha) return fail('moved', null);
    const count = await out(['rev-list', '--count', '--first-parent', `${headSha}..${newSha}`]);
    const parents = (await out(['rev-list', '--parents', '-n1', newSha]) || '').split(/\s+/).slice(1);
    if (count !== '1') return fail('commits', `the run made ${count ?? 'an unknown number of'} commits instead of one merge`);
    if (parents.length !== 2 || parents[0] !== headSha || parents[1] !== baseSha) return fail('commits', 'the commit is not a merge of the head and the base');
    const anc = await git(['merge-base', '--is-ancestor', baseSha, newSha], { cwd: dir });
    if (!anc.ok && anc.code !== 1) return broken(String(anc.stderr || '').trim().slice(0, 300) || `git exited ${anc.code}`);
    if (!anc.ok) return fail('markers', 'the merge does not contain the base');
    const plain = await conflictedFiles(dir, headSha, baseSha, git);
    if (!plain.ok) return fail('unrelated', plain.error);
    const unfitFiles = await unfit(git, dir, plain.conflicted, [headSha, baseSha], [headSha, baseSha, newSha]);
    if (unfitFiles?.error) return broken(unfitFiles.error);
    if (unfitFiles) {
      const detail = { binary: `${listFiles(unfitFiles.files)} are not text files`, 'marker-size': `the attribute \`conflict-marker-size\` is set for ${listFiles(unfitFiles.files)}` }[unfitFiles.reason] || null;
      return fail(unfitFiles.reason, detail, { files: unfitFiles.files });
    }
    const marked = [];
    const kinds = [];
    const gone = [];
    for (const p of plain.conflicted) {
      const e = await entryOf(git, dir, newSha, p);
      if (e.error) return broken(e.error);
      const sides = [await entryOf(git, dir, headSha, p), await entryOf(git, dir, baseSha, p)];
      if (sides.some((x) => x.error)) return broken(sides.find((x) => x.error).error);
      if (e.missing) { if (!sides.some((x) => x.missing)) gone.push(p); continue; }
      if (!PLAIN_MODES.has(e.mode) || !sides.some((x) => x.mode === e.mode)) { kinds.push(p); continue; }
      const blob = await git(['cat-file', 'blob', e.sha], { cwd: dir });
      if (!blob.ok) return broken(String(blob.stderr || '').trim().slice(0, 300) || 'git cat-file failed');
      if (hasMarkers(String(blob.stdout))) marked.push(p);
    }
    if (kinds.length) return fail('file-kind', `${listFiles(kinds)} must stay regular files with the mode of the head or the base`, { files: kinds });
    if (gone.length) return fail('file-kind', `${listFiles(gone)} ${gone.length === 1 ? 'is' : 'are'} missing in the merge, but the head and the base both have ${gone.length === 1 ? 'it' : 'them'}`, { files: gone });
    if (marked.length) return fail('markers', `conflict markers are left in ${listFiles(marked)}`);
    const diff = await git(['diff-tree', '-r', '-z', '--raw', '--no-renames', '--ignore-submodules=none', plain.tree, newSha], { cwd: dir });
    if (!diff.ok) return broken(String(diff.stderr || '').trim().slice(0, 300) || `git exited ${diff.code}`);
    const allow = new Set(plain.conflicted);
    const toks = String(diff.stdout || '').split('\0');
    const extra = [];
    for (let i = 0; i + 1 < toks.length; i += 2) if (toks[i].startsWith(':') && !allow.has(toks[i + 1])) extra.push(toks[i + 1]);
    if (extra.length) return fail('unrelated', `the merge changed files that have nothing to do with the conflicts: ${listFiles(extra)}`);
    let ran = null;
    if (tests) {
      const r = await runTests({ dir, commit: newSha, tests, runShell, git, fail, broken });
      if (r.stop) return r.stop;
      ran = { setup: tests.setup, test: tests.test, ms: r.ms };
    }
    const tree = await out(['rev-parse', `${newSha}^{tree}`]);
    const changed = String(await out(['diff', '-z', '--name-only', '--no-ext-diff', '--no-textconv', headSha, newSha]) ?? '').split('\0').filter(Boolean);
    return result(part, 'yes', null, { message: `the merge ${newSha.slice(0, 7)} is clean`, commit: newSha, tree, conflicted: plain.conflicted, changed, tests: ran });
  }

  return {
    conflictGit, cleanGitEnv, firstError, fetchRefs, conflictCheck, conflictPrepare, conflictedFiles, conflictVerify, readFixConfig, validateFixConfig, fixTestEnv,
  };
}
