import { prepareModelEnv, isReadableModelEnvKey } from '../model-env.mjs';
import { agentIdentityFor } from '../agent-pool.mjs';
import { brokerEnabled } from '../broker-client.mjs';
import { currentOwner } from '../billing.mjs';
import { readUserSignIn, readUserSafety, sandboxProblem, SIGN_IN_SETTINGS_KEYS } from '../engines/claude-sign-in.mjs';

export function signInSettingsOf(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  const out = {};
  for (const k of SIGN_IN_SETTINGS_KEYS) if (typeof s[k] === 'string' && s[k] !== '') out[k] = s[k];
  return Object.keys(out).length ? out : null;
}

export function safetySettingsOf(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  const deny = Array.isArray(s.deny) ? s.deny.filter((x) => typeof x === 'string' && x.trim()) : [];
  const sandbox = s.sandbox && sandboxProblem(s.sandbox) === null ? s.sandbox : null;
  return deny.length || sandbox ? { deny, sandbox } : null;
}

export function signInCarry({ modelEnv = null, asAgent = false, read = readUserSignIn, readSafety = readUserSafety,
  agentUser = () => agentIdentityFor(currentOwner()), cwd = null, sources = undefined, userLoaded = true, ownDeny = [] } = {}) {
  try {
    let isolated = false;
    if (asAgent) { try { isolated = !!agentUser(); } catch { isolated = true; } }
    if (brokerEnabled() || isolated) return null;
    const extra = modelEnv && typeof modelEnv === 'object' && Object.keys(modelEnv).length ? prepareModelEnv(modelEnv).env : {};
    const env = { ...process.env, ...extra };
    let safety = null;
    let warnings = [];
    let notes = [];
    const texts = (a) => (Array.isArray(a) ? a.filter((w) => typeof w === 'string' && w) : []);
    try {
      const g = readSafety({ env, cwd, sources, userLoaded, ownDeny: Array.isArray(ownDeny) ? ownDeny : [] });
      if (g && ((Array.isArray(g.deny) && g.deny.length) || g.sandbox)) safety = { deny: g.deny || [], sandbox: g.sandbox || null };
      if (g) { warnings = texts(g.warnings); notes = texts(g.notes); }
    } catch { safety = null; }
    const s = read({ env });
    const signIn = s && s.state === 'found' ? s : null;
    if (!signIn && !safety && !warnings.length && !notes.length) return null;
    return { env: { ...(signIn ? signIn.env || {} : {}) }, settings: { ...(signIn ? signIn.settings || {} : {}) }, ...(safety ? { safety } : {}),
      ...(warnings.length ? { warnings } : {}), ...(notes.length ? { notes } : {}) };
  } catch { return null; }
}

export function pretendTryCarry({ pluginsOff, modelEnv, asAgent, cwd, settingSources, runLoadsUserSettings, permissionRules } = {}, { carryOf = signInCarry } = {}) {
  return pluginsOff === true
    ? carryOf({ modelEnv, asAgent, cwd: cwd || process.cwd(), sources: settingSources, userLoaded: runLoadsUserSettings === true,
      ownDeny: permissionRules && Array.isArray(permissionRules.deny) ? permissionRules.deny : [] }) : null;
}

export const carryStageOpts = (carry) => ({ signInSettings: carry && Object.keys(carry.settings).length ? carry.settings : null,
  safetySettings: carry && carry.safety ? carry.safety : null });
export const carryEnv = (carry) => (carry && Object.keys(carry.env).length ? carry.env : null);

export function carryRedactValues(carry) {
  if (!carry) return [];
  const helpers = carry.settings && typeof carry.settings === 'object' ? Object.values(carry.settings).filter((v) => typeof v === 'string') : [];
  return [...secretValuesOf(carry.env), ...helpers];
}

export const CARRY_WARNING_PREFIX = '[worca] try carry warning: ';
export const CARRY_NOTE_PREFIX = '[worca] try carry note: ';
export function carryLine(text) {
  const t = typeof text === 'string' ? text.trim() : '';
  if (t.startsWith(CARRY_WARNING_PREFIX)) return { kind: 'warning', text: t.slice(CARRY_WARNING_PREFIX.length) };
  if (t.startsWith(CARRY_NOTE_PREFIX)) return { kind: 'note', text: t.slice(CARRY_NOTE_PREFIX.length) };
  return null;
}
export function carryLines(carry) {
  if (!carry) return [];
  const n = carry.safety && Array.isArray(carry.safety.deny) ? carry.safety.deny.length : 0;
  return [...(carry.warnings || []).map((w) => `${CARRY_WARNING_PREFIX}${w}`), ...(carry.notes || []).map((t) => `${CARRY_NOTE_PREFIX}${t}`),
    ...(n ? [`${CARRY_NOTE_PREFIX}This try also follows ${n} deny rule${n === 1 ? '' : 's'} from your own Claude Code settings.`] : [])];
}

const ROUTING_KEY_RE = /^(CLOUD_ML_REGION|AWS_REGION|AWS_DEFAULT_REGION|AWS_PROFILE|ANTHROPIC_VERTEX_PROJECT_ID|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|VERTEX_REGION_[A-Z0-9_]+)$/i;
const URL_PARTS_RE = /^[a-z][a-z0-9+.-]*:\/\/(?:([^@/?#]*)@)?[^/?#]*([^?#]*)(\?[^#]*)?/i;
const decoded = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
export function secretValuesOf(env) {
  const out = [];
  for (const [k, v] of Object.entries(env || {})) {
    if (typeof v !== 'string') continue;
    if (v.length >= 8 && !isReadableModelEnvKey(k) && !ROUTING_KEY_RE.test(k)) out.push(v);
    let u = null;
    try { u = new URL(v); } catch {}
    if (!u) continue;
    const m = URL_PARTS_RE.exec(v.trim());
    const raw = m && m[1] != null ? [m[1].split(':')[0], m[1].includes(':') ? m[1].slice(m[1].indexOf(':') + 1) : ''] : [];
    if (!m) {
      for (const part of [u.username, u.password]) { if (part.length >= 4) out.push(part); }
      continue;
    }
    if (v.length >= 8) out.push(v);
    for (const part of [...raw, ...raw.map(decoded), u.username, u.password]) { if (part.length >= 4) out.push(part); }
    const query = m[3] && m[3] !== '?' ? m[3] : '';
    for (const part of [query, u.search]) { if (part) out.push(part); }
    for (const seg of (m[2] || '').split('/')) { if (SECRET_SEGMENT_RE.test(seg)) out.push(seg, decoded(seg)); }
  }
  return [...new Set(out)];
}
const SECRET_SEGMENT_RE = /^[A-Za-z0-9._~+=%-]{16,}$/;
