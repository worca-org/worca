import { closeSync, constants as fsConstants, existsSync, lstatSync, openSync, readdirSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { safeEmit } from '../engines/spawn.mjs';
import { tryGuardHookEntry, withTryDeny, settingsCanaryHookEntry, SETTINGS_CANARY_PREFIX, SETTINGS_IGNORED_FILE, SETTINGS_IGNORED_TEXT } from './try-guard-env.mjs';
import { signInSettingsOf, safetySettingsOf, CARRY_WARNING_PREFIX } from './try-carry.mjs';

export function permissionListsOf(rules) {
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) return null;
  const out = {};
  for (const [k, v] of Object.entries(rules)) {
    if ((k === 'allow' || k === 'ask' || k === 'deny') && Array.isArray(v)) out[k] = v.filter((x) => typeof x === 'string');
  }
  return Object.keys(out).length ? out : null;
}

export function tryPayloadParts(permissionRules, { tryGuard = null, signInSettings = null, safetySettings = null } = {}) {
  const tg = tryGuard ? tryGuardHookEntry() : null;
  const rules0 = tg ? withTryDeny(permissionRules) : permissionRules;
  const safety = safetySettingsOf(safetySettings);
  const rules = permissionListsOf(safety && safety.deny.length
    ? { ...(rules0 && typeof rules0 === 'object' ? rules0 : {}), deny: [...new Set([...(rules0 && Array.isArray(rules0.deny) ? rules0.deny : []), ...safety.deny])] }
    : rules0);
  const signIn = signInSettingsOf(signInSettings);
  return { tg, rules, safety, signIn, top: { ...(signIn ?? {}), ...(safety && safety.sandbox ? { sandbox: safety.sandbox } : {}) } };
}

export function addTryHooks(settings, tg, tryGuard) {
  if (!tg) return;
  settings.hooks = settings.hooks ?? {};
  settings.hooks.PreToolUse = [...(settings.hooks.PreToolUse ?? []), tg];
  settings.disableAllHooks = false;
  if (typeof tryGuard.canary === 'string' && tryGuard.canary) {
    settings.hooks.SessionStart = [...(settings.hooks.SessionStart ?? []), settingsCanaryHookEntry(tryGuard.canary)];
  }
}

export const carriesFileSettings = (opts) => !!(signInSettingsOf(opts.signInSettings) || safetySettingsOf(opts.safetySettings));

export function settingsFilePlan({ opts, dir, files, payload, inlineLength, buildArgs }) {
  const settingsFile = join(dir, 'settings.json');
  return { args: buildArgs(opts, { settingsFile }), stdin: null, files: [...files, { path: settingsFile, content: JSON.stringify(payload.settings) }], staged: false, inlineLength };
}

export const STAGING_PREFIX = 'worca-claude-';
export const TRY_STAGING_PREFIX = `${STAGING_PREFIX}try-`;
export const stagingPrefixFor = (opts) => (opts && (opts.tryGuard || opts.pluginsOff === true || carriesFileSettings(opts))
  ? TRY_STAGING_PREFIX : STAGING_PREFIX);
export const STAGING_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// Why: One folder it cannot read must not end the sweep: the others may hold a carried sign-in.
export function sweepStaleStagingDirs({ dir = tmpdir(), maxAgeMs = STAGING_MAX_AGE_MS, now = Date.now() } = {}) {
  const removed = [];
  let names = [];
  try { names = readdirSync(dir).filter((n) => n.startsWith(TRY_STAGING_PREFIX)); } catch { return removed; }
  // Why: One folder that throws must not end the sweep: the ones after it may hold a carried sign-in.
  for (const name of names) {
    const p = join(dir, name);
    try {
      const st = lstatSync(p);
      if (!st.isDirectory()) continue;
      let newest = st.mtimeMs;
      for (const f of readdirSync(p)) { try { newest = Math.max(newest, lstatSync(join(p, f)).mtimeMs); } catch {} }
      if (now - newest < maxAgeMs) continue;
      rmSync(p, { recursive: true, force: true });
      removed.push(name);
    } catch {}
  }
  return removed;
}

// Why: An agent can plant a link or a pipe here: Windows has no O_NOFOLLOW,
// and the lstat alone misses one swapped in after it.
function appendNoFollow(file, text) {
  let st = null;
  try { st = lstatSync(file); } catch (e) { if (e && e.code !== 'ENOENT') throw e; }
  if (st && (!st.isFile() || st.nlink > 1)) throw new Error(`refusing to write through a link: ${file}`);
  const fd = openSync(file, fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_CREAT | (fsConstants.O_NOFOLLOW ?? 0), 0o644);
  try { writeSync(fd, text); } finally { closeSync(fd); }
}

function writeSettingsIgnored(dir, text) {
  try { appendNoFollow(join(dir, SETTINGS_IGNORED_FILE), text); return; } catch {}
  writeFileSync(join(dir, `settings-ignored-${randomBytes(8).toString('hex')}.ndjson`), text, { encoding: 'utf8', flag: 'wx', mode: 0o644 });
}

export function settingsCanary({ pluginsOff, tryGuard, onEvent }) {
  const path = pluginsOff === true && tryGuard && typeof tryGuard.logFile === 'string' && tryGuard.logFile
    ? join(dirname(tryGuard.logFile), `${SETTINGS_CANARY_PREFIX}${process.pid}-${randomBytes(6).toString('hex')}`) : null;
  let sessionStarted = false;
  let judged = false;
  // Why: A throw from verdict() or remove() lands in the spawn's close event and ends the server.
  return {
    path,
    tryGuard: path ? { ...tryGuard, canary: path } : tryGuard,
    saw(evt) { if (evt?.type === 'system' && evt?.subtype === 'init') sessionStarted = true; },
    verdict() {
      if (!path || !sessionStarted || judged) return;
      judged = true;
      try {
        if (existsSync(path)) return;
        writeSettingsIgnored(dirname(tryGuard.logFile), `${JSON.stringify({ ts: new Date().toISOString(), why: 'settings canary missing' })}\n`);
      } catch {}
      safeEmit(onEvent, { type: 'stderr', stream: 'err', text: `${CARRY_WARNING_PREFIX}${SETTINGS_IGNORED_TEXT}` });
    },
    judgeThen(fn) { return (...a) => { this.verdict(); return fn(...a); }; },
    // Why: A throw here leaves the spawn unsettled for good, and an agent can put a folder at this path.
    remove() { if (path) { try { rmSync(path, { force: true }); } catch {} } },
  };
}
