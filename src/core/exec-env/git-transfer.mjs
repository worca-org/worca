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
// Why: The project's git config can name programs, and git would start them as Worca: git-guard's env turns them off.
export const git = async (args, cwd, { env, input } = {}) => {
  const run = execFileP('git', args, { cwd, maxBuffer: MAX_BUFFER, env: env ?? await guardedGitEnv(cwd) });
  // Why: Git can end before it has read all its input; without a handler that error ends the process.
  if (input !== undefined) { run.child.stdin.on('error', () => {}); run.child.stdin.end(input); }
  return (await run).stdout;
};
const namesIn = (out) => out.split('\0').filter(Boolean);
const gitDirOf = async (worktreeDir) => (await git(['rev-parse', '--absolute-git-dir'], worktreeDir)).trim();
const notedLinksFile = async (worktreeDir) => join(await gitDirOf(worktreeDir), 'worca-links');
const orNothing = (call) => call.catch((err) => { if (err?.code === 1) return ''; throw err; });

export async function createSourceBundle({ worktreeDir, outFile }) {
  const branch = (await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], worktreeDir).catch(() => '')).trim() || null;
  const head = (await git(['rev-parse', 'HEAD'], worktreeDir)).trim();
  await mkdir(dirname(outFile), { recursive: true });
  await git(['bundle', 'create', outFile, branch ? `refs/heads/${branch}` : 'HEAD'], worktreeDir);
  return { branch, head, file: outFile };
}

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

export async function overlayFiles({ worktreeDir, injected = [], onSkip, secretPaths = DEFAULT_SECRET_PATHS }) {
  const z = (s) => s.split('\0').filter(Boolean);
  const sinceHead = async (filter) => z(await git(['diff', '--no-renames', '--ignore-submodules=dirty', '--name-only', '-z', `--diff-filter=${filter}`, 'HEAD'], worktreeDir));
  const letGo = [...new Set([...await sinceHead('D'), ...z(await git(['ls-files', '-z', '--deleted'], worktreeDir))])];
  const there = await mapLimit(letGo, 16, (f) => hostEntry(worktreeDir, f));
  const deleted = letGo.filter((_, i) => !there[i] || there[i].isDirectory());
  const roots = injected.map((rel) => relative(worktreeDir, resolve(worktreeDir, rel)).split(sep).join('/')).filter((r) => r && !r.startsWith('..'));
  const underMount = (f) => roots.some((r) => isIn(f, r));
  const secret = (f) => isSecretPath(f, secretPaths);
  const masked = new Set();
  const keep = (f) => { if (!secret(f)) return true; masked.add(f); return false; };
  const files = [...z(await git(['ls-files', '-z', '--others', '--exclude-standard'], worktreeDir)), ...await sinceHead('d')]
    .filter((f) => !underMount(f) && keep(f));
  const mounts = new Set();
  for (const rel of injected) {
    for (const abs of await walkFiles(resolve(worktreeDir, rel), { onSkip })) {
      const r = relative(worktreeDir, abs);
      if (r && !r.startsWith('..')) { const p = r.split(sep).join('/'); if (keep(p)) mounts.add(p); }
    }
  }
  const head = async (args) => { try { return z(await git(args, worktreeDir)); } catch { return []; } };
  const inHead = new Set(await head(['ls-tree', '-r', '-z', '--name-only', 'HEAD']));
  const everAdded = (await head([...HISTORY_ADDED_ARGS, 'HEAD'])).map((f) => f.replace(/^\n+/, '')).filter(Boolean);
  const trackedSecrets = [...inHead].filter(secret);
  const historySecrets = everAdded.filter((f) => !inHead.has(f) && secret(f));
  return { files: [...new Set(files)].sort(), mounts: [...mounts].sort(), deleted: deleted.sort(),
    masked: [...masked].sort(), trackedSecrets: [...new Set(trackedSecrets)].sort(), historySecrets: [...new Set(historySecrets)].sort() };
}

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

// Why: Else macOS tar adds a `._name` file for each file with extended attributes, and Linux unpacks them.
export async function makeTarGz({ cwd, files, outFile, dereference = true }) {
  const list = `${outFile}.list`;
  await writeFile(list, files.join('\0'));
  try {
    await execFileP('tar', [dereference ? '-czhf' : '-czf', outFile, '-C', cwd, '--null', '-T', list],
      { maxBuffer: MAX_BUFFER, env: { ...process.env, COPYFILE_DISABLE: '1' } });
  } finally { await rm(list, { force: true }); }
}

const APPLY = ['-c', 'core.precomposeunicode=false', '-c', 'attr.tree=', 'apply', '--binary', '--whitespace=nowarn'];
// Why: Git reads these names as patterns, so a name with brackets would not match itself.
const only = (way, paths) => paths.map((rel) => `--${way}=${rel.replace(/[\\*?[\]]/g, '\\$&')}`);
function* commandLines(names) {
  const most = process.platform === 'win32' ? 20_000 : 60_000;
  let some = []; let size = 0;
  for (const name of names) {
    some.push(name); size += name.length;
    if (size >= most) { yield some; some = []; size = 0; }
  }
  if (some.length) yield some;
}
// Why: A Mac's git composes names by a table of its own, not NFC: a check of any other name misses a file.
async function gitNames(worktreeDir, paths) {
  const names = new Map();
  const parts = process.platform === 'darwin' ? paths.filter((p) => /[^\0-\x7f]/.test(p)) : [];
  for (const some of commandLines(parts)) {
    const out = (await git(['check-attr', '-z', 'filter', '--', ...some], worktreeDir)).split('\0');
    some.forEach((p, i) => names.set(p, out[i * 3]));
  }
  return (p) => names.get(p) ?? p;
}
const isAttributes = (rel) => fold(rel).split('/').at(-1) === '.gitattributes';
async function modeChanges(worktreeDir, patchFile) {
  return (await git(['apply', '--summary', patchFile], worktreeDir)).split('\n')
    .flatMap((l) => { const [, verb, mode, path] = /^ (create|delete|mode change) (?:mode |[0-7]+ => )([0-7]+)(?: (.*))?$/s.exec(l) ?? []; return verb ? [[verb, mode, path]] : []; });
}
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
export async function applyPatch({ worktreeDir, patchFile, paths, links = [] }) {
  await git([...APPLY, '--check', patchFile], worktreeDir);
  const room = new Set(await makingRoom({ worktreeDir, patchFile, paths }));
  const last = paths.filter((p) => isAttributes(p) && !room.has(p));
  // Why: Noted before the patch is written: after a crash in between, later checks would miss these links.
  if (links.length) await appendRegularFile(await notedLinksFile(worktreeDir), `\0${links.join('\0')}\0`);
  const takeBack = last.length ? await keepInIndex({ worktreeDir, patchFile, paths: last }) : null;
  try {
    await git([...APPLY, ...only('exclude', last), patchFile], worktreeDir);
    if (last.length) await git([...APPLY, ...only('include', last), patchFile], worktreeDir);
  } catch (err) { await takeBack?.(); throw err; }
}

const oneCase = (s) => s.normalize('NFD').toLowerCase().toUpperCase().toLowerCase().normalize('NFC');
const fold = (s) => oneCase(oneCase(String(s)).replace(/[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g, '')).replace(/^\.\//, '');
const isIn = (p, dir) => dir === '' || p === dir || p.startsWith(`${dir}/`);
const HOOK_DIRS = new Set(['.husky', '.githooks', '.git-hooks', 'githooks', '.hooks', '.lefthook']);
const HOOK_ROOT_FILES = /^(?:\.?lefthook(?:-local)?\.(?:ya?ml|toml|json)|\.pre-commit-(?:config|hooks)\.ya?ml|\.huskyrc(?:\.(?:json|c?js|ya?ml))?|husky\.config\.c?js|\.?simple-git-hooks\.(?:json|c?js))$/;
const PACKAGE_HOOK_KEYS = ['husky', 'simple-git-hooks', 'pre-commit'];
export function isHookPath(rel, hooksPath = '') {
  const p = fold(rel); const h = fold(hooksPath);
  if (HOOK_DIRS.has(p.split('/')[0])) return true;
  if (!p.includes('/') && HOOK_ROOT_FILES.test(p)) return true;
  return !!h && isIn(p, h);
}
const AGENT_CONFIG_DIRS = new Set(['.claude', '.cursor', '.codex', '.gemini', '.agents', '.qwen']);
export function agentConfigPath(rel) {
  const segs = fold(rel).split('/');
  return segs.slice(0, -1).some((s) => AGENT_CONFIG_DIRS.has(s)) || isCopilotHook(segs);
}
const isCopilotHook = (segs) => segs[0] === '.github' && segs[1] === 'hooks' && segs.length > 2;
const LOADED_BELOW = /^\.\w+\/(?:(?:hooks|plugins|extensions|workflows|policies|environments)\/.+|(?:agents|commands)\/.+\.(?:md|toml)|skills\/(?:[^/]+\/)?(?:skill\.md|\.\w+-plugin\/.+|hooks\/hooks\.json))$|^\.codex\/rules\/.+\.rules$/s;
const LOADED_NAMES = /^\.\w+\/(?:(?:settings(?:\.local)?|hooks|mcp|mcp_config|cli|environment|worktrees|sandbox|permissions|launch|scheduled_tasks)\.json|config\.toml|\.env)$/;
const IN_SKILLS = /^\.\w+\/skills\/.+\/(?:skill\.md|\.\w+-plugin\/.+|hooks\/hooks\.json)$/s;
const PLUGIN_PART = /^\.\w+\/skills\/[^/]+\/(?:(?:agents|commands|output-styles)\/.+\.(?:md|toml)|skills\/.+\/skill\.md|(?:monitors|workflows|bin)\/.+|(?:\.?mcp|\.lsp|settings)\.json)$/s;
const isPlugin = (dir) => ['.claude-plugin', '.codex-plugin', '.cursor-plugin'].some((n) => existsSync(join(dir, n)));
const isPage = (rel) => /\.(?:mdc?|txt)$/.test(fold(rel));
function loadedPath(root, rel, self) {
  const segs = fold(rel).split('/');
  return isCopilotHook(segs) || segs.some((s, i) => {
    if (!AGENT_CONFIG_DIRS.has(s)) return false;
    const at = segs.slice(i).join('/');
    if (PLUGIN_PART.test(at) && isPlugin(join(root, ...rel.split('/').slice(0, i + 3)))) return true;
    return LOADED_BELOW.test(at) || LOADED_NAMES.test(at) || (!self && (IN_SKILLS.test(at) || (i === segs.length - 2 && !isPage(at))));
  });
}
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
const isPackageJson = (rel) => fold(rel).split('/').at(-1) === 'package.json' && !agentConfigPath(rel);
export function runFileRefusal(rel, data = '') {
  if (fold(rel).split('/').includes('.git')) return 'git runs the commands a repository\'s settings name';
  if (agentConfigPath(rel)) return 'agent CLIs load such files as their configuration';
  const pkg = isPackageJson(rel) ? parseJson(String(data)) : null;
  return pkg && PACKAGE_HOOK_KEYS.some((k) => Object.hasOwn(pkg, k)) ? 'it configures git hooks' : null;
}
const isMcpJson = (rel) => fold(rel) === '.mcp.json';
// Why: Every rule needs a matching name here, or a second link that only this rule refuses is skipped as already known.
const BELOW = ['x', 'x.md', 'x.rules', 'settings.json', 'hooks.json', '.mcp.json', 'skill.md', 'x/skill.md', 'hooks/x', 'rules/x.rules'];
const linkNames = (rel, hooksPath) => [rel, ...BELOW.map((n) => `${rel}/${n}`), ...(isIn(fold(hooksPath), fold(rel)) ? [`${hooksPath}/x`] : [])];
const numstatPaths = (out) => out.split('\0').map((t) => t.replace(/^[\d-]+\t[\d-]+\t/, '')).filter(Boolean);
export async function patchPaths({ worktreeDir, patchFile }) {
  const [now, was] = await Promise.all([[], ['-R']].map(async (way) => numstatPaths(await git(['apply', ...way, '--numstat', '-z', patchFile], worktreeDir)).sort()));
  if (!isDeepStrictEqual(now, was)) throw new Error('the patch takes a file from one name to another, which worca never asks the sandbox for');
  return [...new Set(now)];
}
async function diskFolder(root, rel) {
  if (!rel) return '';
  const real = relIn(await realpath(root), await realpath(join(root, rel)).catch(() => null));
  return real !== null && fold(real) === fold(rel) ? real : null;
}
async function hostEntry(worktreeDir, rel) {
  return await diskFolder(worktreeDir, folderOf(rel)) !== null ? lstat(join(worktreeDir, rel)).catch(() => null) : null;
}
async function maybeLinks({ worktreeDir, patchFile, paths }) {
  const made = new Set((await modeChanges(worktreeDir, patchFile)).filter(([verb, mode]) => verb !== 'delete' && (parseInt(mode, 8) & 0o170000) === 0o120000).map(([, , p]) => p));
  const onHost = await mapLimit(paths, 16, async (p) => (await lstat(join(worktreeDir, p)).catch(() => null))?.isSymbolicLink());
  return paths.filter((p, i) => made.has(p) || p.includes('\n') || onHost[i]);
}
async function ownHooksPath(worktreeDir) {
  const scoped = (await git(['config', '--show-scope', '--get-all', 'core.hooksPath'], worktreeDir).catch(() => '')).split('\n');
  const hooksPath = (scoped.filter((l) => l && !l.startsWith('command\t')).pop() || '').replace(/^[^\t]*\t/, '').trim();
  if (!hooksPath) return '';
  const at = resolve(worktreeDir, hooksPath);
  return relIn(worktreeDir, at) ?? relIn(await realpath(worktreeDir), (await followLinks('/', at)).end) ?? '';
}
const parseJson = (text) => parseJsonOr(text, null, { accept: 'record' });
const changedNames = (was, now) => (now && typeof now === 'object' ? Object.keys(now) : [])
  .filter((n) => !was || typeof was !== 'object' || !Object.hasOwn(was, n) || !isDeepStrictEqual(was[n], now[n]));
async function withoutFilters(worktreeDir) {
  const set = namesIn(await orNothing(git(['config', '-z', '--get-regexp', '^filter\\..*\\.(clean|smudge|process)$'], worktreeDir)));
  const programs = new Set(set.filter((l) => !l.endsWith('\n')).map((l) => l.split('\n')[0]).map((key) => key.slice('filter.'.length, key.lastIndexOf('.'))));
  const off = [...programs].flatMap((n) => [...['clean', 'smudge', 'process'].map((k) => [`filter.${n}.${k}`, '']), [`filter.${n}.required`, 'false']]);
  return { programs, env: withGitConfig(await guardedGitEnv(worktreeDir), [...off, ['attr.tree', '']]) };
}
const folderOf = (rel) => rel.slice(0, Math.max(0, rel.lastIndexOf('/')));
const foldersOf = (paths) => {
  const found = new Set();
  for (const rel of paths) for (let at = folderOf(rel); !found.has(at); at = folderOf(at)) found.add(at);
  return [...found];
};
async function attributesIn(root, rel) {
  const dir = await diskFolder(root, rel);
  const at = dir === null ? null : await lstat(join(root, dir, '.gitattributes')).catch(() => null);
  if (!at?.isFile() && !at?.isSymbolicLink()) return null;
  const names = (await readdir(join(root, dir))).filter(isAttributes);
  return join(dir, names.includes('.gitattributes') ? '.gitattributes' : names[0]);
}
const MAX_SPELLED = 5_000_000;
async function spellings({ worktreeDir, paths }) {
  const tracked = namesIn(await git(['ls-files', '-z', '--cached'], worktreeDir));
  const folders = foldersOf(paths);
  const onDisk = (await mapLimit(folders, 16, (rel) => diskFolder(worktreeDir, rel))).filter(Boolean);
  const name = await gitNames(worktreeDir, [...new Set([...paths, ...folders, ...onDisk])]);
  const files = [...tracked, ...paths.map(name)];
  const known = Map.groupBy(new Set([...foldersOf(files), ...files, ...onDisk.map(name)]), fold);
  const settled = new Set(tracked); for (const p of paths) settled.delete(p);
  let room = MAX_SPELLED;
  const ways = new Map([['', ['']]]);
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
async function inScratch({ worktreeDir, filters, names, patchFile, rels, also = [] }, fn) {
  const top = await mkdtemp(join(tmpdir(), 'worca-patched-')); const dir = join(top, 'tree');
  try {
    await mkdir(dir);
    const attributes = (await mapLimit(foldersOf([...rels, ...also].flatMap(names.all)), 16, (rel) => attributesIn(worktreeDir, rel))).filter((rel) => rel !== null);
    await mapLimit([...new Set([...rels.filter((rel) => !isAttributes(rel)), ...attributes])], 16, async (rel) => {
      const src = join(worktreeDir, rel); const dst = join(dir, rel);
      const was = await hostEntry(worktreeDir, rel);
      if (!was) return;
      await mkdir(dirname(dst), { recursive: true });
      if (was.isSymbolicLink()) await symlink(await readlink(src), dst);
      else if (was.isFile()) await copyRegularFile(src, dst, { keepMode: true });
      else if (was.isDirectory()) await mkdir(dst, { recursive: true });
    });
    const env = { ...filters.env, GIT_DIR: await gitDirOf(worktreeDir), GIT_WORK_TREE: dir };
    const inNone = { ...env, GIT_INDEX_FILE: join(top, 'none') };
    const inCommit = { ...env, GIT_INDEX_FILE: join(top, 'index'), GIT_OBJECT_DIRECTORY: join(top, 'objects') };
    await mkdir(inCommit.GIT_OBJECT_DIRECTORY);
    const patch = async (paths) => {
      for (const some of commandLines(paths)) {
        const found = new Set(numstatPaths(await git(['-c', 'core.symlinks=true', ...APPLY, '--numstat', '-z', '--apply', ...only('include', some), patchFile], dir, { env: inNone })));
        // Why: A name that git does not find in the patch would read as no change, and the checks would pass it.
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
      const asked = [...new Set([...paths, ...[...all.values()].flat()])].sort();
      const here = await ask(asked, [], inNone);
      const later = await ask(asked, ['--cached'], inCommit);
      return new Map(paths.map((p) => {
        const each = [...new Set([p, ...all.get(p)])].map((n) => ({ here: here.get(n), later: (all.get(p).includes(n) ? later : here).get(n) }));
        // Why: One doubtful name is enough: git can commit the file under any of these,
        // and a checkout then writes another text than was checked.
        return [p, { ...each.find(isUnsure) ?? each[0], each }];
      }));
    };
    return await fn({ dir, patch, written, env });
  } finally { await rm(top, { recursive: true, force: true }); }
}
const INDEX_WAIT_MS = 15_000;
async function keepInIndex({ worktreeDir, patchFile, paths }) {
  const names = await spellings({ worktreeDir, paths });
  return inScratch({ worktreeDir, filters: await withoutFilters(worktreeDir), names, patchFile, rels: paths }, async ({ dir, patch, env }) => {
    await patch(paths);
    const there = await mapLimit(paths, 16, (rel) => lstat(join(dir, rel)).catch(() => null));
    const files = paths.filter((_, i) => there[i]).map(names.name);
    const had = new Set(names.tracked);
    const index = (args, rels, cwd, use) => git([...args, '--pathspec-from-file=-', '--pathspec-file-nul'], cwd, { env: { ...use, ...ENGLISH_GIT, GIT_LITERAL_PATHSPECS: '1' }, input: rels.map((rel) => `${rel}\0`).join('') });
    const takeBack = async () => {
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
const isUnsure = (how) => !!how.here.filter || isTwofold(how);
const howWritten = (how) => {
  const { filter, encoding } = isTwofold(how) ? how.later : how.here;
  return `${filter ? `git runs its filter ${filter} on it` : encoding ? `git writes it as ${encoding}` : 'git writes it as it is'}${isTwofold(how) ? ' after a checkout' : ''}`;
};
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
    const isLink = await mapLimit(changed, 16, async ([path]) => (await hostEntry(worktreeDir, path))?.isSymbolicLink());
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
const relIn = (root, abs) => (abs !== null && isIn(fold(abs), fold(root)) ? abs.split('/').slice(root.split('/').length).join('/') : null);

const readAs = (at, path, to) => [at, ...path.split('/').slice(to ? to.split('/').length : 0)].join('/');
// Why: readdir's own recursive follows links: a few loops in a submodule would never end.
async function linksBelow(root, rel) {
  const found = []; const look = [rel];
  for (const p of look) {
    const st = await lstat(join(root, p)).catch(() => null);
    if (st?.isSymbolicLink()) found.push(p);
    else if (st?.isDirectory()) for (const e of await readdir(join(root, p), { withFileTypes: true }).catch(() => [])) if (!e.isFile()) look.push(`${p}/${e.name}`);
  }
  return found;
}
async function ruledLinks({ root, env, hooksPath, ruled }) {
  const list = async (...args) => namesIn(await git(['ls-files', '-z', ...args], root, { env }));
  const [staged, open, ignored, noted] = await Promise.all([list('--stage'), list('--modified', '--others', '--exclude-standard'),
    list('--others', '--ignored', '--exclude-standard', '--directory'),
    readRegularText(await notedLinksFile(root)).then(namesIn, (err) => { if (err?.code === 'ENOENT') return []; throw err; })]);
  const inIndex = (mode) => staged.filter((l) => l.startsWith(mode)).map((l) => l.slice(l.indexOf('\t') + 1));
  const inModules = (await mapLimit(inIndex('160000 '), 8, (rel) => linksBelow(root, rel))).flat();
  const other = [...new Set([...open, ...ignored, ...noted].map((r) => r.replace(/\/$/, '')))];
  const isPlain = await mapLimit(other, 16, async (rel) => (await lstat(join(root, rel)).catch(() => null))?.isFile() ?? true);
  const known = [...new Set([...inIndex('120000 '), ...inModules, ...other.filter((_, i) => !isPlain[i])])].map((rel) => ({ rel, p: fold(rel) }));
  const found = [];
  const followed = new Set();
  const look = known.map(({ rel }) => ({ rel, from: { at: null, self: false } }));
  for (const { rel, from } of look) {
    if (!ruled({ names: linkNames(rel, hooksPath), ...from })) continue;
    const st = await lstat(join(root, rel)).catch(() => null);
    if (st?.isSymbolicLink()) {
      const dir = await realpath(dirname(join(root, rel))); const text = await readlink(join(root, rel));
      const { way, end } = await followLinks(dir, text);
      const real = relIn(root, end);
      const to = real === null ? null : fold(real);
      const self = from.self || (to !== null && isIn(fold(rel), to));
      const as = { at: rel, self };
      const own = isIn(fold(hooksPath), fold(rel)) || !ruled({ names: [`${rel}/x`] });
      const key = [real, self, own ? fold(rel) : '', ...[rel, ...BELOW.map((n) => `${rel}/${n}`)].map((n) => ruled({ names: [n], ...as }))].join('\0');
      const again = followed.has(key);
      const folder = !!end && !!(await lstat(end).catch(() => null))?.isDirectory();
      found.push({ at: rel, to, way: way.map((p) => relIn(root, p)).filter(Boolean).map(fold), folder, dir, text, self, again });
      if (to === null || again) continue;
      followed.add(key);
      for (const l of known) {
        const rest = isIn(l.p, to) ? readAs('', l.rel, to) : null;
        if (rest !== null && !agentConfigPath(`${rest}/x`)) look.push({ rel: rel + rest, from: as });
      }
    } else if (st?.isDirectory() && !from.at && !existsSync(join(root, rel, '.git'))) {
      for (const e of await readdir(join(root, rel), { withFileTypes: true }).catch(() => [])) if (!e.isFile()) look.push({ rel: `${rel}/${e.name}`, from });
    }
  }
  return found;
}
const touchedBelow = (touched, rel) => [...touched.keys()].some((p) => p.startsWith(`${fold(rel)}/`));
async function leadsToFolder({ root, links, touched }, dir, link) {
  let unsure = false;
  const { end } = await followLinks(dir, link, async (abs) => {
    const rel = relIn(root, abs);
    const change = rel === null ? undefined : touched.get(fold(rel));
    if (change === undefined) return linkText(abs);
    unsure ||= change !== rel;
    return links.get(change)?.link ?? null;
  });
  if (unsure || end === null) return unsure;
  const rel = relIn(root, end);
  return rel === null || !!(await lstat(end).catch(() => null))?.isDirectory() || touchedBelow(touched, rel);
}

async function ignoredOf(root, paths) {
  const named = (p) => `./${p}`;
  const found = await orNothing(git(['check-ignore', '-z', '--stdin'], root, { input: paths.map((p) => `${named(p)}\0`).join('') })).then((out) => new Set(namesIn(out)), () => null);
  if (found) return new Set(paths.filter((p) => found.has(named(p))));
  const each = await mapLimit(paths, 8, (p) => git(['check-ignore', '-q', '--', named(p)], root).then(() => true, (err) => err?.code !== 1));
  return new Set(paths.filter((_, i) => each[i]));
}

async function namedChanges({ root, env, paths, links, hooksPath, ruled }) {
  const onHost = await ruledLinks({ root, env, hooksPath, ruled });
  const passing = Map.groupBy(onHost.flatMap((l) => [fold(l.at), ...l.way].map((p) => ({ p, l }))), ({ p }) => p);
  const ending = Map.groupBy(onHost.filter((l) => l.to !== null && !l.again), (l) => l.to);
  const touched = new Map();
  for (const path of paths) touched.set(fold(path), touched.has(fold(path)) ? null : path);
  const patch = { root, links, touched };
  let ignored = null;
  const isIgnored = async (path) => (await (ignored ??= ignoredOf(root, paths.filter((p) => links.get(p)?.link !== undefined)))).has(path);
  const changes = [];
  for (const path of paths) {
    const p = fold(path);
    const text = links.get(path)?.link; const link = text !== undefined;
    let deep = null;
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
export async function hostRunChanges({ worktreeDir, patchFile, paths, mcpVerdict }) {
  const root = await realpath(worktreeDir);
  const [hooksPath, filters, maybe] = await Promise.all([ownHooksPath(worktreeDir), withoutFilters(worktreeDir), maybeLinks({ worktreeDir, patchFile, paths })]);
  let names = null;
  const spelled = () => (names ??= spellings({ worktreeDir, paths }));
  const links = await patchedStates({ worktreeDir, filters, spelled, patchFile, paths, rels: maybe, links: true });
  const isHook = (names) => names.some((n) => isHookPath(n, hooksPath));
  const isConfig = ({ names, at, self }) => names.some((n) => (at ? loadedPath(root, n, self) : agentConfigPath(n)));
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
    if (unread && states.has(path) && text === undefined && !unsure) continue;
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
export const reviewByName = (paths) => paths.map((path) => ({ path, why: reviewReason(path) })).filter((r) => r.why);
export function injectedPaths({ worktreeDir, paths, roots }) {
  const rels = roots.map((r) => fold(relative(worktreeDir, resolve(worktreeDir, r)).split(sep).join('/'))).filter((r) => r && !r.startsWith('..'));
  return paths.filter((p) => rels.some((r) => isIn(fold(p), r)));
}
export async function patchAlreadyApplied({ worktreeDir, patchFile }) {
  const fits = (...way) => git(['apply', '--binary', '--whitespace=nowarn', ...way, '--check', patchFile], worktreeDir).then(() => true, () => false);
  return !(await fits()) && fits('-R');
}

export const cloneScript = ({ bundle, dir, branch, head }) =>
  `set -e; git clone -q --no-checkout ${shq(bundle)} ${shq(dir)}; cd ${shq(dir)}; `
  + (branch ? `git checkout -q -B ${shq(branch)} ${head}; ` : `git checkout -q --detach ${head}; `)
  + 'git remote remove origin';
const NOT_ADDED = `^error: (open\\(".*"\\): Permission denied|'.*' does not have a commit checked out)$`;
export const leftOut = (said) => [
  ['what git could not look at', (line) => notSeenBy({ stderr: line }) || new RegExp(NOT_ADDED).exec(line)?.[1]],
  ['the files of a separate git repository', (line) => /^warning: adding embedded git repository: (.*)$/.exec(line)?.[1]],
].map(([what, named]) => [what, [...new Set(said.map(named))].filter(Boolean)]);
const privateIndex = ({ dir, index }) => `set -e; cd ${shq(dir)}; export GIT_INDEX_FILE=${shq(index)}; [ -f "$GIT_INDEX_FILE" ] || git read-tree HEAD; `;
// Why: `:(exclude)` makes `git add` fail on a path that an ignore rule matches.
export const treeScript = ({ dir, index, excludes = [] }) =>
  `${privateIndex({ dir, index })}said="$GIT_INDEX_FILE.said"; `
  + `LANGUAGE=en git add -A --ignore-errors >/dev/null 2>"$said" || { [ $? -eq 1 ] && n=$(grep -cE ${shq(NOT_ADDED)} "$said") `
  + `&& [ "$(grep -c "^error: unable to index file '" "$said")" -eq "$n" ] && [ "$(grep -c "^error: " "$said")" -eq $((2 * n)) ]; } || { cat "$said" >&2; exit 1; }; `
  + (excludes.length ? `git rm -r -q --cached --ignore-unmatch -- ${excludes.map(shq).join(' ')} >/dev/null; ` : '')
  + 'git write-tree; sed -n -e "/could not open directory \'/p" -e "/: Permission denied$/p" -e "/: Operation not permitted$/p" -e "/ does not have a commit checked out$/p" -e "/^warning: adding embedded git repository: /p" "$said" | head -n 20';
export const mergesScript = ({ dir, since }) => {
  if (!/^[0-9a-f]{40,64}$/.test(String(since))) throw new Error(`not a commit id: ${since}`);
  return `cd ${shq(dir)} && git rev-list --merges -n 1 ${since}..HEAD`;
};
export const diffScript = ({ dir, from, to, out }) =>
  `set -e; cd ${shq(dir)}; git diff --binary --full-index --no-renames --no-ext-diff --no-textconv ${from} ${to} > ${shq(out)}; wc -c < ${shq(out)}`;
export const SNAPSHOT_JS = "const fs=require('fs'),p=require('path');const o={};const w=(d)=>{let es;try{es=fs.readdirSync(d,{withFileTypes:true})}catch{return}for(const e of es){const f=p.join(d,e.name);if(e.isDirectory()){if(e.name!=='.git')w(f)}else if(e.isFile()){const s=fs.statSync(f);o[f]=s.size+':'+s.mtimeMs}}};for(const r of process.argv.slice(1))w(r);process.stdout.write(JSON.stringify(o))";
export const removeScript = ({ dir, index, gone }) =>
  `${privateIndex({ dir, index })}{ cat ${shq(gone)}; printf '\\0\\0'; git ls-files -z; } | node -e ${shq(REMOVE_JS)}`;
const REMOVE_JS = "const fs=require('fs'),p=require('path');let all='';process.stdin.setEncoding('utf8').on('data',(s)=>{all+=s}).on('end',()=>{const [gone,held]=all.split('\\0\\0').map((l)=>l.split('\\0'));const has=new Set(held);for(const f of gone){if(!has.has(f)||(fs.lstatSync(f,{throwIfNoEntry:false})?.isDirectory()??true))continue;fs.unlinkSync(f);for(let d=p.dirname(f);d!=='.';d=p.dirname(d))try{fs.rmdirSync(d)}catch{break}}})";
