import { QUERY_SECRET_RE } from '../shared/secret-names.mjs';

export { QUERY_SECRET_RE };
export const SECRET_NAME_RE = /(^|[_-])(TOKEN|KEY|SECRET|PASSWORD|PASSWD|CREDENTIALS?|AUTH|COOKIE|SESSION)([_-]|$)|authorization|api[-_]?key|x-api-key|bearer/i;
const REF_RE = /^\$\{[A-Za-z_][A-Za-z0-9_]*(:-[^}]*)?\}$/;
export const TOKEN_SHAPE_RE = /\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abpr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.)/;
const TOKEN_SHAPE_NO_JWT_RE = /\b(sk-[A-Za-z0-9_-]{16}|gh[pousr]_[A-Za-z0-9]{20}|github_pat_[A-Za-z0-9_]{20}|xox[abpr]-[A-Za-z0-9-]{10}|AKIA[0-9A-Z]{16})/;

export function hasTokenShape(s) {
  if (TOKEN_SHAPE_NO_JWT_RE.test(s)) return true;
  for (const m of s.matchAll(/[A-Za-z0-9_-]+/g)) {
    if (s[m.index + m[0].length] === '.' && /\beyJ[A-Za-z0-9_-]{10}/.test(m[0])) return true;
  }
  return false;
}

export const MCP_SECRET_MODES = Object.freeze(['block', 'warn', 'off']);

export function mcpSecretsMode(env = process.env) {
  const v = String(env.WORCA_MCP_SECRETS || '').trim().toLowerCase();
  if (MCP_SECRET_MODES.includes(v)) return v;
  return typeof env.WORCA_BROKER_URL === 'string' && env.WORCA_BROKER_URL.trim() ? 'block' : 'warn';
}

const literal = (v) => typeof v === 'string' && v.trim() !== '' && !REF_RE.test(v.trim());
const refOnly = (v) => /^(Bearer|Basic|token)\s+\$\{[A-Za-z_][A-Za-z0-9_]*\}$/i.test(String(v).trim());

export function mcpSecretFindings(def) {
  const out = [];
  if (!def || typeof def !== 'object') return out;
  for (const [k, v] of Object.entries(def.env || {})) {
    if (literal(v) && (SECRET_NAME_RE.test(k) || hasTokenShape(v))) out.push(`env ${k}`);
  }
  for (const [k, v] of Object.entries(def.headers || {})) {
    if (literal(v) && !refOnly(v) && (SECRET_NAME_RE.test(k) || hasTokenShape(v))) out.push(`header ${k}`);
  }
  if (typeof def.url === 'string') {
    try {
      const u = new URL(def.url);
      if (u.password || u.username) out.push('credentials in the URL');
      for (const [k, v] of u.searchParams) if (QUERY_SECRET_RE.test(k) && literal(v)) out.push(`URL parameter ${k}`);
    } catch {}
  }
  for (const a of Array.isArray(def.args) ? def.args : []) {
    if (typeof a === 'string' && hasTokenShape(a)) { out.push('a token in args'); break; }
  }
  return out;
}

export function screenMcpSecrets(servers, { mode = 'warn' } = {}) {
  if (mode === 'off') return { servers, warnings: [], dropped: [] };
  const kept = {};
  const warnings = [];
  const dropped = [];
  for (const [name, def] of Object.entries(servers || {})) {
    const f = mcpSecretFindings(def);
    if (!f.length) { kept[name] = def; continue; }
    const where = f.join(', ');
    if (mode === 'block') {
      dropped.push(name);
      warnings.push(`MCP server \`${name}\` was left out of this run: it carries a secret (${where}) that its agents could read. ` +
        'Remove the secret from its definition, or set WORCA_MCP_SECRETS=warn to accept that agents can read it.');
    } else {
      kept[name] = def;
      warnings.push(`MCP server \`${name}\` carries a secret (${where}); the run's agents can read it.`);
    }
  }
  return { servers: kept, warnings, dropped };
}
