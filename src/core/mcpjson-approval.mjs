import { readFileSync, realpathSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { lstat, realpath, stat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { isObj } from '../shared/is.mjs';
import { readMcpFile, mcpjsonApproval } from './run-context.mjs';
import { worcaHome } from './projects.mjs';
import { realOnDisk } from './fs-scope.mjs';
import { appendGitExclude, gitExcludeFile, projectFileOwned } from './engines/project-files.mjs';
import { readRegularText } from './regular-file.mjs';
import { inRealFolder } from './real-folder.mjs';
import { writeFileAtomic, writeJsonAtomic } from './fs-atomic.mjs';
import { readJsonFileSync } from './json-file.mjs';
import { readJsonToChange } from './json-store.mjs';
import { agentIdentity } from './agent-user.mjs';
import { SYNC_GIT_LIMIT, gitAvailable, gitMissingError } from './git-available.mjs';
import { guardedGitEnvSync } from './git-guard.mjs';

const LOCAL = join('.claude', 'settings.local.json');
const AGY_MCP_REL = join('.agents', 'mcp_config.json');

function cerr(message, code) {
  return Object.assign(new Error(message), { code });
}

function parseAgyMcpConfig(text) {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return body.trim() === '' ? {} : JSON.parse(body);
}

function git(projectDir, args) {
  if (!gitAvailable()) throw gitMissingError();
  return execFileSync('git', args, { ...SYNC_GIT_LIMIT, cwd: projectDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, env: guardedGitEnvSync(projectDir) });
}

export function localSettingsTracked(projectDir) {
  if (!gitAvailable()) return false;
  try {
    git(projectDir, ['ls-files', '--error-unmatch', '--', LOCAL]);
    return true;
  } catch (err) {
    // Why: Git gave no answer: say tracked, or Approve could write an approval into a committed file.
    return !(err?.status === 1 || err?.status === 128);
  }
}

function keepOutOfGit(projectDir) {
  if (!gitAvailable()) return;
  const exclude = gitExcludeFile(projectDir);
  if (!exclude) return;
  try { if (!statSync(exclude).isFile()) return; } catch (err) { if (err?.code !== 'ENOENT') return; }
  try {
    git(projectDir, ['check-ignore', '-q', '--', LOCAL]);
    return;
  } catch (err) {
    if (err?.status !== 1) return;
  }
  try {
    const prefix = git(projectDir, ['rev-parse', '--show-prefix']).trim();
    appendGitExclude(projectDir, exclude, `\n# worca: Claude Code local settings\n/${prefix}${LOCAL.split('\\').join('/')}\n`);
  } catch {}
}

async function readAgyRepoMcp(dir) {
  if (!dir) return { present: false, servers: null, error: null };
  const agyDir = join(dir, '.agents');
  try {
    if ((await lstat(agyDir)).isSymbolicLink()) {
      return { present: true, servers: null, error: '.agents is a symlink; it may point outside the checkout' };
    }
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return { present: false, servers: null, error: null };
    return { present: true, servers: null, error: err?.code || 'read error' };
  }
  const file = join(dir, AGY_MCP_REL);
  try {
    const st = await lstat(file);
    if (st.isSymbolicLink()) {
      return { present: true, servers: null, error: '.agents/mcp_config.json is a symlink; it may point outside the checkout' };
    }
    if (!st.isFile()) return { present: true, servers: null, error: 'not a regular file' };
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return { present: false, servers: null, error: null };
    return { present: true, servers: null, error: err?.code || 'read error' };
  }
  if (projectFileOwned('gemini', file)) return { present: false, servers: null, error: null };
  let text;
  try { text = await readRegularText(file); }
  catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return { present: false, servers: null, error: null };
    return { present: true, servers: null, error: err?.code || err?.message || 'read failed' };
  }
  let doc;
  try { doc = parseAgyMcpConfig(text); }
  catch (err) { return { present: true, servers: null, error: err?.message || 'invalid JSON' }; }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { present: true, servers: null, error: 'not a JSON object' };
  }
  if (doc.mcpServers === undefined || doc.mcpServers === null) return { present: true, servers: [], entries: {}, error: null };
  if (typeof doc.mcpServers !== 'object' || Array.isArray(doc.mcpServers)) {
    return { present: true, servers: null, error: 'mcpServers is not an object' };
  }
  return { present: true, servers: Object.keys(doc.mcpServers).sort(), entries: doc.mcpServers, error: null };
}

const AGY_PINS_FILE = 'agy-mcp-approvals.json';
const agyPinsFile = () => join(worcaHome(), AGY_PINS_FILE);
const AGY_PINS = { holds: (v) => isObj(v.projects ?? {}) };

export function agyEntryFingerprint(entry) {
  const canon = (v) => (Array.isArray(v) ? v.map(canon)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
  return `sha256:${createHash('sha256').update(JSON.stringify(canon(entry ?? null))).digest('hex')}`;
}

function pinsKeys(projectDir) {
  let typed;
  try { typed = realpathSync(projectDir); } catch { typed = resolve(projectDir); }
  return [typed, realOnDisk(projectDir)];
}

function agyPinsOf(projectDir, { projects } = readJsonFileSync(agyPinsFile(), {}, { accept: 'record' })) {
  return (projectDir ? pinsKeys(projectDir) : []).map((key) => projects?.[key]).filter(isObj);
}

function pinAgyServers(projectDir, entries, names) {
  const doc = readJsonToChange(agyPinsFile(), AGY_PINS);
  for (const pins of agyPinsOf(projectDir, doc)) for (const n of names) delete pins[n];
  const key = pinsKeys(projectDir).at(-1);
  const pins = isObj(doc.projects?.[key]) ? { ...doc.projects[key] } : {};
  for (const n of names) pins[n] = agyEntryFingerprint(entries[n]);
  writeJsonAtomic(agyPinsFile(), { ...doc, projects: { ...doc.projects, [key]: pins } }, { mode: 0o600 });
}

async function agyVerdict(projectDir, entries, { homeDir = homedir(), git = true } = {}) {
  const claude = await mcpjsonApproval(projectDir, homeDir, () => {}, { git });
  const pins = agyPinsOf(projectDir);
  return (name) => {
    if (claude(name) === 'disabled') return 'disabled';
    const approved = pins.filter((p) => Object.hasOwn(p, name)).map((p) => p[name]);
    if (!approved.length) return 'unapproved';
    return approved.includes(agyEntryFingerprint(entries?.[name])) ? 'approved' : 'changed';
  };
}

export async function unapprovedAgyMcpStatus(cwd, projectDir = cwd, { homeDir = homedir(), git = true } = {}) {
  const r = await readAgyRepoMcp(cwd);
  const none = { unapproved: [], changed: [], disabled: [], approved: [] };
  if (!r.present) return { blocked: false, reason: null, ...none, error: null };
  if (r.error) return { blocked: true, reason: 'invalid', ...none, error: r.error };
  if (!r.servers?.length) return { blocked: false, reason: null, ...none, error: null };
  const verdict = await agyVerdict(projectDir || cwd, r.entries, { homeDir, git });
  const lists = { unapproved: [], changed: [], disabled: [], approved: [] };
  for (const name of r.servers) lists[verdict(name)].push(name);
  const reason = lists.unapproved.length ? 'unapproved' : lists.changed.length ? 'changed' : lists.disabled.length ? 'disabled' : null;
  return { blocked: !!reason, reason, ...lists, error: null };
}

export function agyMcpRefusalText(status, { dirLabel = null } = {}) {
  const where = dirLabel ? `${dirLabel}: ` : '';
  if (status?.error) {
    return `refusing to start Antigravity (AGY): ${where}.agents/mcp_config.json cannot be checked (${status.error}); remove or fix it first`;
  }
  const unapproved = status?.unapproved || [];
  const changed = status?.changed || [];
  const disabled = status?.disabled || [];
  if (unapproved.length || changed.length) {
    const parts = [];
    if (unapproved.length) parts.push(`unapproved MCP ${unapproved.length === 1 ? 'server' : 'servers'} (${unapproved.join(', ')})`);
    if (changed.length) parts.push(`MCP ${changed.length === 1 ? 'server' : 'servers'} changed since approved (${changed.join(', ')})`);
    const pron = unapproved.length + changed.length === 1 ? 'it' : 'them';
    const disNote = disabled.length ? ` (and disabled ${disabled.length === 1 ? 'server' : 'servers'}: ${disabled.join(', ')})` : '';
    return `refusing to start Antigravity (AGY): ${where}.agents/mcp_config.json defines ${parts.join(' and ')}${disNote}; Antigravity starts every server in that file automatically. Approve ${pron} on Project › Sets before running on Antigravity`;
  }
  if (disabled.length) {
    const noun = disabled.length === 1 ? 'server' : 'servers';
    const pron = disabled.length === 1 ? 'it' : 'them';
    return `refusing to start Antigravity (AGY): ${where}.agents/mcp_config.json defines MCP ${noun} turned off in Claude settings (${disabled.join(', ')}), which Antigravity cannot skip; remove ${pron} from .agents/mcp_config.json or re-enable ${pron} before running on Antigravity`;
  }
  return '';
}

export function agyUserMcpStatus({ homeDir = homedir() } = {}) {
  if (!homeDir) return { servers: [], error: null };
  const file = join(homeDir, '.gemini', 'config', 'mcp_config.json');
  let text;
  try { text = readFileSync(file, 'utf8'); }
  catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return { servers: [], error: null };
    return { servers: [], error: err?.code || 'read error' };
  }
  let doc;
  try { doc = parseAgyMcpConfig(text); }
  catch { return { servers: [], error: 'invalid JSON' }; }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { servers: [], error: 'not a JSON object' };
  if (doc.mcpServers === undefined || doc.mcpServers === null) return { servers: [], error: null };
  if (typeof doc.mcpServers !== 'object' || Array.isArray(doc.mcpServers)) {
    return { servers: [], error: 'mcpServers is not an object' };
  }
  return { servers: Object.keys(doc.mcpServers).sort(), error: null };
}

export async function committedMcpStatus(projectDir, { homeDir = homedir() } = {}) {
  const { servers: mcpRaw, parseError, readError } = await readMcpFile(join(projectDir, '.mcp.json'));
  const error = parseError || (readError && readError !== 'ENOENT' ? readError : null);
  const agy = await readAgyRepoMcp(projectDir);
  const mcpNames = mcpRaw ? Object.keys(mcpRaw).sort() : [];
  const agyNames = agy.servers ? [...agy.servers] : [];
  const hasAgy = agy.present && (agyNames.length > 0 || !!agy.error);
  if (!mcpRaw && !hasAgy) return { servers: [], canApprove: false, error };
  const verdict = mcpNames.length ? await mcpjsonApproval(projectDir, homeDir, () => {}) : null;
  const agyOf = agyNames.length ? await agyVerdict(projectDir, agy.entries, { homeDir }) : null;
  const mcpSet = new Set(mcpNames);
  const agySet = new Set(agyNames);
  const allNames = [...new Set([...mcpNames, ...agyNames])].sort();
  const servers = allNames.map((name) => {
    if (!agySet.has(name)) return { name, status: verdict(name) };
    const agyStatus = agyOf(name);
    if (!mcpSet.has(name)) return { name, status: agyStatus, source: '.agents/mcp_config.json' };
    const mcpStatus = verdict(name);
    return { name, status: agyStatus !== 'approved' ? agyStatus : mcpStatus, source: '.mcp.json, .agents/mcp_config.json' };
  });
  const canApprove = mcpNames.length || !agyNames.length ? !localSettingsTracked(projectDir) : true;
  if (!hasAgy) return { servers, canApprove, error: null };
  return {
    servers,
    canApprove,
    error,
    agyServers: agyNames.map((name) => ({ name, status: agyOf(name) })),
    ...(agy.error ? { agyError: agy.error } : {}),
  };
}

export async function unapprovedMcpjsonNames(cwd, projectDir = cwd, { homeDir = homedir(), git = true } = {}) {
  if (!cwd) return [];
  const { servers } = await readMcpFile(join(cwd, '.mcp.json'));
  if (!servers || !Object.keys(servers).length) return [];
  const verdict = await mcpjsonApproval(projectDir || cwd, homeDir, () => {}, { git });
  // Why: Disabled servers too: a work tree lacks the settings file that turned them off, and claude -p starts all.
  return Object.keys(servers).filter((n) => verdict(n) !== 'approved').sort();
}

async function localSettingsPlace(projectDir) {
  const file = join(projectDir, LOCAL);
  const isLink = (p) => lstat(p).then((st) => st.isSymbolicLink(), () => false);
  const refuse = (why) => cerr(`${file} ${why}, so Worca does not write there. Make it a file of this project, then approve again.`, 'LOCAL_LINKED');
  const missing = (err) => { if (err?.code !== 'ENOENT') throw err; return null; };
  const root = await realpath(projectDir);
  let real = await realpath(file).catch(missing);
  if (!real) {
    if (await isLink(file)) throw refuse('is a link that leads nowhere');
    const dir = await realpath(dirname(file)).catch(missing);
    if (!dir && await isLink(dirname(file))) throw refuse('is in a folder that is a link leading nowhere');
    real = join(dir ?? join(root, dirname(LOCAL)), basename(file));
  }
  const way = relative(root, real);
  const inside = !isAbsolute(way) && way.split(sep)[0] !== '..';
  if (!inside && agentIdentity()) throw refuse('is a link that leads out of the project');
  return { real, base: inside ? root : dirname(real) };
}

export async function approveCommittedMcp(projectDir, names) {
  const { servers: mcpRaw } = await readMcpFile(join(projectDir, '.mcp.json'));
  const agy = await readAgyRepoMcp(projectDir);
  const inMcp = new Set(Object.keys(mcpRaw || {}));
  const inAgy = new Set(agy.servers || []);
  const unknown = names.filter((n) => typeof n !== 'string' || (!inMcp.has(n) && !inAgy.has(n)));
  if (!names.length || unknown.length) throw cerr(`Not a server of this project's .mcp.json or .agents/mcp_config.json: ${unknown.join(', ') || '(none given)'}`, 'UNKNOWN_SERVER');
  const mcpNames = names.filter((n) => inMcp.has(n));
  const agyNames = names.filter((n) => inAgy.has(n));
  if (mcpNames.length && localSettingsTracked(projectDir)) {
    throw cerr('This repository tracks .claude/settings.local.json, so an approval there does not count. Approve the servers in ~/.claude/settings.json instead.', 'LOCAL_TRACKED');
  }
  if (agyNames.length) readJsonToChange(agyPinsFile(), AGY_PINS);
  if (!mcpNames.length) { pinAgyServers(projectDir, agy.entries, agyNames); return; }
  const { real, base } = await localSettingsPlace(projectDir);
  const isNew = await inRealFolder(base, dirname(real), async (folder) => {
    const at = folder.at(basename(real));
    let doc = {};
    let text = null;
    try { text = await readRegularText(at); } catch (err) { if (err?.code !== 'ENOENT') throw err; }
    if (text !== null && text.trim()) {
      try { doc = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch { doc = null; }
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw cerr(`${join(projectDir, LOCAL)} is not a JSON object; fix it first.`, 'LOCAL_INVALID');
    }
    const list = (v) => (Array.isArray(v) ? v.filter((n) => typeof n === 'string') : []);
    doc.enabledMcpjsonServers = [...new Set([...list(doc.enabledMcpjsonServers), ...mcpNames])];
    if (Array.isArray(doc.disabledMcpjsonServers)) doc.disabledMcpjsonServers = list(doc.disabledMcpjsonServers).filter((n) => !mcpNames.includes(n));
    const mode = text === null ? undefined : (await stat(at)).mode & 0o777;
    await writeFileAtomic(at, `${JSON.stringify(doc, null, 2)}\n`, { mode });
    return text === null;
  });
  if (isNew) keepOutOfGit(projectDir);
  if (agyNames.length) pinAgyServers(projectDir, agy.entries, agyNames);
}
