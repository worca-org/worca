import { ENGINES, MODEL_ENGINE_NAMES, engineLabel } from './engine-switch.mjs';

export const PROVIDER_LABELS = Object.freeze({ copilot: 'GitHub Copilot', openai: 'OpenAI-compatible', anthropic: 'Anthropic-compatible' });
export const SIGNIN_LABELS = Object.freeze({ claude: 'Claude sign-in', codex: 'ChatGPT sign-in', cursor: 'Cursor sign-in', gemini: 'Antigravity sign-in', goose: 'Goose providers', opencode: 'OpenCode providers', qwen: 'Qwen Code sign-in', copilot: 'Copilot sign-in' });

const signinEngine = (m) => (m && MODEL_ENGINE_NAMES.includes(m.engine) ? m.engine : 'claude');

export function codexReaches(upstream) {
  return !!upstream && upstream.provider === 'openai' && upstream.api === 'openai-responses' && !upstream.openrouter;
}

export function connectionOf(m) {
  if (m && m.connection && typeof m.connection === 'object' && m.connection.kind) return m.connection;
  const up = m?.upstream && typeof m.upstream === 'object' ? m.upstream
    : (m?.bridged ? { provider: m.bridged, api: m.upstreamApi || null, openrouter: !!m.openrouter } : null);
  if (up && up.provider) {
    const host = up.provider === 'copilot' && typeof m.bridgedHost === 'string' && m.bridgedHost ? { host: m.bridgedHost } : {};
    return { kind: 'provider', provider: up.provider, api: up.api || null, codex: codexReaches(up), prefer: signinEngine(m), ...host };
  }
  if (m?.env && typeof m.env === 'object' && 'ANTHROPIC_BASE_URL' in m.env) return { kind: 'env' };
  if (m?.routed && !m?.bridged && signinEngine(m) === 'claude') return { kind: 'env' };
  return { kind: 'signin', engine: signinEngine(m) };
}

export function harnessesOf(m) {
  if (Array.isArray(m?.harnesses)) return m.harnesses;
  const c = connectionOf(m);
  if (c.kind === 'signin') return [c.engine];
  if (c.kind === 'env') return ['claude'];
  if (!c.codex) return ['claude'];
  return c.prefer === 'codex' ? ['codex', 'claude'] : ['claude', 'codex'];
}

export function runsOn(m, engine) {
  return harnessesOf(m).includes(engine || 'claude');
}

export function connectionLabel(m) {
  const c = connectionOf(m);
  if (c.kind === 'signin') return SIGNIN_LABELS[c.engine] || `${engineLabel(c.engine)} sign-in`;
  if (c.kind === 'env') return 'Custom endpoint';
  const name = PROVIDER_LABELS[c.provider] || c.provider;
  return c.host ? `${name} · ${c.host}` : name;
}

export function connectionKey(m) {
  const c = connectionOf(m);
  if (c.kind === 'signin') return `signin:${c.engine}`;
  if (c.kind === 'env') return `env:${String(m?.id || '').toLowerCase()}`;
  return `provider:${c.provider}`;
}

export function harnessesLabel(m) {
  const l = harnessesOf(m).map(engineLabel);
  return l.length < 2 ? (l[0] || '') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`;
}

export const HARNESS_EFFORTS = Object.freeze({
  claude: Object.freeze(['medium', 'high', 'xhigh', 'max']),
  codex: Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']),
  cursor: Object.freeze([]),
  copilot: Object.freeze(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
  gemini: Object.freeze(['none', 'low', 'medium', 'high', 'xhigh', 'max']),
  goose: Object.freeze(['low', 'medium', 'high', 'max']),
  opencode: Object.freeze(['minimal', 'low', 'medium', 'high', 'max']),
  qwen: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']),
});

export const HARNESS_DEFAULT_EFFORTS = Object.freeze({ ...HARNESS_EFFORTS, codex: Object.freeze(['minimal', 'low', 'medium', 'high']) });

export const EFFORT_RANK = Object.freeze({ none: -1, minimal: 0, low: 1, medium: 2, high: 3, xhigh: 4, max: 5, ultra: 6 });

function nearestIn(effort, list) {
  if (!list.length || !(effort in EFFORT_RANK)) return null;
  if (list.includes(effort)) return effort;
  const r = EFFORT_RANK[effort];
  return list.reduce((best, e) => (Math.abs(EFFORT_RANK[e] - r) < Math.abs(EFFORT_RANK[best] - r) ? e : best), list[0]);
}

export function effortOn(effort, engine) {
  const list = HARNESS_EFFORTS[engine || 'claude'];
  if (!effort || !list) return effort || null;
  return nearestIn(effort, list);
}

export function nearestEffort(effort, list) {
  if (!Array.isArray(list) || !effort) return null;
  return nearestIn(effort, list);
}

export function effortWithin(effort, list) {
  if (!effort || !Array.isArray(list) || !list.length || !(effort in EFFORT_RANK)) return null;
  if (list.includes(effort)) return effort;
  const known = list.filter((e) => e in EFFORT_RANK).sort((a, b) => EFFORT_RANK[a] - EFFORT_RANK[b]);
  if (!known.length) return null;
  const below = known.filter((e) => EFFORT_RANK[e] < EFFORT_RANK[effort]);
  return below.length ? below.at(-1) : known[0];
}

export function effortsOn(m, engine) {
  const list = HARNESS_EFFORTS[engine || 'claude'];
  if (!list) return Array.isArray(m?.efforts) ? [...m.efforts] : [];
  const own = Array.isArray(m?.efforts) ? m.efforts : [];
  const target = (m?.engine || 'claude') === (engine || 'claude') ? list : HARNESS_DEFAULT_EFFORTS[engine || 'claude'];
  const mapped = new Set(own.map((e) => nearestIn(e, target)).filter(Boolean));
  return list.filter((e) => mapped.has(e));
}

export function pickEffortsOn(m, engine) {
  const own = Array.isArray(m?.efforts) ? m.efforts : [];
  return [...own, ...effortsOn(m, engine).filter((e) => !own.includes(e))];
}

export function suggestModelHandle(upstreamId, provider = 'gw') {
  const base = String(upstreamId || '').trim().toLowerCase().replace(/[^a-z0-9._[\]-]+/g, '-').replace(/^-+|-+$/g, '') || 'model';
  return `${provider || 'gw'}-${base}`;
}

export function runsOnText(connection) {
  const hs = harnessesOf({ connection });
  if (connection.kind === 'signin') return `Runs on ${engineLabel(connection.engine)} only. A subscription works in its own harness.`;
  if (connection.kind === 'env') return 'Runs on Claude Code only. The routing env is Claude Code\'s.';
  return hs.includes('codex')
    ? `Runs on Claude Code (through worca's bridge) and ${engineLabel('codex')} (directly).`
    : `Runs on Claude Code, through worca's bridge. ${engineLabel('codex')} reaches only an OpenAI-compatible Responses endpoint without OpenRouter routing.`;
}

export { ENGINES };

export function modelGroups(models, { engine = 'claude' } = {}) {
  const rank = (m) => { const c = connectionOf(m); return c.kind === 'signin' ? (c.engine === engine ? 0 : 1) : c.kind === 'env' ? 2 : 3; };
  const groups = new Map();
  for (const m of Array.isArray(models) ? models : []) {
    if (!m || typeof m.id !== 'string') continue;
    const label = connectionLabel(m);
    if (!groups.has(label)) groups.set(label, { label, rank: rank(m), models: [] });
    groups.get(label).models.push(m);
  }
  return [...groups.values()].sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label)).map(({ label, models: ms }) => ({ label, models: ms }));
}

export function modelSourceSuffix(m) {
  return m?.custom === 'policy' ? ' · team policy' : m?.custom === 'plugin' ? ` · ${m.plugin || 'plugin'}` : '';
}
