// Prerequisites check: tests the requirement list the Prerequisites agent wrote (API keys and the permissions the
// run uses, programs on PATH, running services, files) and writes prerequisites.md and prerequisites.json (ok,
// missing or could not verify per item, how to fix it, and a verdict). A missing HARD requirement stops the run: the
// reports are written first, then the step throws, so the run parks with a message naming what is missing and resume
// re-runs this check. Secret VALUES stay in this process: read from the environment, sent only to the provider's own
// API (ElevenLabs, through the Promo video helpers), never written, logged or returned.
import { accessSync, constants, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { BlockList, connect as netConnect, isIP } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { stripHostCredentials } from '../src/core/host-credentials.mjs';
import { domainToASCII } from 'node:url';
import { ElevenError, KEY_ENV, accountRefusal, elevenBase, elevenFetch, redactKey } from './promo-common.mjs';

const KINDS = new Set(['secret', 'cli', 'service', 'file']);
export const MAX_REQUIREMENTS = 40;
const PROBE_MS = 10000;
const ENV_NAME_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const CLI_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const SCOPE_RE = /^[a-z][a-z0-9_]{1,63}$/;
const HOST_RE = /^[A-Za-z0-9.-]{1,253}$/;
const LABEL = { ok: 'ok', missing: 'missing', unverified: 'could not verify' };
/** Report fields with fixed values: never scrubbed, so a secret valued "warn" or "file" cannot rewrite them. */
const FIXED_FIELDS = new Set(['version', 'verdict', 'network', 'kind', 'hard', 'status']);

/** True for the git host and tracker credentials worca strips from every step (GH_TOKEN, GITHUB_TOKEN, WORCA_GH_*,
 *  Azure DevOps, tracker tokens): this step can never see them, so "not set" would be false and could not be fixed. */
const heldByWorca = (name) => !(name in stripHostCredentials({ [name]: '1' }));

/** Only the origin of a service URL is probed and shown: a path or query the list carries (model output) goes nowhere. */
function originOf(raw) {
  if (typeof raw !== 'string') return '';
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? `${u.protocol}//${u.host}/` : '';
  } catch { return ''; }
}

/** Host names the request names: every http(s) URL's host (as `URL.hostname` gives it: lower case, punycode; a
 *  trailing `)`, `.` or `,` of the sentence dropped), and every bare `host:port`. A name it misreads is not probed. */
export function requestHosts(text) {
  const out = new Set();
  const s = String(text || '');
  // An IPv6 literal (`http://[fd00::1]/`) is no domain: domainToASCII would drop it, so it is kept as written.
  const add = (h) => {
    const b = String(h).toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    const a = isIP(b) ? b : domainToASCII(b);
    if (a) out.add(a);
  };
  for (const m of s.matchAll(/\bhttps?:\/\/[^\s<>"'`]+/gi)) {
    try { add(new URL(m[0].replace(/[)\]}>.,;:!?'"]+$/, '')).hostname); } catch { /* not a URL */ }
  }
  for (const m of s.matchAll(/\b((?:[a-z0-9-]+\.)+[a-z0-9-]+):\d{2,5}\b/gi)) add(m[1]);
  return out;
}

/** Addresses on this machine: loopback and the unspecified address (an IPv4-mapped IPv6 address counts as its IPv4
 *  address). A private-network address (RFC 1918, link-local, unique-local) is NOT here: the list is model output from an
 *  agent that reads the project, so a router page or a cloud metadata address is probed only when the request names it. */
const THIS_MACHINE = new BlockList();
THIS_MACHINE.addSubnet('127.0.0.0', 8, 'ipv4');
THIS_MACHINE.addAddress('0.0.0.0', 'ipv4');
THIS_MACHINE.addAddress('::1', 'ipv6');

/** May the check contact `host`? `localhost`, a literal address on this machine, or a host (a name or an address) the
 *  request names. Any other name would be resolved first, and a resolver is a way out for data. */
export function probeAllowed(host, named) {
  const h = String(host || '').trim().replace(/^\[(.*)\]$/, '$1').replace(/\.$/, '').toLowerCase();
  if (!h) return false;
  if (h === 'localhost') return true;
  const v = isIP(h);
  if (v && THIS_MACHINE.check(h, v === 6 ? 'ipv6' : 'ipv4')) return true;
  return Boolean(named && named.has(h));
}

/** ElevenLabs permissions with a free, read-only call that answers `missing_permissions` when the key lacks them.
 *  The others (text_to_speech, sound_generation, music_generation, …) have none: the key is checked and those are
 *  reported as could not verify. */
export const ELEVEN_READ_PROBES = Object.freeze({
  voices_read: ['/v2/voices', { page_size: 1 }],
  models_read: ['/v1/models', {}],
  user_read: ['/v1/user', {}],
});

const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const strList = (v) => (Array.isArray(v) ? v.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim().slice(0, 300)).slice(0, 20) : []);

/** The agent's list, made safe to probe: unknown kinds and malformed entries become `problems`, never throws. A bare
 *  array is read as the list. A file path is resolved against `cwd` (`~/` against `home`) here, so the path that is
 *  checked for a network location is the one that gets stat'ed. */
export function normalizeRequirements(doc, { cwd = process.cwd(), home = '' } = {}) {
  const list = Array.isArray(doc) ? doc : Array.isArray(doc?.requirements) ? doc.requirements : [];
  const requirements = [];
  const problems = [];
  if (doc && typeof doc === 'object' && !Array.isArray(doc) && doc.requirements !== undefined && !Array.isArray(doc.requirements)) {
    problems.push('requirements is not a list');
  } else if (doc !== null && doc !== undefined && !Array.isArray(doc) && !(typeof doc === 'object' && (Array.isArray(doc.requirements) || doc.mock === true))) {
    // A typo (`requirement`), `{}` or a bare value: never a silent "nothing to check". Only the mock agent's output is.
    problems.push('the list has no requirements field');
  }
  list.slice(0, MAX_REQUIREMENTS).forEach((raw, i) => {
    const r = raw && typeof raw === 'object' ? raw : {};
    const id = str(r.id, 64) || `r${i + 1}`;
    const bad = (why) => problems.push(`${id}: ${why}`);
    const base = { id, kind: r.kind, hard: r.hard === true, why: str(r.why, 300), fix: str(r.fix, 400) };
    if (!KINDS.has(r.kind)) return bad(`unknown kind ${JSON.stringify(String(r.kind ?? '')).slice(0, 40)}`);
    if (r.kind === 'secret') {
      if (!ENV_NAME_RE.test(typeof r.name === 'string' ? r.name : '')) return bad('a secret needs an environment variable name such as ELEVENLABS_API_KEY');
      const given = Array.isArray(r.scopes) ? r.scopes : [];
      const scopes = [...new Set(given.filter((s) => typeof s === 'string' && SCOPE_RE.test(s)))].slice(0, 16);
      if (given.some((s) => typeof s !== 'string' || !SCOPE_RE.test(s))) bad('permissions that are not names like voices_read were left out');
      const provider = str(r.provider, 32).toLowerCase() || (r.name === KEY_ENV ? 'elevenlabs' : '');
      return requirements.push({ ...base, name: r.name, provider, scopes });
    }
    if (r.kind === 'cli') {
      if (!CLI_RE.test(typeof r.name === 'string' ? r.name : '')) return bad('a cli needs a program name');
      return requirements.push({ ...base, name: r.name });
    }
    if (r.kind === 'service') {
      const url = originOf(r.url);
      const port = Number.isInteger(r.port) && r.port > 0 && r.port < 65536 ? r.port : 0;
      if (!url && !port) return bad('a service needs an http(s) url or a port');
      // `localhost` with both address families tried: a dev server bound to ::1 only (Node, Vite on macOS) is found.
      let host = 'localhost';
      if (!url && r.host !== undefined) {
        const h = typeof r.host === 'string' ? r.host.trim().replace(/^\[(.*)\]$/, '$1') : '';
        if (!isIP(h) && !HOST_RE.test(h)) return bad('a service host must be a host name or an IP address');
        host = h;
      }
      const at = `${isIP(host) === 6 ? `[${host}]` : host}:${port}`;
      return requirements.push({ ...base, name: str(r.name, 80) || url || at, url, host: url ? '' : host, at: url ? '' : at, port: url ? 0 : port });
    }
    if (typeof r.path !== 'string' || !r.path.trim() || r.path.length > 1000) return bad('a file needs a path');
    const given = r.path.trim();
    const path = given.startsWith('~/') && home ? join(home, given.slice(2)) : resolve(cwd, given);
    // A stat of \\host\share (Windows) or /net/host (macOS) reaches out to that host, and on Windows sends the
    // user's NTLM hash: the list is model output, so a network path is never checked, as written or once `..` is
    // resolved (`/tmp/../net/host`).
    if ([given, path].some((p) => /^(?:[\\/]{2}|\/net\/)/.test(p))) return bad('a network path is not checked');
    return requirements.push({ ...base, name: str(r.name, 80) || given, path, given, expect: ['file', 'dir'].includes(r.expect) ? r.expect : 'any' });
  });
  if (list.length > MAX_REQUIREMENTS) problems.push(`only the first ${MAX_REQUIREMENTS} requirements were checked`);
  return { requirements, problems };
}

/** The program `name` resolves to on PATH (PATHEXT on Windows), or null. */
export function onPath(name, env = process.env, platform = process.platform) {
  const win = platform === 'win32';
  const dirs = String(env.PATH ?? env.Path ?? '').split(win ? ';' : ':').filter(Boolean);
  const exts = win ? ['', ...String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)] : [''];
  for (const d of dirs) {
    for (const e of exts) {
      const f = join(d.replace(/^"(.*)"$/, '$1'), name + e);
      try {
        if (!statSync(f).isFile()) continue;
        if (!win) accessSync(f, constants.X_OK);
        return f;
      } catch { /* not here */ }
    }
  }
  return null;
}

const isPermission = (e) => e instanceof ElevenError && (e.status === 401 || e.status === 403) && e.code === 'missing_permissions';
const isKeyRefused = (e) => accountRefusal(e) && !isPermission(e);
const msgOf = (e, key) => redactKey(e?.message || String(e), key).slice(0, 240);

async function checkEleven(r, key, { env, fetchImpl, probeMs }) {
  const base = elevenBase(env);
  const call = async ([path, query]) => {
    try {
      const res = await elevenFetch(path, { key, query, fetchImpl, base, timeoutMs: probeMs });
      try { await res?.body?.cancel(); } catch { /* nothing to drain */ }
      return { ok: true };
    } catch (e) { return { ok: false, e }; }
  };
  const probed = r.scopes.filter((s) => Object.hasOwn(ELEVEN_READ_PROBES, s));
  const first = await call(probed.length ? ELEVEN_READ_PROBES[probed[0]] : ELEVEN_READ_PROBES.models_read);
  if (!first.ok && isKeyRefused(first.e)) return { status: 'missing', detail: `ElevenLabs refused ${r.name}: ${msgOf(first.e, key)}` };
  if (!first.ok && !isPermission(first.e)) return { status: 'unverified', detail: `could not reach ElevenLabs: ${msgOf(first.e, key)}` };
  // The key is accepted: a 200, or `missing_permissions`, which ElevenLabs only says to a key it knows.
  const results = new Map(probed.length ? [[probed[0], first]] : []);
  for (const s of probed.slice(1)) results.set(s, await call(ELEVEN_READ_PROBES[s]));
  const scopes = r.scopes.map((s) => {
    if (!results.has(s)) return { scope: s, status: 'unverified', detail: 'no read-only call proves this permission; the step that uses it will tell' };
    const x = results.get(s);
    if (x.ok) return { scope: s, status: 'ok', detail: 'allowed' };
    if (isPermission(x.e)) return { scope: s, status: 'missing', detail: 'the key lacks this permission' };
    return { scope: s, status: 'unverified', detail: msgOf(x.e, key) };
  });
  const missing = scopes.filter((s) => s.status === 'missing').map((s) => s.scope);
  const status = missing.length ? 'missing' : scopes.some((s) => s.status === 'unverified') ? 'unverified' : 'ok';
  return { status, scopes, detail: missing.length ? `${r.name} is accepted but lacks ${missing.join(', ')}` : `${r.name} is accepted by ElevenLabs` };
}

async function checkSecret(r, { env, fetchImpl, network, probeMs }) {
  if (heldByWorca(r.name)) {
    return { status: 'unverified', detail: `${r.name} is a git host or tracker credential: worca uses it for its own calls and keeps it from every step, so it is not checked here` };
  }
  const raw = env[r.name];
  const key = typeof raw === 'string' ? raw.trim() : '';
  if (!key) return { status: 'missing', detail: typeof raw === 'string' ? `${r.name} is set but empty` : `${r.name} is not set` };
  // Only the ElevenLabs key itself goes to ElevenLabs: the list is model output, and a mislabelled entry must never
  // send another variable's value (a GitHub token named with provider "elevenlabs") to a third party.
  if (r.provider !== 'elevenlabs' || r.name !== KEY_ENV) {
    const checker = r.provider === 'elevenlabs' ? `only ${KEY_ENV} is checked against ElevenLabs` : `there is no checker for ${r.provider || 'this provider'}`;
    return r.scopes.length
      ? { status: 'unverified', detail: `${r.name} is set; ${checker}, so ${r.scopes.join(', ')} were not checked` }
      : { status: 'ok', detail: `${r.name} is set` };
  }
  // A pasted smart quote, space or line break: no key holds one, and fetch would refuse the header before sending,
  // which would read as "could not reach ElevenLabs" and let a run that cannot narrate go on.
  if ([...key].some((ch) => ch.charCodeAt(0) < 0x21 || ch.charCodeAt(0) > 0x7e)) {
    return { status: 'missing', detail: `${r.name} holds a character no API key contains (a pasted quote, space or line break?)` };
  }
  if (!network) return { status: 'unverified', detail: `${r.name} is set; network checks are off` };
  return checkEleven(r, key, { env, fetchImpl, probeMs });
}

function checkCli(r, { env, platform }) {
  const at = onPath(r.name, env, platform);
  return at ? { status: 'ok', detail: `found at ${at}` } : { status: 'missing', detail: `${r.name} is not on PATH` };
}

async function checkService(r, { fetchImpl, network, probeMs, connect, named }) {
  if (!network) return { status: 'unverified', detail: 'network checks are off' };
  const host = r.url ? new URL(r.url).hostname : r.host;
  if (!probeAllowed(host, named)) {
    return { status: 'unverified', detail: `not probed: ${host} is not on this machine, and the request does not name it` };
  }
  if (r.url) {
    try {
      const res = await fetchImpl(r.url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(probeMs) });
      try { await res.body?.cancel(); } catch { /* nothing to drain */ }
      return { status: 'ok', detail: `answers (HTTP ${res.status})` };
    } catch (e) {
      const code = e?.cause?.code || (typeof e?.code === 'string' ? e.code : '') || String(e?.cause?.message || '').slice(0, 60) || e?.name || 'failed';
      return code === 'ECONNREFUSED'
        ? { status: 'missing', detail: `nothing answers at ${r.url}` }
        : { status: 'unverified', detail: `no answer from ${r.url} (${code})` };
    }
  }
  return new Promise((done) => {
    const s = connect({ host: r.host, port: r.port, autoSelectFamily: true });
    const end = (v) => { s.destroy(); done(v); };
    s.setTimeout(probeMs, () => end({ status: 'unverified', detail: `${r.at} did not answer in ${probeMs / 1000} s` }));
    s.once('connect', () => end({ status: 'ok', detail: `${r.at} accepts connections` }));
    s.once('error', (e) => end(e?.code === 'ECONNREFUSED'
      ? { status: 'missing', detail: `nothing listens on ${r.at}` }
      : { status: 'unverified', detail: `${r.at}: ${e?.code || e?.message || 'failed'}` }));
  });
}

function checkFile(r) {
  let st;
  try { st = statSync(r.path); } catch (e) {
    // Only "no such entry" is missing: a folder the user cannot read (EACCES, a macOS privacy-protected folder) is not.
    return ['ENOENT', 'ENOTDIR'].includes(e?.code)
      ? { status: 'missing', detail: `${r.given} does not exist` }
      : { status: 'unverified', detail: `${r.given} could not be read (${e?.code || 'failed'})` };
  }
  if (r.expect === 'file' && !st.isFile()) return { status: 'missing', detail: `${r.given} is not a file` };
  if (r.expect === 'dir' && !st.isDirectory()) return { status: 'missing', detail: `${r.given} is not a folder` };
  return { status: 'ok', detail: `${r.given} exists` };
}

const CHECKS = { secret: checkSecret, cli: checkCli, service: checkService, file: checkFile };

const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');

function renderReport(report) {
  const head = {
    pass: 'everything this run needs is here.',
    warn: 'the run continues; look at the rows that are not ok.',
    block: 'a hard requirement is missing, so the run stops here. Fix the rows marked missing and needed, then resume the run.',
  }[report.verdict];
  const lines = ['# Prerequisites', '', `**Verdict: ${report.verdict}**: ${head}`, ''];
  if (report.requirements.length) {
    lines.push('| Requirement | Kind | Needed | Status | Detail | How to fix |', '|---|---|---|---|---|---|');
    for (const r of report.requirements) {
      lines.push(`| ${cell(r.name)} | ${r.kind} | ${r.hard ? 'yes' : 'optional'} | ${LABEL[r.status]} | ${cell(r.detail)} | ${cell(r.fix)} |`);
    }
    for (const r of report.requirements.filter((x) => x.scopes?.length)) {
      lines.push('', `Permissions of ${r.name}: ${r.scopes.map((s) => `${s.scope} ${LABEL[s.status]}${s.status === 'ok' ? '' : ` (${s.detail})`}`).join(' · ')}`);
    }
  } else {
    lines.push('Nothing to check: the list names no requirement.');
  }
  if (report.skipped.length) lines.push('', '## Left to other steps', '', ...report.skipped.map((s) => `- ${cell(s)}`));
  if (report.problems.length) lines.push('', '## Problems with the list', '', ...report.problems.map((s) => `- ${cell(s)}`));
  return lines.join('\n') + '\n';
}

function summaryOf(verdict, rows, problems) {
  if (!rows.length && !problems.length) return 'Prerequisites: pass (nothing to check, 0 requirements)';
  const count = (s) => rows.filter((x) => x.status === s).length;
  const parts = [`${count('ok')} of ${rows.length} ok`];
  if (count('missing')) parts.push(`${count('missing')} missing`);
  if (count('unverified')) parts.push(`${count('unverified')} could not verify`);
  if (problems.length) parts.push(`${problems.length} problem${problems.length === 1 ? '' : 's'} with the list`);
  return `Prerequisites: ${verdict} (${parts.join(', ')})`;
}

function writeOut(path, text) {
  if (!path) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, 'utf8');
}

export default async function prerequisitesCheck(api, deps = {}) {
  const env = deps.env || process.env;
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const platform = deps.platform || process.platform;
  const probeMs = deps.probeMs || PROBE_MS;
  const connect = deps.connect || netConnect;
  const network = api.params?.network !== false;
  let taskText = '';
  try { taskText = api.inputs?.task?.path ? readFileSync(api.inputs.task.path, 'utf8') : ''; } catch { /* no request: local only */ }
  const named = requestHosts(taskText);
  const cwd = api.ctx?.cwd || process.cwd();
  let doc = null;
  try { doc = JSON.parse(readFileSync(api.inputs?.requirements?.path, 'utf8').replace(/^\uFEFF/, '')); } catch { doc = null; }
  const { requirements, problems } = normalizeRequirements(doc, { cwd, home: env.HOME || env.USERPROFILE || '' });
  if (doc === null) problems.unshift('the requirement list could not be read');
  // Every value a listed secret holds, scrubbed from every string this step writes or says (belt and braces: the
  // ElevenLabs helpers already redact the key they send). Strings are scrubbed one by one, never the JSON text, so a
  // value such as "true" cannot break the JSON and a value JSON would escape is still found. Longest first, with the
  // URL-encoded form too: a shorter secret that is part of a longer one cannot leave the longer one's rest behind.
  const raw = requirements.filter((r) => r.kind === 'secret').map((r) => (typeof env[r.name] === 'string' ? env[r.name].trim() : ''));
  const values = [...new Set(raw.flatMap((v) => [v, encodeURIComponent(v)]).filter((v) => v.length >= 4))].sort((a, b) => b.length - a.length);
  const scrub = (t) => values.reduce((s, v) => s.split(v).join('[redacted]'), redactKey(String(t ?? ''), ''));
  const scrubDeep = (v) => (typeof v === 'string' ? scrub(v)
    : Array.isArray(v) ? v.map(scrubDeep)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, FIXED_FIELDS.has(k) ? x : scrubDeep(x)])) : v);
  // All checks at once (each probe has its own 10 s timeout), so a long list still ends well inside timeoutMs.
  const rows = await Promise.all(requirements.map(async (r) => {
    let res;
    try { res = await CHECKS[r.kind](r, { env, fetchImpl, network, platform, probeMs, connect, named }); }
    catch (e) { res = { status: 'unverified', detail: `the check failed: ${e?.message || String(e)}` }; }
    return {
      id: r.id, kind: r.kind, name: r.name, hard: r.hard, status: res.status, detail: res.detail,
      fix: res.status === 'ok' ? '' : r.fix, why: r.why, ...(res.scopes ? { scopes: res.scopes } : {}),
    };
  }));
  const blocking = rows.filter((x) => x.hard && x.status === 'missing');
  const verdict = blocking.length ? 'block' : (rows.some((x) => x.status !== 'ok') || problems.length ? 'warn' : 'pass');
  const report = scrubDeep({ version: 1, verdict, network, requirements: rows, problems, skipped: strList(doc?.skipped) });
  const md = renderReport(report); // built only from the scrubbed report and fixed text
  writeOut(api.outputs?.report?.path, md);
  writeOut(api.outputs?.status?.path, JSON.stringify(report, null, 2) + '\n');
  const summary = summaryOf(verdict, rows, problems);
  api.log?.(verdict === 'pass' ? 'info' : 'warn', summary);
  if (blocking.length) {
    // The runner prefixes `script "prerequisitesCheck": ` (29 chars) and the pause detail keeps 400: this stays inside.
    const what = scrub(blocking.map((b) => `${b.name} (${b.detail})`).join('; ')).replace(/\s+/g, ' ').slice(0, 230);
    throw new Error(`This run is missing what it needs: ${what}. How to fix each one: prerequisites.md in the run folder. Fix them, then resume the run.`);
  }
  return { outputs: { report: { value: md }, status: { value: report } }, summary };
}
