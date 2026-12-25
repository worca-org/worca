// src/core/exec-env/git-transfer.mjs
// Code in/out for the e2b execution environment, without any GitHub credential:
// a bundle of the run branch is cloned in the sandbox; changes come back as binary
// patches of tree diffs and are applied to the local worktree (commits stay local).
import { execFile } from 'node:child_process';
import { isDeepStrictEqual, promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readlink, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { shq } from './shell.mjs';
import { mapLimit, sleep } from '../async-util.mjs';
import { ENGLISH_GIT, notSeenBy } from '../git-available.mjs';
import { guardedGitEnv, withGitConfig } from '../git-guard.mjs';
import { clearStaleGitLocks } from '../git-lock.mjs';
import { appendRegularFile, copyRegularFile, readRegularText } from '../regular-file.mjs';
import { parseJsonOr } from '../json-file.mjs';
import { DEFAULT_SECRET_PATHS, HISTORY_ADDED_ARGS, HISTORY_REMEDY, isSecretPath } from '../secret-paths.mjs';

const execFileP = promisify(execFile);
const MAX_BUFFER = 256 * 1024 * 1024;
// Every call runs in the run's worktree, so it gets git-guard's env (security G2); `env` stands in for it (inScratch).
export const git = async (args, cwd, { env, input } = {}) => {
  const run = execFileP('git', args, { cwd, maxBuffer: MAX_BUFFER, env: env ?? await guardedGitEnv(cwd) });
  if (input !== undefined) { run.child.stdin.on('error', () => {}); run.child.stdin.end(input); }   // git may end before it has read it all
  return (await run).stdout;
};
const namesIn = (out) => out.split('\0').filter(Boolean);
const gitDirOf = async (worktreeDir) => (await git(['rev-parse', '--absolute-git-dir'], worktreeDir)).trim();
/** The list of the links that steps made behind the project's own (hostRunChanges `links`), each name between two NULs, so
 *  that one a full disk cut short does not run into the next. In the worktree's own git folder: it lasts as long as the worktree, no sandbox reaches it, and no commit has it. */
const notedLinksFile = async (worktreeDir) => join(await gitDirOf(worktreeDir), 'worca-links');
/** What a git call prints, or nothing where git ends with 1: its word for "none found". */
const orNothing = (call) => call.catch((err) => { if (err?.code === 1) return ''; throw err; });

/** Bundle the worktree's branch (or HEAD when detached). */
export async function createSourceBundle({ worktreeDir, outFile }) {
  const branch = (await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], worktreeDir).catch(() => '')).trim() || null;
  const head = (await git(['rev-parse', 'HEAD'], worktreeDir)).trim();
  await mkdir(dirname(outFile), { recursive: true });
  await git(['bundle', 'create', outFile, branch ? `refs/heads/${branch}` : 'HEAD'], worktreeDir);
  return { branch, head, file: outFile };
}

/** Every regular file under `p`. `p` itself may be a symlink (a skill dir worca linked in, run-context.mjs `mountSkills`); a
 *  link found below it is followed only while its real path stays inside p's real path, so a link planted in a mount
 *  never pulls a file from elsewhere on the host into an upload. `onSkip(path)` hears about each link it refused. */
export async function walkFiles(p, { onSkip = () => {} } = {}) {
  let root; try { root = await realpath(p); } catch { return []; }
  const out = [];
  const walk = async (q, top) => {
    if (!top) {
      let real; try { real = await realpath(q); } catch { return; }
      if (real !== root && !real.startsWith(root + sep)) { onSkip(q); return; }
    }
    let st; try { st = await stat(q); } catch { return; }
    if (st.isFile()) { out.push(q); return; }
    if (!st.isDirectory()) return;
    for (const e of await readdir(q)) await walk(join(q, e), false);
  };
  await walk(p, true);
  return out;
}

/** What a fresh clone of the branch lacks: dirty + untracked (non-ignored) files (`files`,
 *  sent as they are: a symlink travels as a symlink, never as what it points at), the
 *  injected/extra paths (`mounts`, relative to the worktree, e.g. the memory mount, skills,
 *  graphify-out/ which ignores itself; sent dereferenced), and the deletions to replay.
 *  A file or mount path matching `secretPaths` (secret-paths.mjs) stays on this machine and is listed in `masked`.
 *  A committed one (in HEAD, so in the git bundle already) is listed in `trackedSecrets` to warn about, never masked,
 *  so the sandbox clone still equals git. One the branch's history added and a later commit deleted is in the bundle
 *  too, in its older commits: `historySecrets` (audit 2.9). */
export async function overlayFiles({ worktreeDir, injected = [], onSkip, secretPaths = DEFAULT_SECRET_PATHS }) {
  const z = (s) => s.split('\0').filter(Boolean);
  // Against HEAD, not the index: worca stages after each step, and what is staged is no change to the index. `ls-files`
  // alone looks through a link in the place of a folder. No answer is no "nothing changed": the sandbox would start without the work.
  const sinceHead = async (filter) => z(await git(['diff', '--no-renames', '--ignore-submodules=dirty', '--name-only', '-z', `--diff-filter=${filter}`, 'HEAD'], worktreeDir));
  // From the index as well: a file that the run made and somebody deleted here is not in HEAD.
  const letGo = [...new Set([...await sinceHead('D'), ...z(await git(['ls-files', '-z', '--deleted'], worktreeDir))])];
  const there = await mapLimit(letGo, 16, (f) => hostEntry(worktreeDir, f));   // one that was only `rm --cached` still stands here
  const deleted = letGo.filter((_, i) => !there[i] || there[i].isDirectory());
  const roots = injected.map((rel) => relative(worktreeDir, resolve(worktreeDir, rel)).split(sep).join('/')).filter((r) => r && !r.startsWith('..'));
  const underMount = (f) => roots.some((r) => isIn(f, r));
  const secret = (f) => isSecretPath(f, secretPaths);
  const masked = new Set();
  const keep = (f) => { if (!secret(f)) return true; masked.add(f); return false; };
  // A mount (a symlinked skill dir) goes in whole below; its own path must not also arrive as a symlink.
  const files = [...z(await git(['ls-files', '-z', '--others', '--exclude-standard'], worktreeDir)), ...await sinceHead('d')]
    .filter((f) => !underMount(f) && keep(f));
  const mounts = new Set();
  for (const rel of injected) {
    for (const abs of await walkFiles(resolve(worktreeDir, rel), { onSkip })) {
      const r = relative(worktreeDir, abs);
      if (r && !r.startsWith('..')) { const p = r.split(sep).join('/'); if (keep(p)) mounts.add(p); }
    }
  }
  const head = async (args) => { try { return z(await git(args, worktreeDir)); } catch { return []; } };   // no commit yet
  // What the bundle carries is HEAD and its history: a secret only staged is not in it (it is masked above), only a
  // committed one, also one a later commit deleted.
  const inHead = new Set(await head(['ls-tree', '-r', '-z', '--name-only', 'HEAD']));
  const everAdded = (await head([...HISTORY_ADDED_ARGS, 'HEAD'])).map((f) => f.replace(/^\n+/, '')).filter(Boolean);
  const trackedSecrets = [...inHead].filter(secret);
  const historySecrets = everAdded.filter((f) => !inHead.has(f) && secret(f));
  return { files: [...new Set(files)].sort(), mounts: [...mounts].sort(), deleted: deleted.sort(),
    masked: [...masked].sort(), trackedSecrets: [...new Set(trackedSecrets)].sort(), historySecrets: [...new Set(historySecrets)].sort() };
}

/** The run-log lines for overlayFiles' `masked`, `trackedSecrets` and `historySecrets`: each list named once, paths only. */
export function overlaySecretLines({ masked = [], trackedSecrets = [], historySecrets = [] }) {
  const lines = [];
  if (masked.length) {
    lines.push({ level: 'warn', text: `sandbox upload: ${masked.length} secret file${masked.length === 1 ? '' : 's'} kept on this machine: ${masked.join(', ')}` });
  }
  if (trackedSecrets.length) {
    const one = trackedSecrets.length === 1;
    lines.push({ level: 'warn', text: `sandbox upload: ${trackedSecrets.length} committed file${one ? ' looks' : 's look'} like ${one ? 'a secret' : 'secrets'} and `
      + `reach${one ? 'es' : ''} the sandbox with the git history: ${trackedSecrets.join(', ')}. ${HISTORY_REMEDY}` });
  }
  if (historySecrets.length) {
    const one = historySecrets.length === 1;
    lines.push({ level: 'warn', text: `sandbox upload: ${historySecrets.length} file${one ? '' : 's'} that look${one ? 's' : ''} like ${one ? 'a secret was' : 'secrets were'} deleted from the branch `
      + `but ${one ? 'is' : 'are'} still in its older commits, which reach the sandbox with the git history: ${historySecrets.join(', ')}. ${HISTORY_REMEDY}` });
  }
  return lines;
}

/** tar.gz of `files` (relative to `cwd`). `dereference` (-h) copies a symlinked skill's content;
 *  without it a symlink is archived as a symlink. COPYFILE_DISABLE: macOS tar would otherwise add an
 *  AppleDouble `._<name>` member for every file with extended attributes, which GNU tar in the
 *  sandbox extracts as real files. */
export async function makeTarGz({ cwd, files, outFile, dereference = true }) {
  const list = `${outFile}.list`;
  await writeFile(list, files.join('\0'));
  try {
    await execFileP('tar', [dereference ? '-czhf' : '-czf', outFile, '-C', cwd, '--null', '-T', list],
      { maxBuffer: MAX_BUFFER, env: { ...process.env, COPYFILE_DISABLE: '1' } });
  } finally { await rm(list, { force: true }); }
}

// Three settings of the person would make git do other than the patch and the files here say: names composed anew (a pattern
// matches nothing), attributes taken from a commit, and links written as files (inScratch only: the worktree is theirs).
const APPLY = ['-c', 'core.precomposeunicode=false', '-c', 'attr.tree=', 'apply', '--binary', '--whitespace=nowarn'];
const only = (way, paths) => paths.map((rel) => `--${way}=${rel.replace(/[\\*?[\]]/g, '\\$&')}`);   // git reads a pattern
/** `names` in groups that one command line takes (a Windows one is the shortest). */
function* commandLines(names) {
  const most = process.platform === 'win32' ? 20_000 : 60_000;
  let some = []; let size = 0;
  for (const name of names) {
    some.push(name); size += name.length;
    if (size >= most) { yield some; some = []; size = 0; }
  }
  if (some.length) yield some;
}
/** The name git on this machine gives a file it finds at `rel`, as a function for these `paths`. A Mac's git composes what it
 *  reads from the disk and from its command line (`core.precomposeunicode`: `e` and an accent become one letter), but not a
 *  name in a patch or a list. Which letters it composes is its own table, neither NFC nor NFD, so git itself is asked. */
async function gitNames(worktreeDir, paths) {
  const names = new Map();
  const parts = process.platform === 'darwin' ? paths.filter((p) => /[^\0-\x7f]/.test(p)) : [];
  for (const some of commandLines(parts)) {
    const out = (await git(['check-attr', '-z', 'filter', '--', ...some], worktreeDir)).split('\0');   // it says each name again
    some.forEach((p, i) => names.set(p, out[i * 3]));
  }
  return (p) => names.get(p) ?? p;
}
const isAttributes = (rel) => fold(rel).split('/').at(-1) === '.gitattributes';
/** What the patch does to a path that it makes, takes away or gives another mode, as `[verb, mode, path]`. git breaks a name at
 *  a line break here. */
async function modeChanges(worktreeDir, patchFile) {
  return (await git(['apply', '--summary', patchFile], worktreeDir)).split('\n')
    .flatMap((l) => { const [, verb, mode, path] = /^ (create|delete|mode change) (?:mode |[0-7]+ => )([0-7]+)(?: (.*))?$/s.exec(l) ?? []; return verb ? [[verb, mode, path]] : []; });
}
/** Those of `paths` that the patch takes away to make room at one of `tops`, the folder they are in now: `d/x` for a file or a
 *  link `d`, and for `D` where the disk takes that for `d`. Throws for a patch that also puts something there, which no tree
 *  can hold, and for a folder in the place of a `.gitattributes`, which has to come last (applyPatch). */
async function makingRoom({ worktreeDir, patchFile, paths, tops = paths }) {
  const named = Map.groupBy(tops, fold);
  const isSame = async (one, two) => { const [a, b] = [await hostEntry(worktreeDir, one), await hostEntry(worktreeDir, two)]; return !!a && !!b && a.dev === b.dev && a.ino === b.ino; };
  const below = [];
  for (const path of paths) for (let up = dirname(path); up !== '.'; up = dirname(up)) {
    for (const top of named.get(fold(up)) ?? []) if (top === up || await isSame(up, top)) below.push({ path, top });
  }
  if (!below.length) return [];
  const gone = new Set();
  for (const [verb, , path] of (await modeChanges(worktreeDir, patchFile)).sort(([a], [b]) => (a < b) - (a > b))) gone[verb === 'delete' ? 'add' : 'delete'](path);
  const wrong = below.find(({ path, top }) => !gone.has(path) && (!gone.has(top) || isAttributes(top)));
  if (wrong) throw new Error(`the patch has ${wrong.path} below ${wrong.top}, which is no folder in it`);
  return [...new Set(below.filter(({ path }) => gone.has(path)).map(({ path }) => path))];
}
/** Apply a sandbox patch (`paths`: patchPaths, `links`: hostRunChanges) to the host worktree; --check first so a failure changes
 *  nothing. What the check of a later step counts on is noted before anything is written: should that fail, nothing comes home.
 *  git apply refuses `..`, `.git/` and beyond-symlink paths (the sandbox is untrusted).
 *  The patch's `.gitattributes` files come last: git reads such files as it goes, some before and some after it has written
 *  them, and it would not write what was checked (patchedStates). Not those that make room: nothing else is left there. */
export async function applyPatch({ worktreeDir, patchFile, paths, links = [] }) {
  await git([...APPLY, '--check', patchFile], worktreeDir);
  const room = new Set(await makingRoom({ worktreeDir, patchFile, paths }));
  const last = paths.filter((p) => isAttributes(p) && !room.has(p));
  if (links.length) await appendRegularFile(await notedLinksFile(worktreeDir), `\0${links.join('\0')}\0`);
  const takeBack = last.length ? await keepInIndex({ worktreeDir, patchFile, paths: last }) : null;
  try {
    await git([...APPLY, ...only('exclude', last), patchFile], worktreeDir);
    if (last.length) await git([...APPLY, ...only('include', last), patchFile], worktreeDir);
  } catch (err) { await takeBack?.(); throw err; }
}
// ── files the host runs or loads later (the sandbox is untrusted; plans/security-evaluation E2) ──
// Paths compare case-folded and NFC: on a case-insensitive or normalising file system `.Husky/pre-commit` lands in
// `.husky/`. Through upper case, because macOS takes the long s of `.cur\u017for` for an `s` and lower case alone keeps it;
// in parts until then, because a long s has no letter of its own with an accent, as the `s` it becomes has.
// Then without the characters an HFS+ disk does not see in a name (git's own list for `.git`). Until then they stay: marks on
// their two sides do not change places. What is left is folded once more, for a letter and an accent that meet now.
// A patch never reaches `.git/` (git apply refuses it), so git config, and with it every filter, diff and
// merge driver a `.gitattributes` line can name, stays the host's own. Which file goes through one is the patch's word
// (attributeChanges).
const oneCase = (s) => s.normalize('NFD').toLowerCase().toUpperCase().toLowerCase().normalize('NFC');
const fold = (s) => oneCase(oneCase(String(s)).replace(/[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g, '')).replace(/^\.\//, '');
/** Whether `p` is the folder `dir` ('': the worktree itself) or lies below it. To compare names, both folded. */
const isIn = (p, dir) => dir === '' || p === dir || p.startsWith(`${dir}/`);
/** Where repositories keep git hooks that tools install and run (husky, lefthook, pre-commit, plain hook dirs). */
const HOOK_DIRS = new Set(['.husky', '.githooks', '.git-hooks', 'githooks', '.hooks', '.lefthook']);
const HOOK_ROOT_FILES = /^(?:\.?lefthook(?:-local)?\.(?:ya?ml|toml|json)|\.pre-commit-(?:config|hooks)\.ya?ml|\.huskyrc(?:\.(?:json|c?js|ya?ml))?|husky\.config\.c?js|\.?simple-git-hooks\.(?:json|c?js))$/;
/** package.json keys a hook manager reads at commit time (husky 4, simple-git-hooks, pre-commit). */
const PACKAGE_HOOK_KEYS = ['husky', 'simple-git-hooks', 'pre-commit'];
/** True for a repo-relative path that configures or holds git hooks: a hook directory, a root hook config, or anything
 *  under the repo's own `core.hooksPath` (`hooksPath`, repo-relative, '' when unset). */
export function isHookPath(rel, hooksPath = '') {
  const p = fold(rel); const h = fold(hooksPath);
  if (HOOK_DIRS.has(p.split('/')[0])) return true;
  if (!p.includes('/') && HOOK_ROOT_FILES.test(p)) return true;
  return !!h && isIn(p, h);
}
/** Agent CLI config folders, at any depth: Claude Code's settings (hooks, statusLine, apiKeyHelper, env, plugins, the
 *  local MCP approvals), agents, commands and skills (their frontmatter can carry hooks); Cursor's, Codex's and
 *  Gemini's hooks, MCP servers and permissions. A local step, a resume on Local or the user's own CLI loads them. */
const AGENT_CONFIG_DIRS = new Set(['.claude', '.cursor', '.codex', '.gemini', '.agents', '.qwen']);
/** True for a path an agent CLI on this machine loads as config: under an AGENT_CONFIG_DIRS folder, or the repository's
 *  Copilot CLI hooks (`.github/hooks/`). */
export function agentConfigPath(rel) {
  const segs = fold(rel).split('/');
  return segs.slice(0, -1).some((s) => AGENT_CONFIG_DIRS.has(s)) || isCopilotHook(segs);
}
const isCopilotHook = (segs) => segs[0] === '.github' && segs[1] === 'hooks' && segs.length > 2;
/** What the agent CLIs load by themselves from the folders of an agent config folder, and the names they know right in it. A
 *  skill can have hooks of its own. IN_SKILLS: the same, in a folder of skills. PLUGIN_PART: the rest of what a skill brings
 *  along that is a plugin too (it has a manifest, isPlugin); any other skill has its own use for a folder `commands`. A name
 *  can have a line break. */
const LOADED_BELOW = /^\.\w+\/(?:(?:hooks|plugins|extensions|workflows|policies|environments)\/.+|(?:agents|commands)\/.+\.(?:md|toml)|skills\/(?:[^/]+\/)?(?:skill\.md|\.\w+-plugin\/.+|hooks\/hooks\.json))$|^\.codex\/rules\/.+\.rules$/s;
const LOADED_NAMES = /^\.\w+\/(?:(?:settings(?:\.local)?|hooks|mcp|mcp_config|cli|environment|worktrees|sandbox|permissions|launch|scheduled_tasks)\.json|config\.toml|\.env)$/;
const IN_SKILLS = /^\.\w+\/skills\/.+\/(?:skill\.md|\.\w+-plugin\/.+|hooks\/hooks\.json)$/s;
const PLUGIN_PART = /^\.\w+\/skills\/[^/]+\/(?:(?:agents|commands|output-styles)\/.+\.(?:md|toml)|skills\/.+\/skill\.md|(?:monitors|workflows|bin)\/.+|(?:\.?mcp|\.lsp|settings)\.json)$/s;
const isPlugin = (dir) => ['.claude-plugin', '.codex-plugin', '.cursor-plugin'].some((n) => existsSync(join(dir, n)));
const isPage = (rel) => /\.(?:mdc?|txt)$/.test(fold(rel));
/** agentConfigPath for a file the project itself has elsewhere and links to from there. Then its place says less: pages and
 *  code of the project come home (`.claude/skills/api` to a package), and what a CLI loads does not. Right in the config
 *  folder that is every file but a page (`.claude/statusline.sh`). Where the link leads to a folder it lies in itself
 *  (`self`: `.claude` to `.`, a skill repository linked in as its own skill), every file of the project has such a name, so
 *  only the places the CLIs know count. */
function loadedPath(root, rel, self) {
  const segs = fold(rel).split('/');
  return isCopilotHook(segs) || segs.some((s, i) => {
    if (!AGENT_CONFIG_DIRS.has(s)) return false;
    const at = segs.slice(i).join('/');
    if (PLUGIN_PART.test(at) && isPlugin(join(root, ...rel.split('/').slice(0, i + 3)))) return true;
    return LOADED_BELOW.test(at) || LOADED_NAMES.test(at) || (!self && (IN_SKILLS.test(at) || (i === segs.length - 2 && !isPage(at))));
  });
}
/** Files only a person runs later (worca never does): they come home, with a line to review them first. */
const REVIEW_RULES = [
  [(segs) => segs[0] === '.vscode' && segs.length > 1, 'VS Code workspace config: its tasks and settings can run commands once the folder is opened'],
  [(segs) => segs[0] === '.devcontainer' && segs.length > 1, 'dev container config: its commands run when the folder is opened in a container'],
  [(segs) => segs[0] === '.github' && segs[1] === 'workflows' && segs.length > 2, 'a GitHub Actions workflow: it runs on GitHub once the branch is pushed'],
  [(segs) => segs.at(-1) === '.envrc', 'direnv runs it in a shell that enters the folder (after `direnv allow`)'],
  [(segs) => segs.at(-1) === '.npmrc', 'npm reads it on every npm command (script-shell, node-options)'],
  [(segs) => ['mise.toml', '.mise.toml', 'mise.local.toml', '.mise.local.toml'].includes(segs.at(-1)), 'mise runs its hooks and tasks in a shell that enters the folder'],
];
const LINKED_IN_REASON = 'your agent configuration links to files this step changed: an agent or a hook of yours can run them';
const reviewReason = (rel) => { const segs = fold(rel).split('/'); return REVIEW_RULES.find(([t]) => t(segs))?.[1] || null; };
/** Files whose content decides: any `package.json` (below an agent config folder it is that), and the root `.mcp.json`. */
const isPackageJson = (rel) => fold(rel).split('/').at(-1) === 'package.json' && !agentConfigPath(rel);
/** Why worca keeps a file of the run's own folders out, which come home without a patch, or null: a link of the project
 *  can lead there, now or later, and a CLI would load it. A repository's own folder (git apply refuses it in a patch) names
 *  commands git runs for a mere `git status` there. */
export function runFileRefusal(rel, data = '') {
  if (fold(rel).split('/').includes('.git')) return 'git runs the commands a repository\'s settings name';
  if (agentConfigPath(rel)) return 'agent CLIs load such files as their configuration';
  const pkg = isPackageJson(rel) ? parseJson(String(data)) : null;
  return pkg && PACKAGE_HOOK_KEYS.some((k) => Object.hasOwn(pkg, k)) ? 'it configures git hooks' : null;
}
const isMcpJson = (rel) => fold(rel) === '.mcp.json';
/** A name of each kind the rules know below some folder (`skill.md` stands for all a CLI loads from a skill, `.mcp.json` for a
 *  plugin's parts): two folders that get the same answers for all of them get the same answers for every name. */
const BELOW = ['x', 'x.md', 'x.rules', 'settings.json', 'hooks.json', '.mcp.json', 'skill.md', 'x/skill.md', 'hooks/x', 'rules/x.rules'];
/** The names the rules are asked about for a link at `rel`: its own, and what this machine can read through it. */
const linkNames = (rel, hooksPath) => [rel, ...BELOW.map((n) => `${rel}/${n}`), ...(isIn(fold(hooksPath), fold(rel)) ? [`${hooksPath}/x`] : [])];
const numstatPaths = (out) => out.split('\0').map((t) => t.replace(/^[\d-]+\t[\d-]+\t/, '')).filter(Boolean);
/** Every path a patch touches, as git apply itself reads it. In worca's own diff an entry has one name (diffScript: no
 *  renames). In a patch changed inside the sandbox it can take a file from one name to another, with or without a word
 *  about it: git lists the new name, and the old one only for the reverse patch (`-R`). Throws for that. */
export async function patchPaths({ worktreeDir, patchFile }) {
  const [now, was] = await Promise.all([[], ['-R']].map(async (way) => numstatPaths(await git(['apply', ...way, '--numstat', '-z', patchFile], worktreeDir)).sort()));
  if (!isDeepStrictEqual(now, was)) throw new Error('the patch takes a file from one name to another, which worca never asks the sandbox for');
  return [...new Set(now)];                                  // a file that becomes a link is two entries
}
/** The folder `rel` of `root` ('': the top) by its name on the disk, which may take other letters for it too; null where none is
 *  there, or only through a link. */
async function diskFolder(root, rel) {
  if (!rel) return '';
  const real = relIn(await realpath(root), await realpath(join(root, rel)).catch(() => null));
  return real !== null && fold(real) === fold(rel) ? real : null;
}
/** What stands at `rel` itself on this machine (lstat), or null. As for git, that is nothing where a folder above it is a link:
 *  a patch that puts a real folder in the place of `latest` makes `latest/a` new, whatever the link led to. */
async function hostEntry(worktreeDir, rel) {
  return await diskFolder(worktreeDir, folderOf(rel)) !== null ? lstat(join(worktreeDir, rel)).catch(() => null) : null;
}
/** The touched `paths` that may be symbolic links once the patch is applied: those it makes one (`git apply --summary`), and
 *  those that are one on this machine now. The summary breaks a name at a line break, so such a name counts too. */
async function maybeLinks({ worktreeDir, patchFile, paths }) {
  const made = new Set((await modeChanges(worktreeDir, patchFile)).filter(([verb, mode]) => verb !== 'delete' && (parseInt(mode, 8) & 0o170000) === 0o120000).map(([, , p]) => p));
  const onHost = await mapLimit(paths, 16, async (p) => (await lstat(join(worktreeDir, p)).catch(() => null))?.isSymbolicLink());
  return paths.filter((p, i) => made.has(p) || p.includes('\n') || onHost[i]);
}
/** The repository's own `core.hooksPath`, relative to the worktree; '' when unset or outside it. Hooks run on this machine
 *  at the next commit or push, so a sandbox may never change them. */
async function ownHooksPath(worktreeDir) {
  // The guard's own core.hooksPath is command scope; the repository's value is the one a later commit uses.
  const scoped = (await git(['config', '--show-scope', '--get-all', 'core.hooksPath'], worktreeDir).catch(() => '')).split('\n');
  const hooksPath = (scoped.filter((l) => l && !l.startsWith('command\t')).pop() || '').replace(/^[^\t]*\t/, '').trim();
  if (!hooksPath) return '';
  const at = resolve(worktreeDir, hooksPath);
  return relIn(worktreeDir, at) ?? relIn(await realpath(worktreeDir), (await followLinks('/', at)).end) ?? '';
}
const parseJson = (text) => parseJsonOr(text, null, { accept: 'record' });
/** The names of `now` (an object, or nothing) that `was` lacks or holds differently. Removals are not changes. */
const changedNames = (was, now) => (now && typeof now === 'object' ? Object.keys(now) : [])
  .filter((n) => !was || typeof was !== 'object' || !Object.hasOwn(was, n) || !isDeepStrictEqual(was[n], now[n]));
/** What the check runs git with, so that it starts no filter program: `programs`, the names of the filters that have one in any
 *  git config here (the repository's too: worca's own git leaves that one out, the person's does not), and `env`, without them. */
async function withoutFilters(worktreeDir) {
  const set = namesIn(await orNothing(git(['config', '-z', '--get-regexp', '^filter\\..*\\.(clean|smudge|process)$'], worktreeDir)));
  const programs = new Set(set.filter((l) => !l.endsWith('\n')).map((l) => l.split('\n')[0]).map((key) => key.slice('filter.'.length, key.lastIndexOf('.'))));
  const off = [...programs].flatMap((n) => [...['clean', 'smudge', 'process'].map((k) => [`filter.${n}.${k}`, '']), [`filter.${n}.required`, 'false']]);
  return { programs, env: withGitConfig(await guardedGitEnv(worktreeDir), [...off, ['attr.tree', '']]) };
}
const folderOf = (rel) => rel.slice(0, Math.max(0, rel.lastIndexOf('/')));
/** Every folder on the way to one of `paths`, the top one ('') too. */
const foldersOf = (paths) => {
  const found = new Set();
  for (const rel of paths) for (let at = folderOf(rel); !found.has(at); at = folderOf(at)) found.add(at);
  return [...found];
};
/** The `.gitattributes` git finds in the folder `rel` of `root`, by its name on the disk; null for none. */
async function attributesIn(root, rel) {
  const dir = await diskFolder(root, rel);
  const at = dir === null ? null : await lstat(join(root, dir, '.gitattributes')).catch(() => null);
  if (!at?.isFile() && !at?.isSymbolicLink()) return null;
  const names = (await readdir(join(root, dir))).filter(isAttributes);
  return join(dir, names.includes('.gitattributes') ? '.gitattributes' : names[0]);
}
const MAX_SPELLED = 5_000_000;   // characters: 20,000 files below a folder in other letters stay far under it
/**
 * The names a commit made on this machine can have for the files of a patch (`paths`). `name(p)`: gitNames. `all(p)`: that one,
 * and every one that takes the letters of a folder, or of the file, from the disk, the index or another path of the patch.
 * Many disks take `SRC` for `src`, some a long s for an `s`: the first one there names the folder. It throws when these other
 * names pass MAX_SPELLED together: git is asked about each, and a sandbox could make them without end. `tracked`: the names in
 * the index.
 */
async function spellings({ worktreeDir, paths }) {
  const tracked = namesIn(await git(['ls-files', '-z', '--cached'], worktreeDir));
  const folders = foldersOf(paths);
  const onDisk = (await mapLimit(folders, 16, (rel) => diskFolder(worktreeDir, rel))).filter(Boolean);
  const name = await gitNames(worktreeDir, [...new Set([...paths, ...folders, ...onDisk])]);
  const files = [...tracked, ...paths.map(name)];
  const known = Map.groupBy(new Set([...foldersOf(files), ...files, ...onDisk.map(name)]), fold);
  const settled = new Set(tracked); for (const p of paths) settled.delete(p);
  let room = MAX_SPELLED;
  const ways = new Map([['', ['']]]);                        // a name to every way to write it, each folder worked out once
  const waysOf = (rel) => {
    if (ways.has(rel)) return ways.get(rel);
    const last = rel.slice(rel.lastIndexOf('/') + 1);
    const found = [...new Set([rel, ...waysOf(folderOf(rel)).map((dir) => (dir ? `${dir}/${last}` : last)), ...known.get(fold(rel)) ?? []])];
    for (const way of found) if (way !== rel) room -= way.length;
    if (room < 0) throw new Error(`${rel} and other names in the patch are written in too many ways, in other letters or accents. Run a task that needs these files with the Local execution environment`);
    ways.set(rel, found);
    return found;
  };
  const all = (p) => (settled.has(p) ? [p] : waysOf(name(p)));
  return { tracked, name, all };
}
/**
 * `fn({ dir, patch, written, env })` with a scratch work tree `dir` of the worktree's repository: what this machine has at `rels`
 * (a link as a link), and the `.gitattributes` files that count there and at `also`. So git writes a file here as it would there
 * (line ends, encoding), and the worktree is never touched before the checks pass. `patch(paths)` applies the patch at these
 * paths alone. `written(paths, added)`: a Map to `{ here, later }`, what git does with a file there now, and what a checkout of
 * the run's commit does. That one reads the `.gitattributes` from the index: those it has now and `added`, not one the person
 * keeps out of git; and one there can say something else than on the disk (a link, another encoding, other letters in its
 * name). Each is `{ filter, encoding }`: the filter program git starts for the file, the encoding it writes it in, or ''. It
 * is asked for every name the commit can have for the file (`names`: spellings), and here for the name in the patch too, by
 * which `git apply` writes it; an answer with a doubt counts (isUnsure), and `each` has them all, to see whether one changed.
 * `env`: for git calls in `dir`, with the worktree's own index. `filters`: withoutFilters.
 */
async function inScratch({ worktreeDir, filters, names, patchFile, rels, also = [] }, fn) {
  const top = await mkdtemp(join(tmpdir(), 'worca-patched-')); const dir = join(top, 'tree');
  try {
    await mkdir(dir);
    const attributes = (await mapLimit(foldersOf([...rels, ...also].flatMap(names.all)), 16, (rel) => attributesIn(worktreeDir, rel))).filter((rel) => rel !== null);
    await mapLimit([...new Set([...rels.filter((rel) => !isAttributes(rel)), ...attributes])], 16, async (rel) => {
      const src = join(worktreeDir, rel); const dst = join(dir, rel);
      const was = await hostEntry(worktreeDir, rel);         // null: added by the patch
      if (!was) return;
      await mkdir(dirname(dst), { recursive: true });
      if (was.isSymbolicLink()) await symlink(await readlink(src), dst);
      else if (was.isFile()) await copyRegularFile(src, dst, { keepMode: true });
      else if (was.isDirectory()) await mkdir(dst, { recursive: true });   // a submodule, or a folder that makes room
    });
    // Two indexes: none, as `git apply` reads none for the attributes, and one with the `.gitattributes` files as a commit takes them.
    const env = { ...filters.env, GIT_DIR: await gitDirOf(worktreeDir), GIT_WORK_TREE: dir };
    const inNone = { ...env, GIT_INDEX_FILE: join(top, 'none') };
    const inCommit = { ...env, GIT_INDEX_FILE: join(top, 'index'), GIT_OBJECT_DIRECTORY: join(top, 'objects') };
    await mkdir(inCommit.GIT_OBJECT_DIRECTORY);
    const patch = async (paths) => {
      for (const some of commandLines(paths)) {
        const found = new Set(numstatPaths(await git(['-c', 'core.symlinks=true', ...APPLY, '--numstat', '-z', '--apply', ...only('include', some), patchFile], dir, { env: inNone })));
        // Not the name in the patch: git would find nothing there, and the change would read as none.
        const missed = some.find((rel) => !found.has(rel) || rel.includes('\ufffd'));
        if (missed !== undefined) throw new Error(missed.includes('\ufffd') ? `the name ${missed} is not UTF-8` : `git does not find ${missed} in the patch`);
      }
    };
    const input = (paths) => paths.map((p) => `${p}\0`).join('');
    const ask = async (paths, how, use) => {
      const out = (await git(['check-attr', ...how, '-z', '--stdin', 'filter', 'working-tree-encoding'], dir, { env: use, input: input(paths) })).split('\0');
      const answers = new Map(paths.map((p) => [p, { filter: '', encoding: '' }]));
      for (let i = 0; i + 2 < out.length; i += 3) {
        const [path, attribute, value] = out.slice(i, i + 3);
        if (attribute === 'filter' && filters.programs.has(value)) answers.get(path).filter = value;
        if (attribute !== 'filter' && value !== 'unspecified' && value !== 'unset') answers.get(path).encoding = value;
      }
      return answers;
    };
    const indexed = names.tracked.filter(isAttributes);
    const written = async (paths, added = []) => {
      const files = (await mapLimit([...new Set([...indexed, ...added.map(names.name)])], 16, async (rel) => (await lstat(join(dir, rel)).catch(() => null)) && rel)).filter(Boolean);
      await rm(inCommit.GIT_INDEX_FILE, { force: true });
      if (files.length) await git(['update-index', '--add', '-z', '--stdin'], dir, { env: inCommit, input: input(files) });
      const all = new Map(paths.map((p) => [p, names.all(p)]));
      const asked = [...new Set([...paths, ...[...all.values()].flat()])].sort();   // folder by folder: git reads each one's attributes once
      const here = await ask(asked, [], inNone);
      const later = await ask(asked, ['--cached'], inCommit);
      return new Map(paths.map((p) => {
        const each = [...new Set([p, ...all.get(p)])].map((n) => ({ here: here.get(n), later: (all.get(p).includes(n) ? later : here).get(n) }));
        return [p, { ...each.find(isUnsure) ?? each[0], each }];
      }));
    };
    return await fn({ dir, patch, written, env });
  } finally { await rm(top, { recursive: true, force: true }); }
}
/** How long a step waits for another git call that holds the index: a commit does while its hooks run. Not longer: a Stop does
 *  not end the wait. */
const INDEX_WAIT_MS = 15_000;
/** Puts the `.gitattributes` files of the patch (`paths`) into the index of the worktree as intent-to-add, also those git
 *  ignores: one that counts here has to be in the commit, or a checkout of it writes other files. From a scratch tree, before the
 *  patch is applied, and it throws unless git has taken each: git says nothing of a name it passes over. While another git call
 *  holds the index it waits (INDEX_WAIT_MS). Resolves to a function that takes the new ones out again. */
async function keepInIndex({ worktreeDir, patchFile, paths }) {
  const names = await spellings({ worktreeDir, paths });
  return inScratch({ worktreeDir, filters: await withoutFilters(worktreeDir), names, patchFile, rels: paths }, async ({ dir, patch, env }) => {
    await patch(paths);
    const there = await mapLimit(paths, 16, (rel) => lstat(join(dir, rel)).catch(() => null));
    const files = paths.filter((_, i) => there[i]).map(names.name);
    const had = new Set(names.tracked);
    const index = (args, rels, cwd, use) => git([...args, '--pathspec-from-file=-', '--pathspec-file-nul'], cwd, { env: { ...use, ...ENGLISH_GIT, GIT_LITERAL_PATHSPECS: '1' }, input: rels.map((rel) => `${rel}\0`).join('') });
    const takeBack = async () => {                           // the scratch tree can be gone by then
      const added = files.filter((rel) => !had.has(rel));
      if (added.length) await index(['rm', '--cached', '-f', '-q', '--ignore-unmatch'], added, worktreeDir, await guardedGitEnv(worktreeDir)).catch(() => {});
    };
    if (!files.length) return takeBack;
    for (let waited = 0, wait = 50; ; waited += wait, wait = Math.min(wait * 2, 2000)) {
      try { await index(['add', '-N', '-f'], files, dir, env); break; }
      catch (err) { if (waited >= INDEX_WAIT_MS || !/index\.lock': File exists/.test(String(err?.stderr))) throw err; }
      if (!(await clearStaleGitLocks(worktreeDir)).length) await sleep(wait);
    }
    const taken = new Set(namesIn(await git(['ls-files', '-z', '--cached'], worktreeDir)));
    const lost = files.find((rel) => !taken.has(rel));
    if (lost !== undefined) { await takeBack(); throw new Error(`git does not take ${lost} into its index`); }
    return takeBack;
  });
}
const isTwofold = ({ here, later }) => !isDeepStrictEqual(here, later);
/** Whether nobody can tell what a checkout writes: a filter program works on the file, or the two answers differ. */
const isUnsure = (how) => !!how.here.filter || isTwofold(how);
/** What git does with a file, in words (`written`). */
const howWritten = (how) => {
  const { filter, encoding } = isTwofold(how) ? how.later : how.here;
  return `${filter ? `git runs its filter ${filter} on it` : encoding ? `git writes it as ${encoding}` : 'git writes it as it is'}${isTwofold(how) ? ' after a checkout' : ''}`;
};
/** What stands at each of `rels` once the patch (`paths`) is applied, as a Map: `{ link }` with a link's target, `{ text }` of a
 *  file, `{}` when nothing does (or a folder, a submodule). `{ unsure }`, in words, for a file whose text nobody can tell: a
 *  filter program of this machine has the last word on it (and git cannot apply the patch without that), or a checkout writes
 *  another one. That is asked of a link only when it becomes a file (`links`: the paths that are, or may become, links). */
async function patchedStates({ worktreeDir, filters, spelled, patchFile, paths, rels, links = false }) {
  const states = new Map();
  if (!rels.length) return states;
  const asked = new Set(rels);
  const room = await makingRoom({ worktreeDir, patchFile, paths: paths.filter((p) => asked.has(p) || isAttributes(p)), tops: rels });
  await inScratch({ worktreeDir, filters, names: await spelled(), patchFile, rels: [...new Set([...rels, ...room])] }, async ({ dir, patch, written }) => {
    const unsure = new Map([...await written(rels)].filter(([, how]) => isUnsure(how)).map(([rel, how]) => [rel, { unsure: howWritten(how) }]));
    if (!links) for (const [rel, state] of unsure) states.set(rel, state);
    const left = rels.filter((rel) => !states.has(rel));
    await patch([...new Set([...room, ...left])]);
    await mapLimit(left, 16, async (rel) => {
      const at = join(dir, rel);
      const now = await lstat(at).catch((err) => { if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null; throw err; });
      if (now?.isSymbolicLink()) states.set(rel, { link: await readlink(at) });
      else states.set(rel, now?.isFile() ? unsure.get(rel) ?? { text: await readRegularText(at) } : {});
    });
  });
  return states;
}
/**
 * What the patch's `.gitattributes` files change: the files of the project and the patch that git writes another way once
 * they are in place, as a Map to the way (howWritten): in another encoding, or through a filter program of this machine. In
 * the worktree nothing changes yet, but the next checkout of the branch writes such a file, and what it says then nobody has
 * checked. Throws where a filter program works on a `.gitattributes` (a checkout reads what it made of the file), and for one
 * in other letters than git writes it, or than the index has it or a folder on its way: some disks take both for one file,
 * the index does not.
 */
async function attributeChanges({ worktreeDir, filters, spelled, patchFile, paths }) {
  const rels = paths.filter(isAttributes);
  if (!rels.length) return new Map();
  const listed = namesIn(await git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], worktreeDir));
  const files = [...new Set([...paths, ...listed])];
  const names = await spelled();
  return inScratch({ worktreeDir, filters, names, patchFile, rels, also: files }, async ({ dir, patch, written }) => {
    const was = await written(files);
    await patch(rels);
    const now = await written(files, rels);
    const changed = [...now].filter(([path, how]) => !isDeepStrictEqual(how.each, was.get(path).each));
    const filterOf = (path) => now.get(path).here.filter || now.get(path).later.filter;
    const odd = [...rels, ...changed.map(([path]) => path)].find((path) => isAttributes(path) && filterOf(path));
    if (odd !== undefined) throw new Error(`git runs its filter ${filterOf(odd)} on ${odd}, and a checkout reads what comes out of it`);
    const isLink = await mapLimit(changed, 16, async ([path]) => (await hostEntry(worktreeDir, path))?.isSymbolicLink());   // written as it is
    const there = await mapLimit(rels, 16, (rel) => lstat(join(dir, rel)).catch(() => null));
    const stay = rels.filter((_, i) => there[i]);
    const asGit = [...new Set([...paths.map(names.name), ...listed])];
    const known = Map.groupBy([...foldersOf(asGit), ...asGit.filter(isAttributes)], fold);
    const twice = stay.map(names.name).find((rel, i, all) => !/(^|\/)\.gitattributes$/.test(rel) || all.indexOf(rel) !== i || [...foldersOf([rel]), rel].some((n) => known.get(fold(n)).length > 1));
    if (twice !== undefined) throw new Error(`${twice} has its name in other letters or accents than git or the project writes it, so a checkout can miss it. Run a task that needs this file with the Local execution environment, or give the file and its folders one spelling first`);
    return new Map(changed.filter((_, i) => !isLink[i]).map(([path, how]) => [path, howWritten(how)]));
  });
}
const hostText = async (worktreeDir, rel) => { try { return await readRegularText(join(worktreeDir, rel), { follow: true }); } catch { return null; } };

const linkText = (abs) => readlink(abs).catch(() => null);
/** Where a link in the folder `dir` that says `target` ends, link by link: `way`, every place it passes, the end included (a
 *  folder left again by `..` matters too, once it is a link), and `end`, there or not, null for a loop. All absolute; `dir`
 *  and `end` below no link. `textOf`: what a link at a place says, or null. */
async function followLinks(dir, target, textOf = linkText) {
  let at = target.startsWith('/') ? '/' : dir;
  const way = []; const left = target.split('/');
  for (let links = 0; left.length;) {
    const next = resolve(at, left.shift());
    if (next === at) continue;
    way.push(next);
    const link = await textOf(next);
    if (link === null) { at = next; continue; }
    links += 1;
    if (links > 40) return { way, end: null };
    if (link.startsWith('/')) at = '/';
    left.unshift(...link.split('/'));
  }
  return { way, end: at };
}
/** `abs` relative to the folder `root`, both real, or null when it is not in it. */
const relIn = (root, abs) => (abs !== null && isIn(fold(abs), fold(root)) ? abs.split('/').slice(root.split('/').length).join('/') : null);

/** The name `path`, a place in the folder `to`, has through the link `at` that leads there. */
const readAs = (at, path, to) => [at, ...path.split('/').slice(to ? to.split('/').length : 0)].join('/');
/** The links in the folder `rel` of the worktree and below it, none of them followed (readdir's own `recursive` does). */
async function linksBelow(root, rel) {
  const found = []; const look = [rel];
  for (const p of look) {
    const st = await lstat(join(root, p)).catch(() => null);
    if (st?.isSymbolicLink()) found.push(p);
    else if (st?.isDirectory()) for (const e of await readdir(join(root, p), { withFileTypes: true }).catch(() => [])) if (!e.isFile()) look.push(`${p}/${e.name}`);
  }
  return found;
}
/** The links of the worktree this machine reads a ruled file through (`ruled`: of a change, which rule): `at`; `dir` and
 *  `text`, where it stands and what it says; `way`, the places in the worktree it passes, folded; `to`, where it ends, folded,
 *  or null outside the worktree; `folder`, whether a folder is there; `self` (loadedPath; also for a link found behind such a
 *  one). Tracked links, uncommitted ones, those git ignores (a person's own `.claude` may be any of them), those a step made
 *  (notedLinksFile), and those in a folder such a link leads to (`.claude/skills` to `skills`, `skills/a` to `vendor/a`): once
 *  for links that get the same answers, however many lead there and however they lead into each other (`again`: an earlier one
 *  says it all). Not looked for: any other link inside a folder git ignores. */
async function ruledLinks({ root, env, hooksPath, ruled }) {
  const list = async (...args) => namesIn(await git(['ls-files', '-z', ...args], root, { env }));
  const [staged, open, ignored, noted] = await Promise.all([list('--stage'), list('--modified', '--others', '--exclude-standard'),
    list('--others', '--ignored', '--exclude-standard', '--directory'),
    readRegularText(await notedLinksFile(root)).then(namesIn, (err) => { if (err?.code === 'ENOENT') return []; throw err; })]);
  const inIndex = (mode) => staged.filter((l) => l.startsWith(mode)).map((l) => l.slice(l.indexOf('\t') + 1));
  const inModules = (await mapLimit(inIndex('160000 '), 8, (rel) => linksBelow(root, rel))).flat();   // git lists nothing there
  const other = [...new Set([...open, ...ignored, ...noted].map((r) => r.replace(/\/$/, '')))];
  const isPlain = await mapLimit(other, 16, async (rel) => (await lstat(join(root, rel)).catch(() => null))?.isFile() ?? true);
  const known = [...new Set([...inIndex('120000 '), ...inModules, ...other.filter((_, i) => !isPlain[i])])].map((rel) => ({ rel, p: fold(rel) }));
  const found = [];
  const followed = new Set();
  const look = known.map(({ rel }) => ({ rel, from: { at: null, self: false } }));
  for (const { rel, from } of look) {                        // it grows; the shortest names come first
    if (!ruled({ names: linkNames(rel, hooksPath), ...from })) continue;
    const st = await lstat(join(root, rel)).catch(() => null);
    if (st?.isSymbolicLink()) {
      const dir = await realpath(dirname(join(root, rel))); const text = await readlink(join(root, rel));
      const { way, end } = await followLinks(dir, text);
      const real = relIn(root, end);
      const to = real === null ? null : fold(real);
      const self = from.self || (to !== null && isIn(fold(rel), to));
      const as = { at: rel, self };
      const own = isIn(fold(hooksPath), fold(rel)) || !ruled({ names: [`${rel}/x`] });   // its place in the project decides, not a kind
      const key = [real, self, own ? fold(rel) : '', ...[rel, ...BELOW.map((n) => `${rel}/${n}`)].map((n) => ruled({ names: [n], ...as }))].join('\0');
      const again = followed.has(key);
      const folder = !!end && !!(await lstat(end).catch(() => null))?.isDirectory();
      found.push({ at: rel, to, way: way.map((p) => relIn(root, p)).filter(Boolean).map(fold), folder, dir, text, self, again });
      if (to === null || again) continue;
      followed.add(key);
      for (const l of known) {
        const rest = isIn(l.p, to) ? readAs('', l.rel, to) : null;
        if (rest !== null && !agentConfigPath(`${rest}/x`)) look.push({ rel: rel + rest, from: as });   // that one is found by its own name
      }
    } else if (st?.isDirectory() && !from.at && !existsSync(join(root, rel, '.git'))) {   // another checkout's config is not this one's
      for (const e of await readdir(join(root, rel), { withFileTypes: true }).catch(() => [])) if (!e.isFile()) look.push({ rel: `${rel}/${e.name}`, from });
    }
  }
  return found;
}
const touchedBelow = (touched, rel) => [...touched.keys()].some((p) => p.startsWith(`${fold(rel)}/`));
/** Whether a link in the folder `dir` that says `link` leads to a folder once the patch is applied, so that something can be
 *  read below it. `touched`: the patch's paths by folded name (null for two of one folding), `links`: what it leaves at those
 *  that are or were links. Yes as well where nobody can tell: for a name the patch has in another letter case or twice (which
 *  one is meant depends on the disk), and for a place out of the worktree, where a file can become a folder without a patch. */
async function leadsToFolder({ root, links, touched }, dir, link) {
  let unsure = false;
  const { end } = await followLinks(dir, link, async (abs) => {
    const rel = relIn(root, abs);
    const change = rel === null ? undefined : touched.get(fold(rel));
    if (change === undefined) return linkText(abs);
    unsure ||= change !== rel;
    return links.get(change)?.link ?? null;
  });
  if (unsure || end === null) return unsure;                 // a loop leads nowhere
  const rel = relIn(root, end);
  return rel === null || !!(await lstat(end).catch(() => null))?.isDirectory() || touchedBelow(touched, rel);
}

/** Those of `paths` git ignores, and those it cannot tell of (below a link). All in one call, which one of the latter ends. */
async function ignoredOf(root, paths) {
  const named = (p) => `./${p}`;
  const found = await orNothing(git(['check-ignore', '-z', '--stdin'], root, { input: paths.map((p) => `${named(p)}\0`).join('') })).then((out) => new Set(namesIn(out)), () => null);
  if (found) return new Set(paths.filter((p) => found.has(named(p))));
  const each = await mapLimit(paths, 8, (p) => git(['check-ignore', '-q', '--', named(p)], root).then(() => true, (err) => err?.code !== 1));
  return new Set(paths.filter((_, i) => each[i]));
}

/**
 * What a patch changes, under each name this machine reads it by: `[{ path, names, label, link, at, self }]`. A touched
 * path counts under its own name; under the name a link of the worktree gives it (`cfg/settings.json` where `.claude`
 * leads to `cfg`; `at` is that link, `self` as in loadedPath); and a link, made or changed, under what it stands for
 * (linkNames; behind a link of the project's own its name is enough, unless it leads to a folder). `link`: what is read
 * there now goes through a link the patch made or changed, or a folder it put in the place of one, so its content cannot be
 * judged.
 */
async function namedChanges({ root, env, paths, links, hooksPath, ruled }) {
  const onHost = await ruledLinks({ root, env, hooksPath, ruled });
  // By place, so a change is held against the links that pass it or end at or above it, not against all of them.
  const passing = Map.groupBy(onHost.flatMap((l) => [fold(l.at), ...l.way].map((p) => ({ p, l }))), ({ p }) => p);
  const ending = Map.groupBy(onHost.filter((l) => l.to !== null && !l.again), (l) => l.to);
  const touched = new Map();
  for (const path of paths) touched.set(fold(path), touched.has(fold(path)) ? null : path);
  const patch = { root, links, touched };
  // A link git ignores counts as one to a folder: only the list of this worktree knows of it (notedLinksFile).
  let ignored = null;
  const isIgnored = async (path) => (await (ignored ??= ignoredOf(root, paths.filter((p) => links.get(p)?.link !== undefined)))).has(path);
  const changes = [];
  for (const path of paths) {
    const p = fold(path);
    const text = links.get(path)?.link; const link = text !== undefined;
    let deep = null;                                         // whether something is read below this link
    changes.push({ path, names: link ? linkNames(path, hooksPath) : [path], label: link ? `${path} (a link)` : path, link });
    const near = [...(passing.get(p) ?? []).map(({ l }) => l), ...['', ...p.split('/').map((_, i, segs) => segs.slice(0, i + 1).join('/'))].flatMap((d) => ending.get(d) ?? [])];
    for (const l of new Set(near)) {
      const { at, to, way, self } = l;
      const own = p === fold(at);
      if (own || ((link || p !== to) && way.includes(p))) {
        const below = own || l.folder || await leadsToFolder(patch, l.dir, l.text);
        changes.push({ path, names: below ? linkNames(at, hooksPath) : [at], label: own ? path : `${path} (${at} leads there)`, link: link || (!own && touchedBelow(touched, p)), at: own ? null : at, self });
      } else if (to !== null && isIn(p, to)) {
        const as = readAs(at, path, to);
        if (link) deep ??= await leadsToFolder(patch, join(root, dirname(path)), text) || await isIgnored(path);
        changes.push({ path, names: deep ? linkNames(as, hooksPath) : [as], label: `${path} (${as === at ? `${at} leads there` : `read as ${as}`})`, link, at, self });
      }
    }
  }
  return changes;
}
/**
 * What of a sandbox patch would run on this machine later. `paths`: patchPaths. `mcpVerdict()` resolves to the host's
 * approval check for the project's committed `.mcp.json` servers (run-context mcpjsonApproval). Every rule asks by the
 * names this machine reads a change under (namedChanges), so a link hides nothing; a link elsewhere in the project comes
 * home like any other file, also one out of it: what a sandbox writes there by itself passes runFileRefusal. A file the
 * patch's `.gitattributes` make git write differently counts as changed, with a text nobody can judge (attributeChanges).
 * - `hooks`: git hook files and hook manager config (also a package.json `husky` / `simple-git-hooks` / `pre-commit`
 *   key, or a package.json that is now a link): worca's own end-of-run commit runs them. Refused.
 * - `config`: agent CLI config (agentConfigPath; loadedPath through a link of the project's own), root `.mcp.json`
 *   servers added or changed that Claude Code would start without asking (approved by name, or every project server is),
 *   and a root `.mcp.json` that is now a link. Refused: a local step, a resume on Local or the user's own CLI loads them.
 * - `review`: [{ path, why }] files only a person runs (REVIEW_RULES), changed npm scripts, `.mcp.json` servers that wait
 *   for an approval, and links of the project's own from agent config to code that changed. They come home; the caller
 *   says so.
 * - `links`: the links the patch makes behind one of the project's own. They come home, and applyPatch notes them.
 */
export async function hostRunChanges({ worktreeDir, patchFile, paths, mcpVerdict }) {
  const root = await realpath(worktreeDir);
  const [hooksPath, filters, maybe] = await Promise.all([ownHooksPath(worktreeDir), withoutFilters(worktreeDir), maybeLinks({ worktreeDir, patchFile, paths })]);
  let names = null;
  const spelled = () => (names ??= spellings({ worktreeDir, paths }));
  const links = await patchedStates({ worktreeDir, filters, spelled, patchFile, paths, rels: maybe, links: true });
  const isHook = (names) => names.some((n) => isHookPath(n, hooksPath));
  const isConfig = ({ names, at, self }) => names.some((n) => (at ? loadedPath(root, n, self) : agentConfigPath(n)));
  // A plugin's manifest can name any of its files as a hook or a command, a page too, and also where the link leads to the project itself.
  const plugins = new Map();
  const isOfPlugin = (rel) => {
    const [dir] = /^(?:.*?\/)?\.\w+\/skills\/[^/]+(?=\/)/is.exec(rel) ?? [];
    if (dir !== undefined && !plugins.has(dir)) plugins.set(dir, isPlugin(join(root, dir)));
    return !!plugins.get(dir);
  };
  const isLinkedIn = ({ path, names, at, self }) => !!at && names.some(agentConfigPath) && ((!self && !isPage(path)) || names.some(isOfPlugin));
  const isContent = ({ names }) => names.some((n) => isPackageJson(n) || isMcpJson(n));
  const whyOf = (names) => names.map(reviewReason).find(Boolean);
  const ruled = (c) => (isHook(c.names) && 'hook') || (isConfig(c) && 'config') || whyOf(c.names) || (isLinkedIn(c) && 'linked') || (isContent(c) && 'content') || '';
  const named = await namedChanges({ root, env: filters.env, paths, links, hooksPath, ruled });
  const changes = named.filter(ruled);
  const rewritten = await attributeChanges({ worktreeDir, filters, spelled, patchFile, paths });
  if (rewritten.size) for (const c of await namedChanges({ root, env: filters.env, paths: [...rewritten.keys()], links: new Map(), hooksPath, ruled })) {
    if (isHook(c.names) || isConfig(c) || isContent(c)) changes.push({ ...c, label: `${c.label} (with the new .gitattributes ${rewritten.get(c.path)})`, unread: true });
  }
  const hooks = changes.filter((c) => isHook(c.names)).map((c) => c.label);
  const config = changes.filter(isConfig).map((c) => c.label);
  const review = [];
  const say = (path, why) => { if (!review.some((r) => r.path === path && r.why === why)) review.push({ path, why }); };
  for (const c of changes) {
    if (isHook(c.names) || isConfig(c)) continue;
    const why = whyOf(c.names);
    if (why) say(c.path, why); else if (isLinkedIn(c)) say(c.at, LINKED_IN_REASON);
  }
  const content = changes.filter(isContent);
  const states = await patchedStates({ worktreeDir, filters, spelled, patchFile, paths, rels: paths.filter((p) => !links.has(p) && content.some((c) => c.path === p && !c.link)) });
  for (const { path, names, label, link, unread } of content) {
    const pkg = names.some(isPackageJson);
    const { text, unsure } = links.get(path) ?? states.get(path) ?? {};
    if (unread && states.has(path) && text === undefined && !unsure) continue;   // the patch takes it away
    if (link || unread || unsure) { (pkg ? hooks : config).push(unsure && !unread ? `${label} (${unsure})` : label); continue; }
    const was = parseJson(await hostText(worktreeDir, path));
    const now = parseJson(text);
    if (pkg) {
      const keys = PACKAGE_HOOK_KEYS.filter((k) => now && Object.hasOwn(now, k) && !isDeepStrictEqual(was?.[k], now[k]));
      if (keys.length) hooks.push(`${label} (${keys.join(', ')})`);
      const scripts = changedNames(was?.scripts, now?.scripts);
      if (scripts.length) say(path, `npm scripts ${scripts.join(', ')} added or changed: npm runs them on this machine, install scripts included`);
      continue;
    }
    const servers = changedNames(was?.mcpServers, now?.mcpServers);
    if (!servers.length) continue;
    const verdict = await mcpVerdict();
    const live = servers.filter((n) => verdict(n) === 'approved');
    const held = servers.filter((n) => verdict(n) === 'unapproved');
    if (live.length) config.push(`${label} (${live.join(', ')})`);
    if (held.length) say(path, `MCP servers ${held.join(', ')} added or changed: they start only once approved, so review them before approving`);
  }
  const behind = named.filter((c) => c.at && links.get(c.path)?.link !== undefined).map((c) => c.path);
  return { hooks: [...new Set(hooks)], config: [...new Set(config)], review, links: [...new Set(behind)] };
}
/** The lines of `review` that need only the names: for a patch this machine holds already, which nothing can judge any more. */
export const reviewByName = (paths) => paths.map((path) => ({ path, why: reviewReason(path) })).filter((r) => r.why);
/** The touched `paths` at or under an injected path (`roots`, worktree-relative). Those are host-owned (the memory
 *  mount, skills): the sandbox tree leaves them out, so only a forged patch carries one, e.g. a symlink planted in
 *  the memory mount that a later upload would follow to a host file. Compared case-folded and NFC: on a
 *  case-insensitive or normalising file system `.Claude/Rules/worca/x` lands in the same directory. */
export function injectedPaths({ worktreeDir, paths, roots }) {
  const rels = roots.map((r) => fold(relative(worktreeDir, resolve(worktreeDir, r)).split(sep).join('/'))).filter((r) => r && !r.startsWith('..'));
  return paths.filter((p) => rels.some((r) => isIn(fold(p), r)));
}
/** True when the host worktree already holds the whole patch: it does not apply any more, and in reverse it would. */
export async function patchAlreadyApplied({ worktreeDir, patchFile }) {
  const fits = (...way) => git(['apply', '--binary', '--whitespace=nowarn', ...way, '--check', patchFile], worktreeDir).then(() => true, () => false);
  return !(await fits()) && fits('-R');
}

// ── scripts run INSIDE the sandbox (bash -l -c) ──
export const cloneScript = ({ bundle, dir, branch, head }) =>
  `set -e; git clone -q --no-checkout ${shq(bundle)} ${shq(dir)}; cd ${shq(dir)}; `
  + (branch ? `git checkout -q -B ${shq(branch)} ${head}; ` : `git checkout -q --detach ${head}; `)
  + 'git remote remove origin';
/** Git's words for a path that `add` cannot take: a file nobody may read, a repository with no commit. */
const NOT_ADDED = `^error: (open\\(".*"\\): Permission denied|'.*' does not have a commit checked out)$`;
/** What is not in the tree, by treeScript's lines below its id: [what, the names git gives]. Git takes a repository inside this
 *  one as a mere link to its commit. */
export const leftOut = (said) => [
  ['what git could not look at', (line) => notSeenBy({ stderr: line }) || new RegExp(NOT_ADDED).exec(line)?.[1]],
  ['the files of a separate git repository', (line) => /^warning: adding embedded git repository: (.*)$/.exec(line)?.[1]],
].map(([what, named]) => [what, [...new Set(said.map(named))].filter(Boolean)]);
const privateIndex = ({ dir, index }) => `set -e; cd ${shq(dir)}; export GIT_INDEX_FILE=${shq(index)}; [ -f "$GIT_INDEX_FILE" ] || git read-tree HEAD; `;
/** The working tree as a tree object, via a private index (the agent's own index is untouched).
 *  `excludes` (worktree-relative §8.8 injected paths: skills, memory mount) are dropped from the
 *  index after the add — never passed as `:(exclude)` pathspecs, which make `git add` exit 1 for a
 *  literal path an ignore rule matches. Injected files are host-owned and never travel back.
 *  A path that git cannot add stays out and the rest goes on, but only when git names nothing else: such a line each
 *  (NOT_ADDED), and one that says "unable to index". It ends the same way when it cannot write, for example on a full disk;
 *  then the script fails with git's words.
 *  Below the tree id: git's lines about what is not in the tree (leftOut). */
export const treeScript = ({ dir, index, excludes = [] }) =>
  `${privateIndex({ dir, index })}said="$GIT_INDEX_FILE.said"; `
  + `LANGUAGE=en git add -A --ignore-errors >/dev/null 2>"$said" || { [ $? -eq 1 ] && n=$(grep -cE ${shq(NOT_ADDED)} "$said") `
  + `&& [ "$(grep -c "^error: unable to index file '" "$said")" -eq "$n" ] && [ "$(grep -c "^error: " "$said")" -eq $((2 * n)) ]; } || { cat "$said" >&2; exit 1; }; `
  + (excludes.length ? `git rm -r -q --cached --ignore-unmatch -- ${excludes.map(shq).join(' ')} >/dev/null; ` : '')
  + 'git write-tree; sed -n -e "/could not open directory \'/p" -e "/: Permission denied$/p" -e "/: Operation not permitted$/p" -e "/ does not have a commit checked out$/p" -e "/^warning: adding embedded git repository: /p" "$said" | head -n 20';
/** The first merge commit the agent made since the bundled head (empty when none). */
export const mergesScript = ({ dir, since }) => {
  if (!/^[0-9a-f]{40,64}$/.test(String(since))) throw new Error(`not a commit id: ${since}`);
  return `cd ${shq(dir)} && git rev-list --merges -n 1 ${since}..HEAD`;
};
export const diffScript = ({ dir, from, to, out }) =>
  `set -e; cd ${shq(dir)}; git diff --binary --full-index --no-renames --no-ext-diff --no-textconv ${from} ${to} > ${shq(out)}; wc -c < ${shq(out)}`;
/** path -> "size:mtimeMs" for every regular file under the roots (node is in the template). */
export const SNAPSHOT_JS = "const fs=require('fs'),p=require('path');const o={};const w=(d)=>{let es;try{es=fs.readdirSync(d,{withFileTypes:true})}catch{return}for(const e of es){const f=p.join(d,e.name);if(e.isDirectory()){if(e.name!=='.git')w(f)}else if(e.isFile()){const s=fs.statSync(f);o[f]=s.size+':'+s.mtimeMs}}};for(const r of process.argv.slice(1))w(r);process.stdout.write(JSON.stringify(o))";
/** Takes the files that the list at `gone` names (a NUL between two) out of the sandbox, and each folder that is empty then, as
 *  git does: a file or a link can take its place. Only what git holds of the sandbox's work (treeScript's index; HEAD in a new
 *  one): a file that it ignores, or one in a repository of its own, never came home, so the list says nothing about it. */
export const removeScript = ({ dir, index, gone }) =>
  `${privateIndex({ dir, index })}{ cat ${shq(gone)}; printf '\\0\\0'; git ls-files -z; } | node -e ${shq(REMOVE_JS)}`;
const REMOVE_JS = "const fs=require('fs'),p=require('path');let all='';process.stdin.setEncoding('utf8').on('data',(s)=>{all+=s}).on('end',()=>{const [gone,held]=all.split('\\0\\0').map((l)=>l.split('\\0'));const has=new Set(held);for(const f of gone){if(!has.has(f)||(fs.lstatSync(f,{throwIfNoEntry:false})?.isDirectory()??true))continue;fs.unlinkSync(f);for(let d=p.dirname(f);d!=='.';d=p.dirname(d))try{fs.rmdirSync(d)}catch{break}}})";
