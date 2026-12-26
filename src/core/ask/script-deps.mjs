import { join } from 'node:path';
import {
  listScripts, readScript, createScript, updateScript, userScriptsDir,
} from '../script-store.mjs';
import { runBenchOnce } from '../script-bench.mjs';
import { normalizeCases } from '../../shared/graph/script-cases.mjs';
import { DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS } from '../../shared/graph/script-meta.mjs';
import { probePython } from '../graph/python-probe.mjs';
import { chatPrefs } from '../settings.mjs';
import { ASK_LIMITS } from './limits.mjs';
import { savedRunNeedsCard, savedScriptDigest } from './script-approval.mjs';
import { deepStrings, restoreMarks } from './mask-guard.mjs';
import { redactAskText, redactAskLines } from './redact.mjs';

export const SCRIPT_ERRORS = Object.freeze({
  keyRequired: 'key is required',
  metaRequired: 'meta is required: a script meta v2 object with displayName, description, runtime and ports',
  sourceRequired: 'source is required: the program text',
  casesType: 'cases must be an array of case objects',
  masked: {
    untagged: 'a redacted value (***, <redacted>) came back without its tag — read the script again with get_script and send every mark back exactly as it stands there (such as ***#1f3a9c20), or ask the user to change the script on the Scripts page',
    broken: 'the text right before or after a redacted value is not as get_script returned it — send the mark back with what it is attached to (a prefix such as ghp_, a private key\'s BEGIN and END lines), or ask the user to change it on the Scripts page',
    unknown: 'a redacted value (***, <redacted>) stands for nothing this script holds now: the script changed since you read it, or the value came from another place — read it again with get_script and send its marks back as they stand there; a credential from another place is not for this chat to copy, so leave it out and ask the user to type it in on the Scripts page after saving',
    foreign: 'a redacted value (***, <redacted>) stands for a credential this script does not hold, and would be saved as the mark — leave it out, and ask the user to type the credential in on the Scripts page after saving; a script that writes the mark itself has to build it from two parts',
  },
  turnEnded: 'the chat turn ended before the script ran',
  changed: (key) => `script "${key}" changed since this card was made — nothing was saved; ask the chat again`,
  exists: (key) => `script "${key}" exists — pass overwrite: true to replace it`,
  builtin: (key) => `script "${key}" is a built-in — draft your own version under a new key with draft_script instead`,
  plugin: (key, plugin) => `script "${key}" is shipped by plugin "${plugin}" — draft your own version under a new key with draft_script instead`,
  notFound: (key) => `no script "${key}" — use list_scripts`,
  caseNotFound: (key, caseId) => `no case "${caseId}" on script "${key}" — get_script lists its saved cases`,
  caseProject: (caseId, projectKey) => `case "${caseId}" runs in project "${projectKey}", which is not the project pinned for this chat — pin it, or run the case's inputs without caseId`,
  caseTimeout: (caseId, sec, max) => `case "${caseId}" would run for up to ${sec} s (its own or the script's timeoutMs) — test_script allows ${max}; lower that timeoutMs or run the case's inputs without caseId`,
  inputShape: (port) => `bench input "${port}" must be { text } (an md or json port) or { fired: true } (a void port)`,
});

export function scriptToolsEnabled() {
  try { return chatPrefs().scriptTools !== false; } catch { return true; }
}

export const SCRIPT_RUNTIMES_BASE = Object.freeze(['node', 'shell']);

export async function scriptHostRuntimes({ probe = probePython } = {}) {
  try {
    const r = await probe();
    return r && r.ok ? [...SCRIPT_RUNTIMES_BASE, 'python'] : [...SCRIPT_RUNTIMES_BASE];
  } catch { return [...SCRIPT_RUNTIMES_BASE]; }
}

export async function askScriptPromptInput({ enabled = scriptToolsEnabled(), runtimes = null } = {}) {
  if (!enabled) return null;
  return { runtimes: runtimes ?? await scriptHostRuntimes() };
}

const REFUSAL_CODES = new Set(['BAD_REQUEST', 'BUILTIN', 'PLUGIN', 'DUPLICATE', 'NOT_FOUND', 'REFERENCED', 'BUSY', 'STALE']);
function refusal(err) {
  const code = err && typeof err.code === 'string' ? err.code : '';
  if (!REFUSAL_CODES.has(code)) throw err;
  const parts = String(err.message ?? '').split('; ').map((s) => s.trim()).filter(Boolean);
  return parts.length ? parts : ['the script store refused the write'];
}

const COMPUTED_META = new Set(['scriptPath', 'scriptsDir', 'commandResolved', 'caseCount', 'sourcePath', 'portSummary', 'frontmatter']);
const publicMeta = (m) => Object.fromEntries(Object.entries(m).filter(([k]) => !COMPUTED_META.has(k)));

function shownScript(r, key) {
  if (!r || !r.meta) return null;
  const m = r.meta;
  return {
    key: m.key ?? key,
    origin: m.origin ?? null,
    runtime: m.runtime ?? null,
    writable: m.origin === 'user',
    meta: publicMeta(m),
    source: typeof r.source === 'string' ? r.source : '',
    sourceWin32: typeof r.sourceWin32 === 'string' && r.sourceWin32 ? r.sourceWin32 : null,
    sourceTruncated: r.sourceTruncated === true,
    cases: Array.isArray(r.cases) ? r.cases : [],
    userCases: Array.isArray(r.userCases) ? r.userCases : [],
  };
}

function clipHead(text, maxBytes) {
  const s = String(text ?? '');
  const buf = Buffer.from(s, 'utf8');
  if (buf.length <= maxBytes) return { text: s, truncated: false };
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return { text: buf.subarray(0, end).toString('utf8'), truncated: true };
}

function tailLines(lines, L) {
  const all = (Array.isArray(lines) ? lines : []).map((x) => String(x ?? ''));
  const kept = all.slice(-L.scriptLogMaxLines);
  let text = kept.join('\n');
  let truncated = kept.length < all.length;
  const buf = Buffer.from(text, 'utf8');
  if (buf.length > L.scriptLogMaxBytes) {
    let start = buf.length - L.scriptLogMaxBytes;
    while (start < buf.length && (buf[start] & 0xc0) === 0x80) start += 1;
    text = buf.subarray(start).toString('utf8');
    truncated = true;
  }
  return { text, lines: kept.length, truncated };
}

function clipChars(s, L) {
  const t = String(s ?? '');
  return t.length > L.scriptResultFieldMaxChars ? `${t.slice(0, L.scriptResultFieldMaxChars)}…` : t;
}

function trimVerdict(v, L) {
  const all = Array.isArray(v.issues) ? v.issues : [];
  let cut = all.length > L.scriptVerdictMaxIssues;
  const clip = (s) => { const t = clipChars(s, L); if (t !== String(s ?? '')) cut = true; return t; };
  const issues = all.slice(0, L.scriptVerdictMaxIssues).map((i) => (i && typeof i === 'object'
    ? { severity: i.severity == null ? null : String(i.severity), title: clip(i.title), detail: clip(i.detail), location: clip(i.location) }
    : { severity: null, title: clip(i), detail: '', location: '' }));
  const out = { summary: v.summary == null ? null : clip(v.summary), issues, issueCount: all.length };
  if (cut) out.truncated = true;
  return out;
}

function trimExpect(r, L) {
  if (!r.expect || typeof r.expect !== 'object') return null;
  const diffs = (Array.isArray(r.expect.diffs) ? r.expect.diffs : []).slice(0, L.scriptVerdictMaxIssues).map((d) => clipChars(d, L));
  if (r.status === 'clean' || r.status === 'blocking') return { pass: r.expect.pass === true, diffs };
  return { pass: false, diffs: [`the run ended ${typeof r.status === 'string' ? r.status : 'unfinished'} — a case passes only when its run finishes`, ...diffs] };
}

export function trimBenchResult(result, logLines = [], L = ASK_LIMITS) {
  const r = deepStrings(result && typeof result === 'object' ? result : {}, redactAskText);
  const outputs = {};
  for (const [port, o] of Object.entries(r.outputs && typeof r.outputs === 'object' ? r.outputs : {})) {
    if (!o || typeof o !== 'object') continue;
    if (o.type === 'void') { outputs[port] = { type: 'void' }; continue; }
    const cut = clipHead(o.text, L.scriptOutputMaxBytes);
    outputs[port] = {
      type: o.type ?? null,
      bytes: Number.isFinite(o.bytes) ? o.bytes : Buffer.byteLength(String(o.text ?? ''), 'utf8'),
      text: cut.text,
      truncated: cut.truncated || o.truncated === true,
    };
  }
  return {
    status: typeof r.status === 'string' ? r.status : null,
    exitCode: Number.isFinite(r.exitCode) ? r.exitCode : null,
    runtime: r.runtime ?? null,
    durationMs: Number.isFinite(r.durationMs) ? r.durationMs : null,
    summary: r.summary == null ? null : String(r.summary),
    warnings: (Array.isArray(r.warnings) ? r.warnings : []).slice(0, L.scriptVerdictMaxIssues).map((w) => clipChars(w, L)),
    fired: Array.isArray(r.fired) ? [...r.fired] : [],
    outputs,
    verdict: r.verdict && typeof r.verdict === 'object' ? trimVerdict(r.verdict, L) : null,
    expect: trimExpect(r, L),
    error: r.error && typeof r.error === 'object'
      ? { message: clipChars(r.error.message, L), tail: redactAskLines(r.error.tail).slice(-L.scriptVerdictMaxIssues).map((t) => clipChars(t, L)) }
      : null,
    draft: r.draft === true,
    log: tailLines(logLines.length ? redactAskText(logLines.join('\n')).split('\n') : [], L),
  };
}

function savedPath(io, key, saved) {
  const f = saved && saved.meta ? saved.meta.file : null;
  const base = typeof f === 'string' ? f : (f && typeof f === 'object' ? f.default : null);
  const dir = io.userScriptsDir();
  const name = base || `${key}.meta.json`;
  return dir ? join(dir, name) : name;
}

const REAL_IO = Object.freeze({
  listScripts, readScript, createScript, updateScript, userScriptsDir,
  runBenchOnce, normalizeCases, enabled: scriptToolsEnabled,
});

export function defaultScriptDeps({ threadId, signal = null, io = REAL_IO } = {}) {
  const by = `ask:${threadId || 'unknown'}`;
  return {
    scripts: {
      enabled: io.enabled() === true,

      async list() {
        const rows = await io.listScripts();
        return (Array.isArray(rows) ? rows : []).slice(0, ASK_LIMITS.scriptListMaxRows).map((m) => ({
          key: m.key,
          displayName: m.displayName ?? m.key,
          description: m.description ?? '',
          origin: m.origin ?? null,
          runtime: m.runtime ?? null,
          portLine: m.ports === 'config' ? 'ports per card' : String(m.portSummary ?? ''),
          caseCount: Number.isFinite(m.caseCount) ? m.caseCount : 0,
          writable: m.origin === 'user',
        }));
      },

      async read(key) {
        if (typeof key !== 'string' || !key.trim()) return null;
        return shownScript(await io.readScript(key), key);
      },

      async runNeedsCard(key, params) {
        return savedRunNeedsCard(await this.read(key), params);
      },

      async save({ key, meta, source, sourceWin32 = null, cases = null, overwrite = false, dryRun = false, expect } = {}) {
        const errors = [];
        if (typeof key !== 'string' || !key.trim()) errors.push(SCRIPT_ERRORS.keyRequired);
        if (!meta || typeof meta !== 'object' || Array.isArray(meta)) errors.push(SCRIPT_ERRORS.metaRequired);
        if (typeof source !== 'string') errors.push(SCRIPT_ERRORS.sourceRequired);
        if (cases !== null && cases !== undefined && !Array.isArray(cases)) errors.push(SCRIPT_ERRORS.casesType);
        if (errors.length) return { ok: false, errors };

        const { file: _f, origin: _o, scriptPath: _sp, scriptsDir: _sd, commandResolved: _cr,
          createdBy: _cb, updatedBy: _ub, caseCount: _cc, sourcePath: _spath, portSummary: _ps,
          frontmatter: _fm, ...rest } = meta;
        let full = { ...rest, key, metaVersion: 2 };

        const existing = await io.readScript(key);
        if (existing) {
          const origin = String(existing.meta?.origin ?? '');
          if (origin === 'builtin') return { ok: false, errors: [SCRIPT_ERRORS.builtin(key)] };
          if (origin.startsWith('plugin:')) return { ok: false, errors: [SCRIPT_ERRORS.plugin(key, origin.slice('plugin:'.length))] };
          if (overwrite !== true) return { ok: false, errors: [SCRIPT_ERRORS.exists(key)] };
        }
        const was = savedScriptDigest(shownScript(existing, key));
        if (expect !== undefined && was !== expect) return { ok: false, errors: [SCRIPT_ERRORS.changed(key)] };
        const check = (now) => {
          if (savedScriptDigest(shownScript(now, key)) !== was) throw Object.assign(new Error(SCRIPT_ERRORS.changed(key)), { code: 'STALE' });
        };
        const kept = restoreMarks({ full, source, sourceWin32, cases }, existing, { strict: true });
        if (!kept.ok) return { ok: false, errors: [SCRIPT_ERRORS.masked[existing || kept.why !== 'unknown' ? kept.why : 'foreign']] };
        ({ full, source, sourceWin32, cases } = kept.value);
        let normalized = null;
        if (Array.isArray(cases)) {
          const n = io.normalizeCases({ version: 1, cases }, full);
          if (n.errors.length) return { ok: false, errors: n.errors };
          normalized = n.cases;
        }
        let saved;
        const change = { meta: full, source, sourceWin32, by, ...(normalized ? { cases: normalized } : {}), ...(dryRun ? { dryRun: true } : {}) };
        try {
          saved = existing ? await io.updateScript(key, { ...change, check }) : await io.createScript(change);
        } catch (err) { return { ok: false, errors: refusal(err) }; }
        if (dryRun) {
          const out = { ok: true, key, created: !existing, dryRun: true };
          if (Array.isArray(saved?.warnings) && saved.warnings.length) out.warnings = saved.warnings.map(String);
          return out;
        }

        const out = { ok: true, key, created: !existing, path: savedPath(io, key, saved), link: `#scripts/${key}` };
        if (Array.isArray(saved?.warnings) && saved.warnings.length) out.warnings = saved.warnings.map(String);
        if (normalized) out.cases = normalized.length;
        return out;
      },

      async test({ key, caseId = null, params = null, ports = null, inputs = null, cwd = { kind: 'scratch' }, timeoutMs = null, pinnedProjectKey = null, draft = null } = {}) {
        if (typeof key !== 'string' || !key.trim()) return { ok: false, errors: [SCRIPT_ERRORS.keyRequired] };
        if (signal && signal.aborted) return { ok: false, errors: [SCRIPT_ERRORS.turnEnded] };
        if (inputs && typeof inputs === 'object') {
          const bad = Object.entries(inputs).filter(([, v]) => !v || typeof v !== 'object' || Array.isArray(v)).map(([p]) => SCRIPT_ERRORS.inputShape(p));
          if (bad.length) return { ok: false, errors: bad };
        }
        if (typeof caseId === 'string' && caseId) {
          const stored = await io.readScript(key);
          if (!stored || !stored.meta) return { ok: false, errors: [SCRIPT_ERRORS.notFound(key)] };
          const kase = [...(Array.isArray(stored.cases) ? stored.cases : []), ...(Array.isArray(stored.userCases) ? stored.userCases : [])]
            .find((c) => c && c.id === caseId) || null;
          if (!kase) return { ok: false, errors: [SCRIPT_ERRORS.caseNotFound(key, caseId)] };
          const kc = kase.cwd && typeof kase.cwd === 'object' ? kase.cwd : { kind: 'scratch' };
          if (kc.kind === 'project' && (!pinnedProjectKey || kc.projectKey !== pinnedProjectKey)) {
            return { ok: false, errors: [SCRIPT_ERRORS.caseProject(caseId, String(kc.projectKey ?? ''))] };
          }
          const effective = Number.isInteger(kase.timeoutMs) && kase.timeoutMs >= MIN_TIMEOUT_MS
            ? Math.min(kase.timeoutMs, MAX_TIMEOUT_MS)
            : (Number.isInteger(stored.meta.timeoutMs) ? stored.meta.timeoutMs : DEFAULT_TIMEOUT_MS);
          const maxMs = ASK_LIMITS.scriptTestMaxTimeoutSec * 1000;
          if (effective > maxMs) return { ok: false, errors: [SCRIPT_ERRORS.caseTimeout(caseId, Math.round(effective / 1000), ASK_LIMITS.scriptTestMaxTimeoutSec)] };
        }
        const lines = [];
        let live = null;
        const onAbort = () => { try { live?.stop(); } catch {} };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        let result;
        try {
          result = await io.runBenchOnce({ key, caseId, params, ports, inputs, cwd, timeoutMs, ...(draft ? { draft } : {}) }, {
            onLine: (l) => { lines.push(l.text); },
            onBench: (b) => { live = b; },
          });
        } catch (err) {
          return { ok: false, errors: refusal(err) };
        } finally {
          if (signal) signal.removeEventListener('abort', onAbort);
        }
        return { ok: true, result: trimBenchResult(result, lines) };
      },
    },
  };
}
