import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, lstatSync, writeFileSync, cpSync, chmodSync, readlinkSync, symlinkSync } from 'node:fs';
import { join, basename, dirname, isAbsolute, resolve, relative, sep } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { writeJsonAtomic } from '../json-atomic.mjs';
import { isValidSkillName } from '../skills.mjs';
import { githubOnlyEnv } from '../host-credentials.mjs';
import { hasTokenShape } from '../mcp-secrets.mjs';
import { SKILL_LIMITS, SKILL_LINKS_AND_FOLDERS_MAX, inspectSkillDir, isValidSkillFolderName, readSkillMd, skillFileDigests, skillNameProblem } from './inspect.mjs';
import { SkillLibraryError, stagesDir, stageDirOf, skillsDir, readSkillLibrary } from './library.mjs';
import { gitAvailable } from '../git-available.mjs';
import { isRepoFolder, pickSkillFolder, skillTreeProblems } from './git-tree.mjs';
import { fetchGitHttps } from '../git-free/skills.mjs';
import { redactHead } from '../ask/redact.mjs';
import { gitReasonLine } from '../../shared/error-text.mjs';

const fail = (status, message, extra) => { throw new SkillLibraryError(status, message, extra); };

export const STAGE_TTL_MS = 24 * 60 * 60 * 1000;

function sweepStages(now = Date.now()) {
  let names;
  try { names = readdirSync(stagesDir()); } catch { return; }
  for (const n of names) {
    if (!/^[0-9a-f]{16}(?:\.json|\.git)?$/.test(n)) continue;
    const p = join(stagesDir(), n);
    // Why: A stage that cannot be removed (a crash left read-only folders) must not fail every later import.
    try { if (now - lstatSync(p).mtimeMs > STAGE_TTL_MS) rmSync(p, { recursive: true, force: true }); } catch {}
  }
}

function dropStage(dir) {
  rmSync(dir, { recursive: true, force: true });
  rmSync(`${dir}.json`, { force: true });
  rmSync(`${dir}.git`, { recursive: true, force: true });
}

function suggestName(s) {
  const n = String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 64).replace(/-+$/, '');
  return n || 'skill';
}

function proposedName(dir, folder) {
  const fm = readSkillMd(dir)?.name;
  return fm && isValidSkillFolderName(fm) ? fm : suggestName(folder);
}

function realSkillDir(p, notFound) {
  let real = null;
  try { real = realpathSync.native(p); } catch { fail(404, notFound); }
  if (!statSync(real).isDirectory() || !existsSync(join(real, 'SKILL.md'))) fail(400, `no SKILL.md in ${p}`);
  return real;
}

function localSource(source) {
  if (source.kind === 'dir') {
    if (typeof source.path !== 'string' || !isAbsolute(source.path)) fail(400, 'folder: give an absolute path');
    const src = realSkillDir(source.path, `folder not found: ${source.path}`);
    return { src, folder: basename(src), origin: { kind: 'dir', path: resolve(source.path) } };
  }
  if (!isValidSkillName(source.name)) fail(400, `not a skill folder name: ${JSON.stringify(source.name)}`);
  const src = realSkillDir(join(homedir(), '.claude', 'skills', source.name), `no skill named "${source.name}" in ~/.claude/skills`);
  return { src, folder: source.name, origin: { kind: 'home', name: source.name } };
}

const LIMIT_PROBLEM_RE = /^(?:more than \d+ files|more than \d+ links and folders|larger than 8 MB in total)$/;
function precheck(src) {
  const pre = inspectSkillDir(src);
  const limits = pre.problems.filter((p) => LIMIT_PROBLEM_RE.test(p));
  if (limits.length) {
    fail(400, `too large for a skill (at most ${SKILL_LIMITS.files} files, ${SKILL_LINKS_AND_FOLDERS_MAX} links and folders and 8 MB): ${limits.join('; ')}`, { problems: limits });
  }
  const unreadable = pre.problems.filter((p) => /: cannot be read \([A-Za-z]+\)$/.test(p));
  if (unreadable.length) fail(400, `some files cannot be read: ${unreadable.join('; ')}`, { problems: unreadable });
}

// Why: A copy that stops half-way can leave read-only folders, and that stage could never be removed.
function openTree(dir) {
  if (process.platform === 'win32') return;
  let entries;
  try {
    if (!lstatSync(dir).isDirectory()) return;
    chmodSync(dir, 0o700);
    entries = readdirSync(dir, { withFileTypes: true });
  } catch { return; }
  for (const e of entries) if (e.isDirectory()) openTree(join(dir, e.name));
}

function copyTree(src, dest) {
  let files = 0;
  let others = 0;
  let bytes = 0;
  let over = false;
  let error = null;
  const links = [];
  try {
    cpSync(src, dest, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (p) => {
        if (p === src) return true;
        if (basename(p) === '.git' || basename(dirname(p)) === '.claude-plugin') return false;
        const st = lstatSync(p);
        if (st.isFile()) { files++; bytes += st.size; } else if (st.isDirectory() || st.isSymbolicLink()) others++;
        if (files > SKILL_LIMITS.files || others > SKILL_LINKS_AND_FOLDERS_MAX || bytes > SKILL_LIMITS.totalBytes) {
          over = true;
          throw new Error('over the limits');
        }
        if (st.isSymbolicLink()) links.push(p);
        return st.isFile() || st.isDirectory() || st.isSymbolicLink();
      },
    });
    openTree(dest);
    for (const p of links) {
      let real = null;
      try { real = realpathSync.native(p); } catch { continue; }
      if (!real.startsWith(src + sep)) continue;
      const to = join(dest, relative(src, p));
      const target = relative(dirname(to), join(dest, relative(src, real)));
      if (readlinkSync(to) !== target) { rmSync(to); symlinkSync(target, to); }
    }
  } catch (e) { error = e; }
  openTree(dest);
  if (over) fail(400, `folder: it grew past the limits while it was copied (at most ${SKILL_LIMITS.files} files, ${SKILL_LINKS_AND_FOLDERS_MAX} links and folders and 8 MB)`);
  if (error) fail(400, `folder: could not copy it (${typeof error?.code === 'string' ? error.code : 'error'})`);
}

const GIT_URL_RE = /^(?:(?:https?|ssh|git|file):\/\/|(?!-)[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:)/;
const GIT_REF_RE = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;
const CREDENTIAL_IN_URL = 'git URL: a user name, query, password or token in the URL would be stored with the skill; use a credential helper or the GitHub App';
const GIT_URL_SHAPE = 'git URL: use https://…, ssh://…, git@host:path or file://…';
const GIT_URL_ESCAPED = 'git URL: no %-escape in the user name or host; git decodes it, so the URL would reach another host or carry a password';
const GIT_URL_BRACKETS = 'git URL: a [ or ] only around an IPv6 address as the host; git reads a bracketed user name as the host';
const GIT_URL_FILE_HOST = "git URL: a file:// URL names no host (file:///path); git reads this machine's disk whatever host it names";
const GIT_URL_ASCII = 'git URL: the user name and host must be plain ASCII; type an international host name in its xn-- form';
const IPV6_HOST_RE = /^\[[0-9A-Fa-f:.]+\](?::\d*)?$/;
const decoded = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
const GIT_URL_MAX = 4096;
const GIT_FOLDER_MAX = 1024;

function checkGitSource({ url, ref, subdir }) {
  if (typeof url === 'string' && url.length > GIT_URL_MAX) fail(400, `git URL: at most ${GIT_URL_MAX} characters`);
  if (typeof url !== 'string' || !GIT_URL_RE.test(url) || /[\s\\\x00-\x1f\x7f-\x9f]/.test(url)) fail(400, GIT_URL_SHAPE);
  let parts;
  if (/^[a-z]+:\/\//i.test(url)) {
    let u = null;
    try { u = new URL(url); } catch { fail(400, 'git URL: not a valid URL'); }
    if (u.password || u.search || u.hash || decoded(u.username).includes(':') || (/^https?:/i.test(url) && u.username)) fail(400, CREDENTIAL_IN_URL);
    const authority = url.slice(url.indexOf('://') + 3).split('/')[0];
    if (authority.includes('%')) fail(400, GIT_URL_ESCAPED);
    const at = authority.lastIndexOf('@');
    const host = authority.slice(at + 1);
    if (/[[\]]/.test(authority.slice(0, at + 1)) || (/[[\]]/.test(host) && !IPV6_HOST_RE.test(host))) fail(400, GIT_URL_BRACKETS);
    if (/^file:/i.test(url) ? u.hostname !== '' : authority === '') fail(400, /^file:/i.test(url) ? GIT_URL_FILE_HOST : GIT_URL_SHAPE);
    if (/[^\x21-\x7e]/.test(authority)) fail(400, GIT_URL_ASCII);
    if (/^git:/i.test(url) && at >= 0) fail(400, CREDENTIAL_IN_URL);
    parts = [u.username];
  } else {
    if (/[[\]]/.test(url) || url.indexOf('@') !== url.lastIndexOf('@')) fail(400, GIT_URL_SHAPE);
    parts = [url.slice(0, url.indexOf('@'))];
  }
  if (parts.some((p) => hasTokenShape(p) || hasTokenShape(decoded(p)))) fail(400, CREDENTIAL_IN_URL);
  if (ref != null && ref !== '' && (typeof ref !== 'string' || !GIT_REF_RE.test(ref))) fail(400, `ref: not a branch, tag or commit: ${JSON.stringify(ref)}`);
  if (subdir != null && subdir !== '' && (typeof subdir !== 'string' || !isRepoFolder(subdir))) {
    fail(400, `folder: not a path inside the repository: ${JSON.stringify(subdir)}`);
  }
}

const execFileP = promisify(execFile);
// Why: The process's own env would hand git, and every helper it starts, Worca's other secrets.
async function git(args, encoding = 'utf8') {
  const { env } = await githubOnlyEnv('read');
  return execFileP('git', args, { encoding, maxBuffer: 16 * 1024 * 1024, timeout: 120_000, killSignal: 'SIGKILL', env: { ...env, GIT_TERMINAL_PROMPT: '0' } });
}

async function gitFetch({ url, ref, subdir, dest, scratch }) {
  await git(['init', '--quiet', '--bare', scratch]);
  await git(['--git-dir', scratch, 'config', 'core.precomposeunicode', 'false']);
  // Why: A fetched .gitattributes could run a configured filter or grow files past the counted sizes.
  mkdirSync(join(scratch, 'info'), { recursive: true });
  writeFileSync(join(scratch, 'info', 'attributes'), '* -export-subst -export-ignore -ident -text -eol -filter -working-tree-encoding\n');
  await git(['--git-dir', scratch, 'fetch', '--quiet', '--depth', '1', '--no-tags', '--', url, ref || 'HEAD']);
  const sha = (await git(['--git-dir', scratch, 'rev-parse', '--verify', 'FETCH_HEAD^{commit}'])).stdout.trim();
  const { offered, pick } = pickSkillFolder((await git(['--git-dir', scratch, 'ls-tree', '-r', '-z', '--name-only', sha])).stdout.split('\0'), subdir);
  if (pick === null) return { sha, subdir: null, candidates: offered };
  const prefix = pick ? `${Buffer.from(pick).toString('latin1')}/` : '';
  const rows = (await git(['--git-dir', scratch, 'ls-tree', '-r', '-l', '-z', sha, ...(pick ? ['--', pick] : [])], 'latin1')).stdout
    .split('\0').filter(Boolean).map((row) => {
      const tab = row.indexOf('\t');
      if (!row.startsWith(prefix, tab + 1)) fail(400, `git: folder "${pick}" lists files of another folder; git read its name as another spelling`);
      const [mode, type, , size] = row.slice(0, tab).trim().split(/\s+/);
      return { mode, type, size: Number(size), path: row.slice(tab + 1 + prefix.length) };
    });
  const problems = skillTreeProblems(rows);
  if (problems.length) {
    fail(400, `too large for a skill (at most ${SKILL_LIMITS.files} files, ${SKILL_LINKS_AND_FOLDERS_MAX} links and folders and 8 MB): ${problems.join('; ')}`, { problems });
  }
  await git(['--git-dir', scratch, '-c', 'core.autocrlf=false', 'archive', '--format=tar', '-o', join(scratch, 'export.tar'), ...(pick ? [sha, '--', pick] : [sha])]);
  mkdirSync(dest, { recursive: true, mode: 0o700 });
  const strip = pick ? ['--strip-components', String(pick.split('/').length)] : [];
  await execFileP('tar', ['-xf', 'export.tar', '-C', dest.replace(/\\/g, '/'), ...strip], { cwd: scratch, timeout: 120_000, killSignal: 'SIGKILL' });
  return { sha, subdir: pick, candidates: offered };
}

const defaultFetchGit = (a) => (gitAvailable() ? gitFetch(a) : fetchGitHttps(a));

const gitReason = (e) => redactHead(gitReasonLine(e?.stderr || e?.message || e), 300);

async function stageGit(source, dir, fetchGit, exact) {
  const ref = source.ref || null;
  const subdir = exact ? (source.subdir ?? '') : (source.subdir || null);
  let got;
  try {
    got = await fetchGit({ url: source.url, ref, subdir, dest: dir, scratch: `${dir}.git` });
  } catch (e) {
    if (e instanceof SkillLibraryError) throw e;
    fail(400, `git: could not fetch ${ref ?? 'the default branch'} from ${source.url}: ${gitReason(e)}`);
  } finally {
    rmSync(`${dir}.git`, { recursive: true, force: true });
  }
  if (got.subdir === null) {
    const where = `${source.url} at ${got.sha.slice(0, 7)}`;
    fail(400, subdir === '' ? `no SKILL.md at the root of ${where}`
      : subdir !== null ? `no SKILL.md in folder "${subdir}" of ${where}`
      : got.candidates.length ? `pick the skill's folder in ${where}: ${got.candidates.join(', ')}`
      : `no SKILL.md in a folder Worca can import in ${where}`,
    { candidates: got.candidates });
  }
  const folder = got.subdir ? basename(got.subdir) : source.url.replace(/(?<!\/)\/+$/, '').split(/[/:]/).pop().replace(/\.git$/i, '');
  return { folder, origin: { kind: 'git', url: source.url, ref, subdir: got.subdir, sha: got.sha } };
}

function checkPaste(source) {
  if (typeof source.content !== 'string' || !source.content.trim()) fail(400, 'paste: the SKILL.md text is required');
  if (Buffer.byteLength(source.content) > SKILL_LIMITS.fileBytes) fail(400, 'SKILL.md: larger than 1 MB');
  if (source.name != null && typeof source.name !== 'string') fail(400, 'paste: the name must be text');
}

async function stage(source, { fetchGit, update = null }) {
  const kind = source?.kind;
  if (!['dir', 'paste', 'home', 'git'].includes(kind)) fail(400, 'source.kind must be dir, paste, home or git');
  let local = null;
  if (kind === 'dir' || kind === 'home') {
    local = localSource(source);
    precheck(local.src);
  } else if (kind === 'paste') {
    checkPaste(source);
  } else {
    if (typeof source.subdir === 'string' && source.subdir.length > GIT_FOLDER_MAX) fail(400, `folder: at most ${GIT_FOLDER_MAX} characters`);
    if (update === null && typeof source.subdir === 'string') source = { ...source, subdir: source.subdir.replace(/^(?:\.?\/)+/, '').replace(/(?<!\/)\/+$/, '') };
    checkGitSource(source);
  }
  sweepStages();
  mkdirSync(stagesDir(), { recursive: true, mode: 0o700 });
  const spelled = (p) => { try { return realpathSync.native(p); } catch { return p; } };
  const stagesReal = spelled(stagesDir());
  const srcReal = local && spelled(local.src);
  if (local && (stagesReal === srcReal || stagesReal.startsWith(srcReal + sep))) fail(400, "folder: it holds Worca's own import folder");
  const id = randomBytes(8).toString('hex');
  const dir = join(stagesDir(), id);
  try {
    let folder;
    let origin;
    if (local) {
      copyTree(local.src, dir);
      ({ folder, origin } = local);
    } else if (kind === 'paste') {
      mkdirSync(dir, { mode: 0o700 });
      writeFileSync(join(dir, 'SKILL.md'), source.content, { mode: 0o600 });
      folder = source.name;
      origin = null;
    } else {
      ({ folder, origin } = await stageGit(source, dir, fetchGit, update !== null));
    }
    writeJsonAtomic(`${dir}.json`, update ? { origin, update } : { origin }, { mode: 0o600 });
    const name = update ?? proposedName(dir, folder);
    return { stage: id, dir, name, inspection: inspectSkillDir(dir, { name }) };
  } catch (e) {
    dropStage(dir);
    throw e;
  }
}

export async function stageImport(source, { fetchGit = defaultFetchGit } = {}) {
  return stage(source, { fetchGit });
}

export function discardStage(stage) {
  dropStage(stageDirOf(stage));
}

export function listHomeSkills() {
  const root = join(homedir(), '.claude', 'skills');
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return []; }
  return entries
    .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && isValidSkillName(e.name) && existsSync(join(root, e.name, 'SKILL.md')))
    .map((e) => ({ name: e.name, description: readSkillMd(join(root, e.name))?.description ?? '' }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export async function updatePreview(name, { fetchGit = defaultFetchGit } = {}) {
  const nameProblem = skillNameProblem(name);
  if (nameProblem) fail(400, nameProblem);
  const lib = readSkillLibrary();
  if (lib.newer) fail(409, 'the skill library needs a newer Worca');
  if (lib.damaged) fail(409, 'the skill library file skills/library.json is damaged; fix it or remove it');
  if (!Object.hasOwn(lib.skills, name)) fail(404, `no skill named "${name}" in the library`);
  const o = lib.skills[name].origin;
  const source = o?.kind === 'dir' ? { kind: 'dir', path: o.path }
    : o?.kind === 'home' ? { kind: 'home', name: o.name }
    : o?.kind === 'git' ? { kind: 'git', url: o.url, ref: o.ref, subdir: o.subdir }
    : fail(400, 'this skill was pasted: it has no origin to update from');
  const s = await stage(source, { fetchGit, update: name });
  const now = skillFileDigests(s.dir);
  const was = skillFileDigests(join(skillsDir(), name));
  return {
    stage: s.stage,
    added: Object.keys(now).filter((p) => !Object.hasOwn(was, p)),
    removed: Object.keys(was).filter((p) => !Object.hasOwn(now, p)),
    changed: Object.keys(now).filter((p) => Object.hasOwn(was, p) && was[p] !== now[p]),
    inspection: s.inspection,
  };
}
