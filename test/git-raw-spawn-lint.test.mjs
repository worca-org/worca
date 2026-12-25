// test/git-raw-spawn-lint.test.mjs — security G2 drift guard. Every git call worca runs in a project or run
// checkout gets git-guard's env (guardedGitEnv), and every `worktree add` goes through guardedWorktreeAdd.
// A raw execFile/spawn of git anywhere else in src/ must be listed here, with why it is safe: the call passes the
// guarded env itself, or it is plumbing that never runs a config command (rev-parse, ls-files without an index
// refresh, remote get-url, …), or it runs in a repository worca made and agents cannot write. The runner they should
// use, runGit, guards every call unless told not to: those calls are listed here too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const RAW = /\b(?:execFile|execFileSync|execFileP|spawn|spawnSync|exec|execSync)\(\s*['"`]git\b/g;

// file → [count, why]
const ALLOWED = {
  'src/core/git-guard.mjs': [3, 'the guard itself: the config listing (async + sync) and guardedWorktreeAdd, which pass the guarded env'],
  'src/core/git-run.mjs': [1, 'runGit(): env from guardedGitEnv, unless the caller opts out (UNGUARDED below)'],
  'src/core/run-harness.mjs': [1, '_git(): env from guardedGitEnv'],
  'src/core/team-branch.mjs': [2, 'defaultGit(): env from guardedGitEnv; originUrl(): plumbing (remote get-url)'],
  'src/core/preflight.mjs': [1, 'env from guardedGitEnvSync'],
  'src/core/mcpjson-approval.mjs': [1, 'env from guardedGitEnvSync'],
  'src/core/run-context.mjs': [2, 'env from guardedGitEnvSync'],
  'src/core/engines/project-files.mjs': [1, 'git(): env from guardedGitEnvSync (the Cursor and Gemini CLI project files)'],
  'src/core/exec-env/git-transfer.mjs': [1, 'git(): env from guardedGitEnv (inScratch adds to it: the same repository, a scratch work tree, no filter program)'],
  'src/core/repo-readiness/facts.mjs': [1, 'gitOut(): env from guardedGitEnv (the agent-readiness facts and fingerprint)'],
  'src/core/store.mjs': [2, 'plumbing: rev-parse --git-common-dir (sync, and primeGitFacts\' async one)'],
  'src/core/workspaces.mjs': [1, 'plumbing: rev-parse (isGitRepo; the scan launch check asks through workspace-import)'],
  'src/core/script-bench.mjs': [1, 'plumbing: rev-parse HEAD'],
  'src/core/workspace-map/detectors/git-submodules.mjs': [1, 'plumbing: remote get-url'],
  'src/core/chat-links.mjs': [1, 'readBlobHead(): cat-file blob <sha> with a byte cap (binary-safe, no textconv/filters); env from guardedGitEnv'],
  'src/core/project-create.mjs': [2, 'git init in a folder worca creates or the person asks to make a git project; git remote get-url / add origin: plumbing, no index refresh, hook or network'],
  'src/core/skills-registry/import.mjs': [1, 'fetch into a bare repository worca makes for one import and removes again, never a project'],
  'src/core/marketplace-publish.mjs': [1, 'a worca-owned clone of a marketplace repository, hook-free'],
  'src/core/plugin-repo.mjs': [2, 'a worca-owned bare cache of a plugin repository (--git-dir), no work tree'],
  'src/core/plugin-inventory.mjs': [1, 'git archive from the same worca-owned bare cache'],
  'src/cli/container.mjs': [1, 'git config --get as the CLI user, in the folder they run worca in: plumbing, runs no command'],
  'src/cli/container-mounts.mjs': [1, 'trackedFiles(): env from guardedGitEnv'],
};

// file → [count, why]: the runGit calls that skip the guard. Each is plumbing that runs no program a repository can name, for a
// caller that would take a refused config for an answer about the folder, or that makes the call for each of many runs.
const UNGUARDED = {
  'src/core/in-base.mjs': [1, 'for-each-ref / merge-base, with GIT_NO_LAZY_FETCH (a partial clone would run its ssh command to fetch a missing commit): a refusal would read as "not merged"'],
  'src/core/git-lock.mjs': [1, 'symbolic-ref / rev-parse: a refusal would leave a stale lock in place for good'],
  'src/core/worktree-registry.mjs': [1, 'plainGit(): rev-parse of one full ref name (no object is read, so nothing is fetched), worktree list, and config --remove-section right after the guarded update-ref that deleted the branch'],
  'src/core/workspace-import.mjs': [1, 'rev-parse, no optional locks: a refusal would read as "not a git repository"'],
};

function* files(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* files(p);
    else if (/\.(mjs|js|cjs)$/.test(e.name)) yield p;
  }
}

function outsideComments(src, matches) {
  const comments = [];
  acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true, onComment: (_block, _text, start, end) => comments.push([start, end]) });
  return matches.filter(({ index }) => !comments.some(([start, end]) => start <= index && index < end));
}

function countIn(re) {
  const found = {};
  for (const f of files(join(ROOT, 'src'))) {
    const src = readFileSync(f, 'utf8');
    const matches = [...src.matchAll(re)];
    const n = matches.length && outsideComments(src, matches).length;
    if (n) found[relative(ROOT, f).split('\\').join('/')] = n;
  }
  return found;
}
const counts = (table) => Object.fromEntries(Object.entries(table).map(([f, [n]]) => [f, n]));

test('no raw git spawn outside git-guard and the listed, reviewed call sites', () => {
  assert.deepEqual(countIn(RAW), counts(ALLOWED), 'a new raw git spawn: use runGit (src/core/git-run.mjs), or add it to ALLOWED with why it is safe');
});

test('a call named only in a comment does not count; a call beside comment-like text does', () => {
  const src = "// execFile('git', a)\n/* spawn('git', b) */\nconst glob = 'src/*'; execFile('git', c); const url = 'https://x'; spawn('git', d);\nconst end = '*/';\n";
  assert.deepEqual(outsideComments(src, [...src.matchAll(RAW)]).map((m) => src.slice(m.index).match(/, (\w)\)/)[1]), ['c', 'd']);
});

test('a runGit call skips the guard only where it is listed, with why', () => {
  const { 'src/core/git-run.mjs': own, ...found } = countIn(/\bguard:\s*false\b/g);   // the module that has the option
  assert.deepEqual(found, counts(UNGUARDED), 'a new `guard: false`: leave the guard on, or add it to UNGUARDED with why it is safe');
});

test('every `worktree add` goes through guardedWorktreeAdd', () => {
  const hits = [];
  for (const f of files(join(ROOT, 'src'))) {
    const rel = relative(ROOT, f).split('\\').join('/');
    if (rel === 'src/core/git-guard.mjs') continue;
    if (/['"`]worktree['"`]\s*,\s*['"`]add['"`]/.test(readFileSync(f, 'utf8'))) hits.push(rel);
  }
  assert.deepEqual(hits, []);
});
