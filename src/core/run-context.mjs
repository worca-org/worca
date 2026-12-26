import { readdir, stat, lstat, mkdir, realpath, rm, cp, symlink } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve, dirname, basename, isAbsolute } from 'node:path';

import { contextMaxBytesPerFile, contextMaxBytesTotal, skillMount, defaultRoot } from './settings.mjs';
import { pathInside, realOnDisk, spellingsOf } from './fs-scope.mjs';
import { readRunManifest, updateRunManifest, removeInjectedPaths, RUN_MCP_FILE } from './run-manifest.mjs';
import { copyRegularFile, openFolderIn, readRegularBytes, readRegularText } from './regular-file.mjs';
import { writeFileAtomic } from './fs-atomic.mjs';
import { openFolder, removeTreeEntry } from './real-folder.mjs';
import { gitPathOf, injectedRecordsOf, mountFolder, toPosixRel } from './mount-folder.mjs';
import { isValidSkillName } from './skills.mjs';
import { mergePermissionRules } from './guardrails.mjs';
import { screenMcpSecrets, mcpSecretsMode } from './mcp-secrets.mjs';
import { brokerEnabled } from './broker-client.mjs';
import { PROBLEM_REASONS, skipMessage } from './mcp/registry.mjs';
import { managedSettingsFiles } from './skills-registry/host.mjs';
import { SYNC_GIT_LIMIT, gitAnswered, gitAvailable } from './git-available.mjs';
import { gitPlace } from './git-pointer.mjs';
import { guardedGitEnvSync } from './git-guard.mjs';
import { isNoProjectKey } from '../shared/no-project.mjs';
import { plural } from '../shared/text.mjs';

export const MCP_GRANT_MODE = 'server';

export const MAX_IMPORT_DEPTH = 4;

const CLAUDE_MD_FILE = 'CLAUDE.md';
const MCP_FILE = RUN_MCP_FILE;
const NO_MEMORY_PLACEHOLDER = '*(no CLAUDE.md found in this project)*';
const CONTEXT_SOFT_WARN_BYTES = 40960;

const enc = (s) => Buffer.byteLength(String(s ?? ''), 'utf8');
const fmtNum = (n) => String(Math.trunc(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

const isAbsent = (err) => err?.code === 'ENOENT' || err?.code === 'ENOTDIR';

function fsWarner(warnings) {
  const seen = new Set();
  return (p, err) => {
    const code = err?.code || 'unknown error';
    const key = `${p}|${code}`;
    if (seen.has(key)) return;
    seen.add(key);
    warnings.push(
      `\`${p}\` exists but could not be read (${code}); it contributes nothing to this ` +
      'run\'s context. Fix its permissions and re-run to include it.',
    );
  };
}

async function isDir(p, onError) {
  try { return (await stat(p)).isDirectory(); }
  catch (err) { if (!isAbsent(err)) onError?.(p, err); return false; }
}
async function exists(p, onError) {
  try { await stat(p); return true; }
  catch (err) { if (!isAbsent(err)) onError?.(p, err); return false; }
}
async function readTextMaybe(p, onError) {
  // Why: follow: a person may link these files into place; refused, the deny
  // rules in a settings.json are dropped in silence.
  try { return await readRegularText(p, { follow: true }); }
  catch (err) { if (!isAbsent(err)) onError?.(p, err); return null; }
}
async function readBytesMaybe(p, onError) {
  try { return await readRegularBytes(p, { follow: true }); }
  catch (err) { if (!isAbsent(err)) onError?.(p, err); return null; }
}
async function standsIn(dir, p) {
  try { return pathInside(await realpath(dir), await realpath(p)); } catch { return false; }
}
const topOf = async (dir) => (dir === null ? null : realpath(dir).catch(() => ''));
const OUTSIDE = 'it is outside the project, and agents run as another user here';
async function readdirMaybe(p, onError) {
  try { return await readdir(p, { withFileTypes: true }); }
  catch (err) { if (!isAbsent(err)) onError?.(p, err); return []; }
}

function truncateBytes(text, cap) {
  const buf = Buffer.from(String(text ?? ''), 'utf8');
  if (buf.length <= cap) return String(text ?? '');
  let end = Math.max(0, cap);
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString('utf8');
}

function slug(s) {
  const out = String(s ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  return out || 'member';
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

const byProjectKey = (a, b) => (a.projectKey < b.projectKey ? -1 : a.projectKey > b.projectKey ? 1 : 0);
const repoRel = (m) => `repos/${m.worktreeDir ? basename(m.worktreeDir) : m.projectKey}`;

function gitOut(dir, args, env = null) {
  if (!gitAvailable()) return null;
  // Why: An agent can write a checkout's git config: without the guarded env, git could run a program it names.
  const guarded = guardedGitEnvSync(dir, env ? { env } : {});
  try {
    return execFileSync('git', ['-C', dir, ...args], { ...SYNC_GIT_LIMIT, maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'], env: guarded })
      .toString().trim() || null;
  } catch (err) {
    if (gitAnswered(err)) return null;
    throw err;
  }
}

function repoTop(dir) {
  try { return gitOut(dir, ['rev-parse', '--show-toplevel']); } catch {}
  try { return gitPlace(dir)?.top ?? null; } catch { return null; }
}

export async function discoverMemorySources(dir, onError) {
  if (!dir || !(await isDir(dir, onError))) return [];
  const out = [];
  const add = async (rel) => {
    const abs = join(dir, rel);
    try { if ((await stat(abs)).isFile()) out.push({ path: abs, rel }); }
    catch (err) { if (!isAbsent(err)) onError?.(abs, err); }
  };
  await add(CLAUDE_MD_FILE);
  await add(join('.claude', CLAUDE_MD_FILE));
  const rules = (await readdirMaybe(join(dir, '.claude', 'rules'), onError))
    .filter((e) => e.isFile() && e.name.endsWith('.md'))
    .map((e) => e.name)
    .sort();
  for (const name of rules) await add(join('.claude', 'rules', name));
  await add('CLAUDE.local.md');
  return out;
}

export async function discoverProjectAgents(dir, onError) {
  if (!dir) return [];
  return (await readdirMaybe(join(dir, '.claude', 'agents'), onError))
    .filter((e) => e.isFile() && e.name.endsWith('.md'))
    .map((e) => e.name)
    .sort();
}

export async function discoverProjectSettings(dir, onError) {
  if (!dir) return null;
  const file = join(dir, '.claude', 'settings.json');
  const body = await readTextMaybe(file, onError);
  if (body === null) return null;
  try {
    const parsed = JSON.parse(body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { file, keys: null, permissions: null };
    return { file, keys: Object.keys(parsed).sort(), permissions: pickPermissions(parsed.permissions) };
  } catch {
    return { file, keys: null, permissions: null };
  }
}

function pickPermissions(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const deny = Array.isArray(p.deny) ? p.deny.filter((r) => typeof r === 'string' && r.trim()) : [];
  return deny.length ? { deny } : null;
}

const importRe = () => /(^|\s)@([^\s`]+)/g;

async function readInside(target, top, onError) {
  try { return { body: await readRegularBytes(target, { follow: true, root: top }) }; }
  catch (err) {
    if (err?.code === 'EOUTSIDE') return { body: null, outside: true };
    if (!isAbsent(err)) onError?.(target, err);
    return { body: null };
  }
}

export async function resolveImports(text, containingFile, depth = 0, { homeDir = '', within = null } = {}) {
  const unresolved = [];
  const top = await topOf(within);

  const inline = async (spec, file, d) => {
    if (d >= MAX_IMPORT_DEPTH) {
      unresolved.push(`@${spec} not inlined: the @import depth cap of ${MAX_IMPORT_DEPTH} was reached`);
      return `@${spec}`;
    }
    const target = spec.startsWith('~')
      ? join(homeDir || '', spec.slice(1).replace(/^[/\\]/, ''))
      : isAbsolute(spec) ? spec : resolve(dirname(file), spec);
    let reason = '';
    const { body, outside } = await readInside(target, top, (_p, err) => { reason = ` (${err?.code || err?.message})`; });
    if (outside) {
      unresolved.push(`@${spec} not inlined: ${OUTSIDE}`);
      return `@${spec}`;
    }
    if (body === null) {
      unresolved.push(`@${spec} could not be resolved (looked at ${target})${reason}`);
      return `@${spec}`;
    }
    return walk(body.toString('utf8'), target, d + 1);
  };

  const resolveSegment = async (seg, file, d) => {
    if (!seg.includes('@')) return seg;
    let out = '';
    let last = 0;
    const re = importRe();
    let m;
    while ((m = re.exec(seg)) !== null) {
      out += seg.slice(last, m.index) + m[1];
      last = m.index + m[0].length;
      out += await inline(m[2], file, d);
    }
    return out + seg.slice(last);
  };

  const resolveLine = async (line, file, d) => {
    const parts = String(line).split(/(`[^`]*`)/);
    for (let i = 0; i < parts.length; i += 2) parts[i] = await resolveSegment(parts[i], file, d);
    return parts.join('');
  };

  async function walk(body, file, d) {
    const lines = String(body ?? '').split('\n');
    const out = [];
    let fenced = false;
    for (const line of lines) {
      if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; out.push(line); continue; }
      out.push(fenced ? line : await resolveLine(line, file, d));
    }
    return out.join('\n');
  }

  return { text: await walk(text, containingFile, depth), unresolved };
}

function rewriteSkillName(text, name) {
  const s = String(text ?? '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(s);
  if (!m) return null;
  const body = m[1];
  const next = /^name:[ \t]*.*$/m.test(body)
    ? body.replace(/^name:[ \t]*.*$/m, `name: ${name}`)
    : `name: ${name}\n${body}`;
  return s.slice(0, m.index) + `---\n${next}\n---` + s.slice(m.index + m[0].length);
}

export const skillsRelFor = (engine) => (engine && engine !== 'claude' ? join('.agents', 'skills') : join('.claude', 'skills'));

const trackedAt = (worktreeDir, at, env) => (gitOut(worktreeDir, ['ls-files', '-z', '--', `:(literal)${at}`], env) ?? '').split('\0').filter(Boolean);

export function tracksPath(worktreeDir, at, env = null) {
  try { return trackedAt(worktreeDir, at, env).length > 0; } catch { return true; }
}

function ownSkillNames(m, rel, env = null) {
  const at = gitPathOf(m.worktreeDir, `${rel}/_`);
  if (!at) return new Set();
  const folder = dirname(at);
  if (!m.workMode || m.workMode === 'git') return shippedSkillNames(trackedAt(m.worktreeDir, folder, env), folder);
  const files = m.shippedFiles ?? [];
  const names = shippedSkillNames(files, folder);
  const own = rel.split('/').map((_, i, all) => all.slice(0, i + 1).join('/'));
  if (at !== `${rel}/_` && !own.some((p) => files.includes(p))) for (const n of readdirSync(join(m.worktreeDir, folder))) names.add(n);
  return names;
}

export function shippedSkillNames(files = [], rel) {
  const at = toPosixRel(rel);
  const prefix = at === '.' ? '' : `${at}/`;
  return new Set((files || []).filter((p) => typeof p === 'string' && p.startsWith(prefix))
    .map((p) => p.slice(prefix.length).split('/')[0]).filter(Boolean));
}

async function skillCandidates(dir, onError) {
  return (await readdirMaybe(join(dir, '.claude', 'skills'), onError))
    .filter((e) => !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort()
    .map((name) => ({ name, source: join(dir, '.claude', 'skills', name) }));
}

function freeSkillName(taken, name, prefix) {
  if (!taken.has(name)) return name;
  const base = `${prefix}${name}`;
  let effective = base;
  for (let n = 2; taken.has(effective); n++) effective = `${base}-${n}`;
  return effective;
}

export async function previewSetSkillNames({ dirs = [], homeDir = null, setSkills = [] } = {}) {
  const taken = new Set();
  for (const d of [...dirs, homeDir].filter(Boolean)) for (const c of await skillCandidates(d)) taken.add(c.name);
  const out = {};
  for (const s of setSkills) taken.add((out[s.key] = freeSkillName(taken, s.name, s.prefix)));
  return out;
}

export async function realDirsBelow(base, rel) {
  let cur = base;
  for (const part of String(rel).split(/[\\/]/).filter(Boolean)) {
    cur = join(cur, part);
    let st;
    try { st = await lstat(cur); } catch (err) { return err?.code === 'ENOENT'; }
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
  }
  return true;
}

export async function assembleSkills(o) {
  const held = { folder: null };
  try { return await mountSkills(o, held); } finally { await held.folder?.close(); }
}

async function mountSkills({
  target, members = [], projectsRoot, resolutions, homeDir,
  mount = 'copy', trackedNames = new Set(), skipRoot = false, rel = join('.claude', 'skills'), linkUserSkills = false,
  setSkills = [], base = null, links = null, previous = [], agentIsolated = false,
}, held) {
  const warnings = [];
  const onError = fsWarner(warnings);
  const names = [];
  const records = [];
  const renames = {};
  const roster = [];

  const candidates = [];
  for (const m of [...members].sort(byProjectKey)) {
    // Why: A run without a project works in this very folder: read as a
    // source, its skills would replace the agent's own.
    if (m.workMode === 'none') continue;
    for (const c of await skillCandidates(m.projectDir, onError)) {
      candidates.push({
        ...c, cls: 'member', prefix: `${slug(m.projectName || m.projectKey)}-`,
        origin: `${m.projectName || m.projectKey} (${repoRel(m)})`,
        noLink: !!m.workMode && m.workMode !== 'git',
        within: m.projectDir,
      });
    }
  }
  const rootIsHome = skipRoot ||
    (!!projectsRoot && !!homeDir && resolve(projectsRoot) === resolve(homeDir));
  if (!rootIsHome && projectsRoot) {
    for (const c of await skillCandidates(projectsRoot, onError)) {
      candidates.push({ ...c, cls: 'root', prefix: 'root-', origin: `root layer \`${projectsRoot}\``, within: projectsRoot });
    }
  }
  if (rel !== join('.claude', 'skills') && homeDir) {
    for (const c of await skillCandidates(homeDir, onError)) {
      candidates.push({ ...c, cls: 'user', prefix: 'user-', origin: `your skills (\`~/.claude/skills\`)` });
    }
  }
  for (const [name, r] of resolutionEntries(resolutions)) {
    if (!isValidSkillName(name)) {
      warnings.push(
        `skill resolution ${JSON.stringify(name)} was skipped: invalid skill name. A skill name ` +
        'becomes a directory under `.claude/skills/`, so it may contain only letters, digits, `.`, ' +
        '`_` and `-`. This entry (from `run.json`) was not mounted.',
      );
      continue;
    }
    const src = String(r?.source || '');
    if (src !== 'bundle' && !src.startsWith('plugin:')) continue;
    if (!r?.path) continue;
    candidates.push({ name, source: r.path, cls: 'worca-cc', prefix: 'worca-cc-', origin: `worca-cc ${src}` });
  }
  for (const c of setSkills) candidates.push({ ...c, cls: 'set' });
  const setNames = {};

  // Why: Names the checkout ships count as taken: a renamed skill that landed on one would replace it.
  const taken = new Set(trackedNames);

  const openMount = async () => {
    await mkdir(base || target, { recursive: true });
    if (base) return mountFolder(base, join(rel, '_'), { links, create: true });
    return openFolder(target, []);
  };
  for (const cand of candidates) {
    if (trackedNames.has(cand.name)) {
      warnings.push(
        `skill \`${cand.name}\` is tracked in the checkout, so the project's own committed ` +
        `version is kept and the mount is skipped the mount from \`${cand.source}\`.`,
      );
      continue;
    }
    const effective = freeSkillName(taken, cand.name, cand.prefix);
    const renamed = effective !== cand.name;
    // Why: A renamed skill is always a copy: a link keeps the old name, and a
    // rewrite through it changes the person's own file.
    const asLink = (mount === 'symlink' || (linkUserSkills && cand.cls === 'user')) && !renamed && !cand.noLink;
    try {
      const st = await stat(cand.source);
      if (!st.isDirectory()) continue;
      const within = agentIsolated && cand.within ? cand.within : null;
      if (within && !(await standsIn(within, cand.source))) throw new Error(OUTSIDE);
      let why = null;
      try { held.folder ??= await openMount(); } catch (err) { if (err?.code !== 'ENOTDIR') why = err; }
      const { folder } = held;
      if (!folder) {
        warnings.push(why ? `no skill mount: \`${rel}\` in the checkout could not be opened (${why.code || why.message}).`
          : `no skill mount: \`${rel}\` in the checkout is not a real folder, or a link on the way leads to a place worca does not write in (it uses such a link only when the project's own folder has it too and it leads out of that folder).`);
        break;
      }
      // Why: The project may link this folder: the skill found there is the person's own and must not be removed.
      const there = await lstat(folder.at(effective)).catch(() => null);
      const from = there && basename(cand.source) === effective ? await stat(dirname(cand.source)).catch(() => null) : null;
      if ((there?.isDirectory() && there.dev === st.dev && there.ino === st.ino) || (from && `${from.dev}:${from.ino}` === folder.id)) {
        if (previous.some((r) => r?.path === `${toPosixRel(rel)}/${cand.name}`)) continue;
        taken.add(effective);
        names.push(effective);
        roster.push({ name: effective, origin: cand.origin, renamedFrom: null });
        continue;
      }
      await removeTreeEntry(folder, effective);
      if (asLink) await symlink(cand.source, folder.at(effective));
      else await copySkill(cand.source, folder, effective, { within, name: renamed ? effective : null });
    } catch (err) {
      warnings.push(`skill \`${cand.name}\` could not be mounted from \`${cand.source}\`: ${err?.message || err}`);
      continue;
    }
    if (renamed) renames[effective] = cand.name;
    taken.add(effective);
    names.push(effective);
    records.push({
      path: `${toPosixRel(rel)}/${effective}`,
      source: cand.source,
      kind: 'skill',
      ...(asLink ? { mount: 'symlink' } : {}),
    });
    roster.push({ name: effective, origin: cand.origin, renamedFrom: renamed ? cand.name : null });
    if (cand.cls === 'set') setNames[cand.key] = effective;
  }

  if (mount === 'symlink' && names.length) {
    warnings.push(
      'skillMount is set to `symlink`: mounted skills are WRITE-THROUGH, so an agent edit to a ' +
      "skill lands in your real directory and appears in no run diff. Set `skillMount: 'copy'` " +
      'to restore isolation.',
    );
  }
  return { names, records, renames, roster, warnings, setNames };
}

const SKILL_MAX_DEPTH = 64;
const SKILL_MAX_ENTRIES = 20_000;

async function copyInside(from, dest, top, { depth = 0, budget = { left: SKILL_MAX_ENTRIES } } = {}) {
  try {
    for (const name of await readdir(from.at)) {
      if (--budget.left < 0 || depth > SKILL_MAX_DEPTH) throw new Error('it holds too many files, or a folder that links to itself');
      const at = join(from.at, name);
      const st = await stat(at).catch(() => null);
      if (st?.isFile()) await copyRegularFile(at, dest.at(name), { keepMode: true, follow: true, root: top }).catch(leaveOut);
      if (!st?.isDirectory()) continue;
      // Why: Without this bound a folder link that leaves the project shows the
      // agents folder names only the server's user may see.
      const sub = await openFolderIn(top, at).catch(leaveOut);
      if (!sub) continue;
      const into = await dest.child(name, { create: true }).catch(async (err) => { await sub.close(); throw err; });
      if (!into) { await sub.close(); throw new Error(`${name} in the mount is not a real folder`); }
      try { await copyInside(sub, into, top, { depth: depth + 1, budget }); } finally { await into.close(); }
    }
  } finally { await from.close(); }
}
const leaveOut = (err) => { if (!['EOUTSIDE', 'EINVAL', 'ENOENT', 'EACCES', 'ENOTDIR', 'ELOOP'].includes(err?.code)) throw err; return null; };

async function copySkill(source, folder, to, { within, name }) {
  const dest = await folder.child(to, { create: true });
  if (!dest) throw new Error('its place in the mount is not a real folder');
  try {
    const top = within ? await topOf(within) : null;
    if (top !== null) await copyInside(await openFolderIn(top, source), dest, top);
    else await cp(source, dest.at(), { recursive: true, force: true, dereference: true });
    if (!name) return;
    const body = await readRegularText(dest.at('SKILL.md')).catch(() => null);
    const next = body === null ? null : rewriteSkillName(body, name);
    if (next !== null) await writeFileAtomic(dest.at('SKILL.md'), next);
  } catch (err) {
    await removeTreeEntry(folder, to).catch(() => {});
    throw err;
  } finally { await dest.close(); }
}

function resolutionEntries(resolutions) {
  if (resolutions instanceof Map) return [...resolutions.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  if (resolutions && typeof resolutions === 'object') {
    return Object.keys(resolutions).sort().map((k) => [k, resolutions[k]]);
  }
  return [];
}

export function normalizeServerName(raw) {
  const n = String(raw ?? '').replace(/__+/g, '_').replace(/^_+|_+$/g, '');
  return n || 'mcp-server';
}

export async function readMcpFile(file, { within = null } = {}) {
  let readError = null;
  const { body, outside } = await readInside(file, await topOf(within), (_p, err) => { readError = err?.code || err?.message || 'read failed'; });
  if (body === null) return { servers: null, parseError: null, readError: outside ? OUTSIDE : readError };
  const text = body.toString('utf8');
  let data;
  try { data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); }
  catch (err) { return { servers: null, parseError: err?.message || 'invalid JSON', readError: null }; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { servers: null, parseError: 'not a JSON object', readError: null };
  }
  const raw = data.mcpServers ?? data;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { servers: null, parseError: null, readError: null };
  const servers = {};
  for (const [k, v] of Object.entries(raw)) if (v && typeof v === 'object' && !Array.isArray(v)) servers[k] = v;
  return { servers, parseError: null, readError: null };
}

async function pathLikeArg(s, dir) {
  if (typeof s !== 'string' || !s || s.startsWith('-')) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) return false;
  if (isAbsolute(s)) return false;
  if (s.startsWith('./') || s.startsWith('../') || s.includes('/')) return true;
  return exists(join(dir, s));
}

async function transformServer(name, raw, dir, platform) {
  const warnings = [];
  const sub = (v) => (typeof v === 'string' ? v.split('${CLAUDE_PROJECT_DIR}').join(dir) : v);
  const def = {};
  for (const [k, v] of Object.entries(raw)) {
    def[k] = Array.isArray(v)
      ? v.map(sub)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).map(([ek, ev]) => [ek, sub(ev)]))
        : sub(v);
  }

  const rawCommand = typeof raw.command === 'string' ? sub(raw.command) : null;
  const relCommand = !!rawCommand && !isAbsolute(rawCommand) && await pathLikeArg(rawCommand, dir);
  const declaredCwd = typeof def.cwd === 'string' && def.cwd ? resolve(dir, def.cwd) : null;
  const needsCwd = relCommand || !!declaredCwd;

  if (rawCommand && relCommand) def.command = resolve(dir, rawCommand);
  if (Array.isArray(def.args)) {
    const args = [];
    for (const a of def.args) args.push((await pathLikeArg(a, dir)) ? resolve(dir, a) : a);
    def.args = args;
  }
  if (declaredCwd) def.cwd = declaredCwd;

  if (needsCwd && typeof def.command === 'string') {
    if (platform === 'win32') {
      warnings.push(
        `server \`${name}\` declares a project cwd; the POSIX cd-wrap is unavailable on Windows, ` +
        'so it may fail to spawn. Make its command path-independent or run worca under WSL.',
      );
    } else {
      const original = [def.command, ...(Array.isArray(def.args) ? def.args : [])];
      def.command = '/bin/sh';
      def.args = ['-c', 'cd "$1" && shift && exec "$@"', 'worca-cc-cd-wrap', declaredCwd || dir, ...original];
    }
  }
  return { def, warnings };
}

export async function mergeMcpConfigs({
  members = [], projectsRoot, homeDir, isWorkspace = false, platform = process.platform, agentIsolated = false,
  nativeMembers = null,
}) {
  const warnings = [];
  const onError = fsWarner(warnings);
  const servers = {};
  const renames = {};
  const roster = [];
  const nativeOnly = [];
  const byBase = new Map();
  const taken = new Set();

  const sorted = [...members].sort(byProjectKey);

  const sources = [];
  for (const m of sorted) {
    sources.push({ cls: 'member', member: m, dir: m.projectDir, scope: 'project' });
    sources.push({ cls: 'member', member: m, dir: m.projectDir, scope: 'local' });
  }
  if (projectsRoot) sources.push({ cls: 'root', dir: projectsRoot, scope: 'project' });

  const committedByMember = new Map();
  const committed = [];
  if (!isWorkspace) {
    for (const m of nativeMembers ?? sorted) {
      if (!m.worktreeDir) continue;
      const committedFile = join(m.worktreeDir, '.mcp.json');
      const { servers: cs, parseError, readError } = await readMcpFile(committedFile, { within: agentIsolated ? m.worktreeDir : null });
      if (readError) onError(committedFile, { code: readError });
      else if (parseError) warnings.push(`\`${committedFile}\` could not be parsed (${parseError}); the cross-scope duplicate check (V3(d)) was skipped for this member.`);
      if (!cs) continue;
      const map = new Map();
      for (const [k, v] of Object.entries(cs)) {
        map.set(normalizeServerName(k), stableStringify(v));
        committed.push({ name: normalizeServerName(k), rawName: k, def: v, dir: m.worktreeDir, projectDir: m.projectDir });
      }
      committedByMember.set(m.projectKey, map);
    }
  }

  let localStore = null;
  let localStoreError = null;
  const localText = await readTextMaybe(
    join(homeDir || '', '.claude.json'),
    (_p, err) => { localStoreError = `read failed: ${err?.code || err?.message}`; },
  );
  if (localText !== null) {
    try {
      const parsed = JSON.parse(localText);
      localStore = parsed && typeof parsed === 'object' ? parsed : null;
      if (!localStore) localStoreError = 'not a JSON object';
    } catch (err) { localStoreError = err?.message || 'invalid JSON'; }
  }
  const userServers = agentIsolated ? null : localStore?.mcpServers;
  const userScopeNames = userServers && typeof userServers === 'object' && !Array.isArray(userServers) ? Object.keys(userServers).sort() : [];
  const committedNames = [...new Set([...committedByMember.values()].flatMap((m) => [...m.keys()]))].sort();
  const committedRefs = [...new Set([...committedByMember.values()]
    .flatMap((m) => [...m].filter(([, def]) => /\$\{MCPSECRET_/i.test(def)).map(([name]) => name)))].sort();

  for (const src of sources) {
    let raw = null;
    if (src.scope === 'project') {
      const file = join(src.dir, '.mcp.json');
      const { servers: s, parseError, readError } = await readMcpFile(file, { within: agentIsolated ? src.dir : null });
      if (readError) { onError(file, { code: readError }); continue; }
      if (parseError) {
        warnings.push(`\`${file}\` could not be parsed (${parseError}); its MCP servers are not delivered.`);
        continue;
      }
      raw = s;
    } else {
      const m = src.member;
      if (localStore === null) {
        if (localStoreError) warnings.push(localScopeWarning(m, homeDir, localStoreError));
        continue;
      }
      const projects = localStore.projects;
      if (!projects || typeof projects !== 'object' || Array.isArray(projects)) {
        warnings.push(localScopeWarning(m, homeDir, 'no `projects` object'));
        continue;
      }
      const key = m.workMode && m.workMode !== 'git' ? resolve(m.projectDir) : (repoTop(m.projectDir) || resolve(m.projectDir));
      const entry = claudeJsonProject(localStore, key) ?? claudeJsonProject(localStore, m.projectDir);
      if (!entry) continue;
      if (entry.mcpServers === undefined) continue;
      if (!entry.mcpServers || typeof entry.mcpServers !== 'object' || Array.isArray(entry.mcpServers)) {
        warnings.push(localScopeWarning(m, homeDir, 'unexpected shape'));
        continue;
      }
      raw = {};
      for (const [k, v] of Object.entries(entry.mcpServers)) {
        if (v && typeof v === 'object' && !Array.isArray(v)) raw[k] = v;
      }
    }
    if (!raw || !Object.keys(raw).length) continue;

    const originLabel = src.cls === 'root'
      ? `root layer \`${join(src.dir, '.mcp.json')}\``
      : `${src.member.projectName || src.member.projectKey} (${src.scope} scope)`;
    const prefix = src.cls === 'root' ? 'root-' : `${slug(src.member.projectName || src.member.projectKey)}-`;

    for (const rawName of Object.keys(raw).sort()) {
      const base = normalizeServerName(rawName);
      const { def, warnings: tw } = await transformServer(base, raw[rawName], src.dir, platform);
      for (const w of tw) warnings.push(w);
      const hash = stableStringify(def);

      const committed = src.cls === 'member' ? committedByMember.get(src.member.projectKey) : null;
      if (committed && committed.has(base)) {
        if (committed.get(base) === stableStringify(raw[rawName])) {
          if (!nativeOnly.includes(base) && !taken.has(base)) {
            nativeOnly.push(base);
            taken.add(base);
            roster.push({
              name: base, origin: `${originLabel} — identical to the committed \`.mcp.json\` at cwd`,
              renamedFrom: null,
            });
          }
          continue;
        }
        warnings.push(
          `server \`${base}\` is defined both in the committed \`.mcp.json\` and in your working ` +
          'copy; V3(d) recorded **config** scope as effective for this CLI version, so the ' +
          'generated definition is the one that runs.',
        );
      }

      const seen = byBase.get(base) || [];
      if (seen.some((e) => e.hash === hash)) continue;

      let effective = base;
      if (taken.has(effective)) {
        const renameBase = normalizeServerName(`${prefix}${base}`);
        effective = renameBase;
        for (let n = 2; taken.has(effective); n++) effective = `${renameBase}-${n}`;
      }
      if (effective !== rawName) renames[effective] = rawName;
      servers[effective] = def;
      taken.add(effective);
      byBase.set(base, [...seen, { effective, hash }]);
      roster.push({ name: effective, origin: originLabel, renamedFrom: effective === base ? null : base });
    }
  }

  return { servers, renames: { mcpServers: renames }, roster, nativeOnly, warnings, userScopeNames, committedNames, committedRefs, committed };
}

function oneLine(s, max = 200) {
  const t = String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function registryWarnings(layer, catalog, userScopeNames) {
  const out = [];
  if (layer.newer) out.push('MCP registry files need a newer Worca; no registry MCP servers were added to this run');
  const problem = (r) => PROBLEM_REASONS.has(r) || PROBLEM_REASONS.has(r.slice(0, r.indexOf(':') + 1));
  for (const s of layer.skipped) if (s.reason !== 'cap' && problem(s.reason)) out.push(skipMessage(s, catalog));
  const capped = layer.skipped.filter((s) => s.reason === 'cap').length;
  if (capped) out.push(`${capped} registry MCP server ${capped === 1 ? 'copy was' : 'copies were'} left out: a pipeline spawn starts at most 24`);
  for (const c of layer.copies) {
    if (!c.renamedFrom) continue;
    const where = userScopeNames.includes(c.renamedFrom) ? 'your Claude Code config' : 'a project MCP config of this run';
    out.push(`registry copy \`${c.renamedFrom}\` renamed \`${c.name}\`: ${where} already has an MCP server named \`${c.renamedFrom}\``);
  }
  const secrets = Object.keys(layer.env).filter((k) => k.startsWith('MCPSECRET_')).length;
  if (secrets && brokerEnabled()) out.push(`${secrets} registry ${secrets === 1 ? 'secret is' : 'secrets are'} visible to this run's agents (credential broker on)`);
  return out;
}

function localScopeWarning(member, homeDir, why) {
  return (
    `member \`${member.projectKey}\`: local-scope MCP servers could not be read from ` +
    `\`${join(homeDir || '~', '.claude.json')}\` (${why}); promote them to ` +
    `\`${join(member.projectDir, '.mcp.json')}\` to guarantee delivery.`
  );
}

async function readSettingsObject(file, onError) {
  const body = await readTextMaybe(file, onError);
  if (body === null) return null;
  try {
    const v = JSON.parse(body.charCodeAt(0) === 0xfeff ? body.slice(1) : body);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

function trackedInGit(file) {
  if (!gitAvailable()) return false;
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', '--', basename(file)], { ...SYNC_GIT_LIMIT, cwd: dirname(file), stdio: 'ignore', env: guardedGitEnvSync(dirname(file)) });
    return true;
  } catch (err) {
    // Why: A git that gives no answer counts as tracked: else a repository could approve its own MCP servers.
    return !(err?.status === 1 || err?.status === 128);
  }
}

function insideGitTree(file) {
  for (let d = resolve(dirname(file)); ; d = dirname(d)) { if (existsSync(join(d, '.git'))) return true; if (dirname(d) === d) return false; }
}

function claudeJsonProject(doc, projectDir) {
  const projects = doc?.projects;
  if (!projects || typeof projects !== 'object') return null;
  const entry = spellingsOf(projectDir).map((p) => projects[p]).find(Boolean);
  return entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : null;
}

export async function mcpjsonApproval(projectDir, homeDir, onError, { managed = managedSettingsFiles(), git = true } = {}) {
  const local = projectDir && join(projectDir, '.claude', 'settings.local.json');
  const layers = [
    homeDir && { file: join(homeDir, '.claude', 'settings.json'), approves: true },
    homeDir && projectDir && { file: join(homeDir, '.claude.json'), approves: true, pick: (doc) => claudeJsonProject(doc, projectDir) },
    projectDir && { file: join(projectDir, '.claude', 'settings.json'), approves: false },
    local && { file: local, approves: null },
    ...managed.map((file) => ({ file, approves: true })),
  ].filter(Boolean);
  const enabled = new Set();
  const disabled = new Set();
  let all = false;
  for (const layer of layers) {
    const read = await readSettingsObject(layer.file, onError);
    const doc = read && layer.pick ? layer.pick(read) : read;
    if (!doc) continue;
    const approves = layer.approves ?? !(git ? trackedInGit(layer.file) : (gitAvailable() && insideGitTree(layer.file)));
    if (approves) for (const n of Array.isArray(doc.enabledMcpjsonServers) ? doc.enabledMcpjsonServers : []) if (typeof n === 'string') enabled.add(n);
    for (const n of Array.isArray(doc.disabledMcpjsonServers) ? doc.disabledMcpjsonServers : []) if (typeof n === 'string') disabled.add(n);
    if (typeof doc.enableAllProjectMcpServers === 'boolean' && (approves || doc.enableAllProjectMcpServers === false)) all = doc.enableAllProjectMcpServers;
  }
  return (name) => (disabled.has(name) ? 'disabled' : all || enabled.has(name) ? 'approved' : 'unapproved');
}

async function attachCommittedMcp(mcp, { engine, homeDir, platform, onError, warnings, native = false, noGitDirs = new Set() }) {
  const approvals = new Map();
  const unapproved = [];
  for (const c of mcp.committed) {
    if (Object.hasOwn(mcp.servers, c.name)) continue;
    if (!approvals.has(c.projectDir)) approvals.set(c.projectDir, await mcpjsonApproval(c.projectDir, homeDir, onError, { git: !noGitDirs.has(resolve(c.projectDir)) }));
    const verdict = approvals.get(c.projectDir)(c.rawName);
    if (verdict !== 'approved') {
      mcp.nativeOnly = mcp.nativeOnly.filter((n) => n !== c.name);
      if (verdict === 'unapproved') unapproved.push(c.rawName);
      continue;
    }
    const { def, warnings: tw } = await transformServer(c.name, c.def, c.dir, platform);
    for (const w of tw) warnings.push(w);
    mcp.servers[c.name] = def;
    if (c.name !== c.rawName) mcp.renames.mcpServers[c.name] = c.rawName;
    if (!mcp.roster.some((r) => r.name === c.name)) mcp.roster.push({ name: c.name, origin: 'the committed `.mcp.json` at cwd', renamedFrom: null });
  }
  if (unapproved.length) {
    warnings.push(
      `engine ${engine}: MCP servers of the committed .mcp.json that Claude Code has not approved are not ${native ? 'started' : 'attached'}: ${unapproved.join(', ')}. ` +
      'Approve them on the project\'s Sets tab or in Claude Code, or name them in `enabledMcpjsonServers` (or set `enableAllProjectMcpServers`) in ~/.claude/settings.json or the project\'s untracked .claude/settings.local.json; an approval in the committed .claude/settings.json does not count.',
    );
  }
}

export async function auditAncestors(runRoot) {
  const warnings = [];
  if (!runRoot) return warnings;
  let dir = dirname(resolve(runRoot));
  const seen = new Set();
  while (dir && !seen.has(dir)) {
    seen.add(dir);
    const md = join(dir, CLAUDE_MD_FILE);
    if (await exists(md)) {
      warnings.push(`ancestor memory found at \`${md}\`; it loads into every node of this run (§8.6).`);
    }
    const sk = join(dir, '.claude', 'skills');
    if (await isDir(sk)) {
      warnings.push(`ancestor skills found at \`${sk}\`; they are visible to this run (§8.6).`);
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return warnings;
}

export function generateClaudeMd({
  pipelineId, projectsRoot, members = [], graphInstructions,
  rootSections = [], memberSections = new Map(),
  skills = [], servers = [], projectAgents, maxBytesTotal = Infinity,
}) {
  const warnings = [];
  const gi = (key) => (graphInstructions instanceof Map ? graphInstructions.get(key) : graphInstructions?.[key]) || '';
  const agentsOf = (key) => {
    const v = projectAgents instanceof Map ? projectAgents.get(key) : projectAgents?.[key];
    return Array.isArray(v) ? v : [];
  };
  const agentCarriers = [...members].sort(byProjectKey).filter((m) => agentsOf(m.projectKey).length);

  const meta = [];
  const folder = members.length > 0 && members.every((m) => m.workMode === 'folder');
  const mixed = !folder && members.some((m) => m.workMode === 'folder');
  const folders = folder && members.length > 1;
  const none = members.length === 1 && members[0].workMode === 'none';
  meta.push(`# Worca CC run ${pipelineId}`, '');
  meta.push(
    none
      ? 'You are working in a **worca-cc run root** with no project. Your working folder is `work/`: every file you make goes there, and worca keeps them as this run\'s files. The run root holds run metadata only. This file is generated per run — do not edit it.'
      : folders
      ? 'You are working in a **worca-cc run root**. All edits happen inside `repos/<projectKey>`, one copy per project below of that project\'s folder (not a git repository: never run git there); the run root holds run metadata only. This file is generated per run from those projects\' real directories — do not edit it.'
      : folder
      ? 'You are working in a **worca-cc run root**. All edits happen inside `repos/<projectKey>`, a copy of the project\'s folder (not a git repository: never run git there); the run root holds run metadata only. This file is generated per run from the project\'s real directory — do not edit it.'
      : 'You are working in a **worca-cc run root**. All code edits happen inside ' +
        '`repos/<projectKey>`, ' +
        (mixed ? 'one checkout per project below (a git worktree for a Git project, a copy for a Folder project)' : 'one git checkout per project below') +
        '; the run root holds run ' +
        "metadata only. This file is generated per run from those projects' real " +
        'directories — do not edit it.',
    '',
  );
  meta.push('## Run layout', '');
  meta.push(none
    ? '- `work/` — this run\'s working folder (no project, no git). **All files you make go here.**'
    : folders
    ? '- `repos/<projectKey>/` — one copy of each project\'s folder in this run (no git). **All code edits happen here.**'
    : folder
    ? '- `repos/<projectKey>/` — a copy of the project\'s folder (no git). **All code edits happen here.**'
    : mixed
    ? '- `repos/<projectKey>/` — one git worktree per Git project and one copy per Folder project in this run. **All code edits happen here.**'
    : '- `repos/<projectKey>/` — one git worktree per project in this run. **All code edits happen here.**');
  meta.push('- `CLAUDE.md` (this file) — the generated context for the run.');
  meta.push('- `mcp.json` — the merged MCP server config passed to this session.');
  meta.push('- `run.json` — the run manifest (members, mounts, byte budget, warnings).');
  meta.push('');
  meta.push('## Projects in this run', '');
  if (none) meta.push('*(none — a run without a project)*', '');
  else if (!members.length) meta.push('*(none)*', '');
  for (const m of none ? [] : [...members].sort(byProjectKey)) {
    meta.push(`- \`${repoRel(m)}\` — **${m.projectName || m.projectKey}**`);
    meta.push(`  - real directory: \`${m.projectDir}\``);
    if (mixed && m.workMode === 'folder') {
      meta.push('  - Folder project: a copy with no git; the person applies its changes after the run');
    } else {
      if (m.branch) meta.push(`  - branch: \`${m.branch}\``);
      if (m.checkpointRef) meta.push(`  - checkpoint: \`${m.checkpointRef}\``);
    }
    const instruction = gi(m.projectKey).trim();
    if (instruction) meta.push(`  - graph: ${instruction.split('\n').join('\n    ')}`);
    const agents = agentsOf(m.projectKey);
    if (agents.length) meta.push(`  - project sub-agents NOT discoverable this run: ${agents.join(', ')}`);
  }
  meta.push('');
  if (agentCarriers.length) {
    meta.push('## Project sub-agents NOT in force', '');
    meta.push(
      'Your cwd is this run root, so **no member project\'s `.claude/agents` is discoverable ' +
      'by name** — a `subagent_type` naming one would fail to resolve:',
      '',
    );
    for (const m of agentCarriers) {
      meta.push(`- **${m.projectName || m.projectKey}** (\`${repoRel(m)}\`): ${agentsOf(m.projectKey).join(', ')}`);
    }
    meta.push('');
    meta.push('Your personal `~/.claude/agents` still work (inherited environment); for anything ' +
      'else use `"general-purpose"` (or `"Explore"` for pure code search).', '');
  }
  meta.push('## Skills mounted for this run', '');
  if (!skills.length) meta.push('*(none)*');
  for (const s of skills) {
    meta.push(`- \`${s.name}\` — from ${s.origin}${s.renamedFrom ? ` (renamed from \`${s.renamedFrom}\`)` : ''}`);
  }
  meta.push('');
  meta.push('## MCP servers merged for this run', '');
  meta.push(
    'MCP tools are deferred behind tool search in headless mode: search for ' +
    '`mcp__<server>__<tool>` before calling it.',
    '',
  );
  if (!servers.length) meta.push('*(none)*');
  for (const s of servers) {
    meta.push(s.text
      ? `- \`${s.name}\` — ${s.text}`
      : `- \`${s.name}\` — from ${s.origin}${s.renamedFrom ? ` (renamed from \`${s.renamedFrom}\`)` : ''}`);
  }
  const metaText = `${meta.join('\n')}\n`;
  const minimalMeta =
    `# Worca CC run ${pipelineId}\n\n` +
    (none
      ? 'All files you make go in `work/`; the run root holds run metadata only.\n'
      : 'All code edits happen inside `repos/<projectKey>`; the run root holds run metadata only.\n');

  const mem = [];
  if (rootSections.length) {
    mem.push(`## Root instructions (${projectsRoot})`, '');
    for (const s of rootSections) mem.push(`### ${s.rel}`, '', s.text.trimEnd(), '');
  }
  for (const m of none ? [] : [...members].sort(byProjectKey)) {
    mem.push(`## Project: ${m.projectName || m.projectKey} — ${repoRel(m)}`, '');
    const sections = memberSections.get(m.projectKey) || [];
    if (!sections.length) mem.push(NO_MEMORY_PLACEHOLDER, '');
    for (const s of sections) mem.push(`### ${s.rel}`, '', s.text.trimEnd(), '');
  }
  let memText = mem.length ? `${mem.join('\n')}\n` : '';

  let head = metaText;
  const cap = Number.isFinite(maxBytesTotal) ? maxBytesTotal : Infinity;
  if (enc(head) + enc(memText) > cap) {
    warnings.push(
      `generated run context is ${fmtNum(enc(head) + enc(memText))} bytes, above the ` +
      `${fmtNum(cap)}-byte contextMaxBytesTotal budget; the run roster/preamble was trimmed ` +
      'before any project memory. Raise contextMaxBytesTotal to keep the roster whole.',
    );
    const metaBudget = Math.max(0, cap - enc(memText));
    head = enc(minimalMeta) <= metaBudget ? minimalMeta : truncateBytes(minimalMeta, metaBudget);
    if (enc(memText) > cap) {
      const marker = `\n*[worca: context truncated at ${fmtNum(cap)} bytes — raise contextMaxBytesTotal]*\n`;
      head = '';
      memText = truncateBytes(memText, Math.max(0, cap - enc(marker))) + marker;
    }
  }
  const text = head && memText ? `${head}\n${memText}` : head || memText;
  return { text, warnings };
}

export async function assembleRunContext({
  runRoot, members = [], projectsRoot, projectsRootIsDefault = false, isWorkspace = false,
  requiredSkillResolutions, graphInstructions, homeDir, honorByKey = null,
  platform = process.platform, agentIsolated = false, registry = null, settingsScope = null, engine = 'claude',
  engines = [engine],
  setSkills = [],
  mcpStandIn = null,
  gitEnv = null,
  copyMount = false,
}) {
  const warnings = [];
  const onError = fsWarner(warnings);
  const pipelineId = basename(resolve(runRoot));
  const maxBytesPerFile = contextMaxBytesPerFile(settingsScope);
  const maxBytesTotal = contextMaxBytesTotal(settingsScope);
  const mount = copyMount ? 'copy' : skillMount(settingsScope);

  const sorted = [...members].sort(byProjectKey);
  await mkdir(runRoot, { recursive: true });

  const rootUsable = !!projectsRoot && (await isDir(projectsRoot, onError));
  if (projectsRoot && !rootUsable && !projectsRootIsDefault) {
    warnings.push(
      `projects root \`${projectsRoot}\` does not exist or could not be read, so the root ` +
      'context layer (memory, skills, MCP) contributes nothing to this run.',
    );
  }
  const rootIsHome = !!projectsRoot &&
    [homeDir || '', defaultRoot()].some((home) => realOnDisk(home) === realOnDisk(projectsRoot));

  const memberOk = new Map();
  for (const m of sorted) {
    const ok = await isDir(m.projectDir, onError);
    memberOk.set(m.projectKey, ok);
    if (!ok) {
      warnings.push(
        `member \`${m.projectKey}\` real directory \`${m.projectDir}\` is missing or unreadable; ` +
        'degrading to worktree-only context for it (its committed blobs still exist in ' +
        `${repoRel(m)}).`,
      );
    }
  }
  const liveMembers = sorted.filter((m) => memberOk.get(m.projectKey));

  if (rootUsable && !projectsRootIsDefault) {
    for (const m of sorted) {
      if (!m.projectDir || isNoProjectKey(m.projectKey)) continue;
      if (pathInside(projectsRoot, m.projectDir) || pathInside(realOnDisk(projectsRoot), realOnDisk(m.projectDir))) continue;
      warnings.push(
        `member \`${m.projectName || m.projectKey}\` at \`${m.projectDir}\` is not under the ` +
        `projects root \`${projectsRoot}\`. Registration is deliberately unconstrained (§5.1), so ` +
        'this run proceeds and the root context layer is still injected; point `projectsRoot` at an ' +
        'ancestor of your projects if you expected that layer to cover this member natively.',
      );
    }
  }

  // Why: strict: read as empty on a passing disk error, a stale skill mount would be committed into the user's branch.
  const previousRecords = injectedRecordsOf(await readRunManifest(runRoot, { strict: true }));

  const skillsRel = skillsRelFor(engine);
  const agentsRel = join('.agents', 'skills');
  const skillRels = [...new Set([skillsRel, ...(Array.isArray(engines) ? engines : []).map(skillsRelFor)])];
  const injectedPaths = {};
  let skillMountDir = null;
  let skillsOut = { names: [], records: [], renames: {}, roster: [], warnings: [], setNames: {} };
  const primary = sorted[0] || null;
  const nonClaude = [...new Set([engine, ...(Array.isArray(engines) ? engines : [])])].filter((e) => e && e !== 'claude');
  // Why: Every one, not some: beside a Codex step a Copilot step would
  // write through the link into the user's own skills.
  const linkUserSkills = !copyMount && nonClaude.length > 0 && nonClaude.every((e) => e === 'codex') && !agentIsolated && platform !== 'win32';
  const assembleAll = async (base, perRel = () => ({})) => {
    const out = { names: [], records: [], renames: {}, roster: [], warnings: [], setNames: {} };
    for (const rel of skillRels) {
      const one = await assembleSkills({
        target: join(base, rel), base, links: isWorkspace ? false : primary?.mountLinks, previous: previousRecords[isWorkspace ? 'runRoot' : primary?.projectKey] ?? [], agentIsolated, members: liveMembers, projectsRoot: rootUsable ? projectsRoot : null,
        resolutions: requiredSkillResolutions, homeDir, mount, skipRoot: rootIsHome, rel, linkUserSkills,
        setSkills: skillRels.length === 1 || rel === agentsRel ? setSkills : [], ...perRel(rel),
      });
      out.records.push(...one.records);
      for (const w of one.warnings) if (!out.warnings.includes(w)) out.warnings.push(w);
      if (rel === skillsRel) Object.assign(out, { names: one.names, renames: one.renames, roster: one.roster });
      if (skillRels.length === 1 || rel === agentsRel) out.setNames = one.setNames;
    }
    return out;
  };
  if (isWorkspace) {
    skillMountDir = join(runRoot, skillsRel);
    skillsOut = await assembleAll(runRoot);
    if (skillsOut.records.length) injectedPaths.runRoot = skillsOut.records;
  } else if (primary?.worktreeDir && primary.workMode === 'none' && !(await realDirsBelow(primary.worktreeDir, skillsRel))) {
    warnings.push(`no skill mount: \`${skillsRel}\` in the run's work/ is not a real folder.`);
  } else if (primary?.worktreeDir) {
    let tracked = null;
    try {
      tracked = new Map(skillRels.map((rel) => [rel, ownSkillNames(primary, toPosixRel(rel), gitEnv)]));
    } catch (err) {
      warnings.push(`no skill mount: git gave no answer in the checkout, so worca cannot tell which skills the repository ships (${err?.code || err?.message || err}).`);
      skillsOut.records = (previousRecords[primary.projectKey] ?? []).filter((r) => r?.kind === 'skill');
    }
    if (tracked) skillsOut = await assembleAll(primary.worktreeDir, (rel) => ({ trackedNames: tracked.get(rel) }));
    if (tracked || skillsOut.records.length) skillMountDir = join(primary.worktreeDir, skillsRel);
    if (skillsOut.records.length) injectedPaths[primary.projectKey] = skillsOut.records;
  } else if (primary) {
    warnings.push(
      `member \`${primary.projectKey}\` has no checkout registered, so no skill mount was created ` +
      'for this run; only committed and user-scope skills are visible.',
    );
  }
  for (const w of skillsOut.warnings) warnings.push(w);

  const scope = isWorkspace ? 'runRoot' : primary?.projectKey;
  const baseDir = isWorkspace ? runRoot : primary?.worktreeDir;
  if (scope && baseDir && Array.isArray(previousRecords[scope])) {
    const keep = new Set(skillsOut.records.map((r) => r.path));
    const theirs = (old) => {
      if (isWorkspace || gitPathOf(baseDir, old.path) === old.path) return false;
      try { return ownSkillNames(primary, dirname(old.path), gitEnv).has(basename(old.path)); } catch { return true; }
    };
    for (const old of previousRecords[scope]) {
      // Why: Only skills go: an engine config on the record can hold what an agent wrote, and its work would be lost.
      if (old?.kind !== 'skill' || !old.path || keep.has(old.path) || theirs(old)) continue;
      if ((await removeInjectedPaths(baseDir, [old], { links: isWorkspace ? false : primary?.mountLinks })).length) continue;
      warnings.push(`stale skill mount \`${old.path}\` removed: its source \`${old.source}\` is gone.`);
    }
  }

  const mcp = await mergeMcpConfigs({
    members: liveMembers, projectsRoot: rootUsable ? projectsRoot : null, homeDir, isWorkspace, platform, agentIsolated,
    nativeMembers: sorted,
  });
  for (const w of mcp.warnings) warnings.push(w);
  const noGitDirs = new Set(members.filter((m) => m?.workMode && m.workMode !== 'git' && m.projectDir).map((m) => resolve(m.projectDir)));
  if (mcp.committed.length) await attachCommittedMcp(mcp, { engine: engine || 'claude', homeDir, platform, onError, warnings, native: !engine || engine === 'claude', noGitDirs });
  const merged = Object.keys(mcp.servers);
  const screened = screenMcpSecrets(mcp.servers, { mode: mcpSecretsMode() });
  for (const w of screened.warnings) warnings.push(w);
  mcp.servers = screened.servers;
  for (const [name, def] of Object.entries(mcp.servers)) {
    if (!/\$\{MCPSECRET_/i.test(JSON.stringify([def.env, def.headers, def.args, def.url]))) continue;
    delete mcp.servers[name];
    warnings.push(`MCP server \`${name}\` was left out of this run: it references a registry secret (\${MCPSECRET_…}).`);
  }
  const withheld = !!registry && mcp.committedRefs.length > 0;
  for (const n of withheld ? mcp.committedRefs : []) {
    warnings.push(`MCP server \`${n}\` in a committed .mcp.json references a registry secret (\${MCPSECRET_…}); no registry MCP servers were added to this run.`);
  }
  let reg = null;
  if (registry && !withheld) {
    try {
      reg = await registry([...new Set([...merged, ...mcp.nativeOnly, ...mcp.committedNames, ...mcp.userScopeNames])].sort());
    } catch (err) {
      const code = typeof err?.code === 'string' && /^[A-Z][A-Z0-9_]{0,31}$/.test(err.code) ? ` (${err.code})` : '';
      warnings.push(`MCP registry could not be resolved${code}; no registry MCP servers were added to this run`);
    }
  }
  if (reg) {
    const layer = reg.result;
    Object.assign(mcp.servers, layer.servers);
    const nameOf = new Map(sorted.map((m) => [m.projectKey, m.projectName || m.projectKey]));
    for (const c of layer.copies) {
      const projects = c.projects.map((k) => nameOf.get(k) || k).join(', ');
      const text = [oneLine(c.description), `set ${oneLine(c.setName)}`, projects && `projects ${oneLine(projects)}`].filter(Boolean).join(' · ');
      mcp.roster.push({ name: c.name, text: `${text}${c.renamedFrom ? ` (renamed from \`${c.renamedFrom}\`)` : ''}` });
    }
    for (const w of registryWarnings(layer, reg.catalog, mcp.userScopeNames)) warnings.push(w);
  }
  if (typeof mcpStandIn === 'function') {
    const swap = await mcpStandIn({ servers: mcp.servers, copies: reg ? reg.result.copies : [] });
    mcp.servers = swap.servers;
    for (const o of swap.off) warnings.push(`MCP server \`${o.name}\` is switched off in this test try: ${o.why}`);
  }
  const written = Object.keys(mcp.servers).sort();
  let mcpConfigPath = null;
  if (written.length) {
    mcpConfigPath = join(runRoot, MCP_FILE);
    const body = `${JSON.stringify({ mcpServers: Object.fromEntries(written.map((k) => [k, mcp.servers[k]])) }, null, 2)}\n`;
    try { JSON.parse(body); } catch (err) {
      throw new Error(`generated ${MCP_FILE} is not valid JSON: ${err?.message || err}`);
    }
    await writeFileAtomic(mcpConfigPath, body);
  } else {
    // Why: The file of an earlier start can hold servers and secrets that are left out now, so it must go.
    await rm(join(runRoot, MCP_FILE), { force: true });
  }
  const mcpServerNames = [...new Set([...written, ...mcp.nativeOnly])].sort();
  const listed = new Set(mcpServerNames);

  const bySource = {};
  const load = async (dir, src, memberKey, worktreeDir) => {
    const { body: rawBytes, outside } = await readInside(src.path, await topOf(agentIsolated ? dir : null), onError);
    if (outside) warnings.push(`\`${src.path}\` was left out: ${OUTSIDE}`);
    if (rawBytes === null) return null;
    if (!isWorkspace && worktreeDir) {
      const twin = await readBytesMaybe(join(worktreeDir, src.rel), onError);
      if (twin && twin.equals(rawBytes)) return null;
    }
    const { text: resolved, unresolved } = await resolveImports(
      rawBytes.toString('utf8'), src.path, 0, { homeDir, within: agentIsolated ? dir : null },
    );
    for (const u of unresolved) warnings.push(`\`${src.path}\`: ${u}`);
    let body = resolved;
    if (enc(body) > maxBytesPerFile) {
      const original = enc(body);
      body = truncateBytes(body, maxBytesPerFile);
      bySource[src.path] = enc(body);
      warnings.push(
        `\`${src.path}\`${memberKey ? ` (member \`${memberKey}\`)` : ''} truncated: ` +
        `${fmtNum(original)} → ${fmtNum(maxBytesPerFile)} bytes; raise contextMaxBytesPerFile to keep it whole`,
      );
      body += `\n\n*[worca: truncated at ${fmtNum(maxBytesPerFile)} bytes — raise contextMaxBytesPerFile]*`;
    } else {
      bySource[src.path] = enc(body);
    }
    return { rel: src.rel, path: src.path, text: body };
  };

  const rootSections = [];
  if (rootUsable) {
    const runRootUnderRoot = pathInside(realOnDisk(projectsRoot), realOnDisk(runRoot));
    for (const src of await discoverMemorySources(projectsRoot, onError)) {
      const plain = src.rel === CLAUDE_MD_FILE || src.rel === 'CLAUDE.local.md';
      if (plain && runRootUnderRoot) continue;
      if (!plain && rootIsHome) continue;
      if (plain && rootIsHome) continue;
      const section = await load(projectsRoot, src, null, null);
      if (section) rootSections.push(section);
    }
  }
  const memberSections = new Map();
  for (const m of sorted) {
    const list = [];
    if (memberOk.get(m.projectKey)) {
      for (const src of await discoverMemorySources(m.projectDir, onError)) {
        const section = await load(m.projectDir, src, m.projectKey, m.worktreeDir);
        if (section) list.push(section);
      }
    }
    memberSections.set(m.projectKey, list);
  }

  let projectPermissions = null;
  if (isWorkspace) {
    for (const m of sorted) {
      const s = await discoverProjectSettings(m.worktreeDir, onError);
      if (!s || (Array.isArray(s.keys) && s.keys.length === 0)) continue;
      const honored = honorByKey ? honorByKey.get(m.projectKey) !== false : true;
      const lifted = honored && s.permissions ? s.permissions : null;
      if (lifted) projectPermissions = mergePermissionRules(projectPermissions, lifted);
      const lostKeys = s.keys ? s.keys.filter((k) => !(lifted && k === 'permissions')) : null;
      if (Array.isArray(lostKeys) && lostKeys.length === 0) continue;
      const carries = lostKeys
        ? `keys: ${lostKeys.join(', ')}`
        : 'its contents could not be parsed, so what it carries is unknown';
      warnings.push(
        `project hooks/permissions from \`${m.projectName || m.projectKey}\` do not apply on ` +
        'workspace runs (cwd is the run root); move anything essential into an agent\'s frontmatter ' +
        '`tools:` or a `requiresSkills` skill. Not in force this run: `.claude/settings.json` ' +
        `(${carries}).` +
        (lifted ? ' Its deny rules WERE lifted into this run\'s --settings.' : ''),
      );
    }
  }

  const projectAgents = new Map();
  if (isWorkspace) {
    for (const m of sorted) {
      const names = await discoverProjectAgents(m.worktreeDir, onError);
      if (!names.length) continue;
      projectAgents.set(m.projectKey, names);
      warnings.push(
        `project sub-agents from \`${m.projectName || m.projectKey}\` are not discoverable on ` +
        `workspace runs (cwd is the run root); personal \`~/.claude/agents\` still work. ` +
        `Not available by name this run: ${names.join(', ')}.`,
      );
    }
  }

  const doc = generateClaudeMd({
    pipelineId, projectsRoot, members: sorted, graphInstructions,
    rootSections, memberSections,
    skills: skillsOut.roster, servers: mcp.roster.filter((s) => listed.has(s.name)),
    projectAgents,
    maxBytesTotal,
  });
  for (const w of doc.warnings) warnings.push(w);
  const claudeMdPath = join(runRoot, CLAUDE_MD_FILE);
  await writeFileAtomic(claudeMdPath, doc.text);
  const total = enc(doc.text);
  if (total > CONTEXT_SOFT_WARN_BYTES) {
    warnings.push(
      `generated run context is ${fmtNum(total)} bytes; every byte loads at launch in every node ` +
      '(§8.7). Consider trimming project memory.',
    );
  }

  for (const w of await auditAncestors(runRoot)) warnings.push(w);

  const renames = { skills: skillsOut.renames, mcpServers: mcp.renames.mcpServers };
  const bytes = { total, bySource };
  const skillResolutions = Object.fromEntries(
    resolutionEntries(requiredSkillResolutions).filter(([name]) => isValidSkillName(name)),
  );
  const rc = {
    claudeMdPath,
    mcpConfigPath,
    mcpConfigServers: written,
    mcpServerNames,
    skillMountDir,
    injectedSkillNames: skillsOut.names,
    setSkillNames: skillsOut.setNames,
    injectedPaths,
    renames,
    warnings,
    projectPermissions,
    bytes,
    memberCount: sorted.length,
  };
  await updateRunManifest(runRoot, {
    injectedPaths,
    skillResolutions,
    renames,
    bytes,
    warnings,
    projectPermissions,
    capabilities: { mcpGrants: MCP_GRANT_MODE },
    mcpConfigPath,
    mcpServerNames,
    injectedSkillNames: skillsOut.names,
    skillMountDir,
  });
  return rc;
}

export function renderSkillAudit(layer) {
  if (!layer) return '';
  const n = layer.mounted?.length || 0;
  const k = layer.skipped?.length || 0;
  if (layer.blocked) return `${plural(n, 'set skill')} not loaded (${layer.blocked}; ${k} skipped)`;
  if (layer.rel) {
    const mounted = `${plural(n, 'set skill')} in ${layer.rel} (${n ? `${(layer.names || []).join(', ')}; ` : ''}${k} skipped)`;
    return layer.pluginDirs?.length ? `${mounted} and in ${plural(layer.plugins?.length || 0, 'plugin')}` : mounted;
  }
  return `${plural(n, 'set skill')} in ${plural(layer.plugins?.length || 0, 'plugin')} (${k} skipped)`;
}

export function renderContextAudit(rc, skills = null) {
  const count = (v) => (Array.isArray(v) ? v.length : Number(v) || 0);
  const keys = (o) => Object.keys(o || {}).length;
  const ren = (n) => (n ? ` (${n} renamed)` : '');
  return (
    `Context: ${plural(count(rc?.memberCount), 'member')}, ` +
    `${plural(keys(rc?.bytes?.bySource), 'memory source')} inlined (${fmtNum(rc?.bytes?.total)} bytes), ` +
    `${plural(count(rc?.injectedSkillNames), 'skill')} mounted${ren(keys(rc?.renames?.skills))}, ` +
    `${plural(count(rc?.mcpServerNames), 'MCP server')} merged${ren(keys(rc?.renames?.mcpServers))}, ` +
    `${plural(count(rc?.warnings), 'warning')}${skills ? `, ${renderSkillAudit(skills)}` : ''}.`
  );
}
