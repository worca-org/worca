import { listPriceFor, CODEX_PRICES, LONG_PROMPT_PRICING } from './list-prices.mjs';
import { ONE_M_BUILTINS } from '../shared/builtin-models.mjs';
import { harnessesOf } from '../shared/connections.mjs';

export const VENDORS = Object.freeze(['anthropic', 'openai', 'other']);

export const TIERS = Object.freeze([
  Object.freeze({ id: 'premium', rank: 1, min: 40 }),
  Object.freeze({ id: 'top', rank: 2, min: 20 }),
  Object.freeze({ id: 'strong', rank: 3, min: 8 }),
  Object.freeze({ id: 'mid', rank: 4, min: 2 }),
  Object.freeze({ id: 'economy', rank: 5, min: 0 }),
]);

export const DEFAULT_CONTEXT_TOKENS = 200_000;
const ONE_M = 1_000_000;

export const MODEL_PICK_POLICY = 'Judgement steps (Plan, Plan Review, Refine Plan, Review Implementation, Bug Root Cause, Deck Review) take the top tier (never the premium tier) at the deep intent; producers that design (Implementation, Bug Fix, Deck Builder) the strong tier at the standard intent, with a higher effort named only for a large task; mechanical producers (Decompose, Manual Tests Checklist, Bug Report Analysis, Deck Export, Bug Triage Report) the cheapest capable tier at the light intent; tool-driven verifiers (Manual web UI testing, visual checks) the mid tier at the standard intent, with tool calls and vision; any other step (Clarify included) the strong tier at the standard intent. Every step carries its intent, and Worca turns it into the effort that model family runs it best at: leave the effort empty to get it, and name an effort only to depart from it (a named effort always wins). Within a tier take the cheapest capable model. Never pick a premium-tier model unless the user names that model. Scale the tiers down with the weight of the task: a one-file fix never needs the top tier on Implementation. Prefer Anthropic models, then OpenAI, then others, only among the models the run\'s engine runs. A free model only on a low-risk producer step, only when it is ready, has tool calls and at least a 64k context, and never on a judgement step or as the only Implementation step. A 1M-context twin only when the context demands it. A model without a tier (no token price: a Copilot import, an unpriced provider entry) ranks as the model it serves, judged by its name.';

const ANTHROPIC_RE = /(^|[^a-z0-9])(anthropic|claude|opus|sonnet|haiku|fable)(?![a-z])/;
const OPENAI_RE = /(^|[^a-z0-9])(openai|chatgpt|gpt|codex|o[1-9])(?![a-z])/;

function vendorOf(row) {
  const up = typeof row.upstreamModel === 'string' ? row.upstreamModel.trim().toLowerCase() : '';
  const name = up || row.id.toLowerCase();
  if (ANTHROPIC_RE.test(name)) return 'anthropic';
  if (OPENAI_RE.test(name)) return 'openai';
  if (up) return 'other';
  const c = row.connection && typeof row.connection === 'object' ? row.connection : null;
  if (c && c.kind === 'signin') return c.engine === 'claude' ? 'anthropic' : c.engine === 'codex' ? 'openai' : 'other';
  return 'other';
}

const COPILOT_BILLED = (row) => row.bridged === 'copilot'
  || !!(row.connection && typeof row.connection === 'object' && row.connection.kind === 'provider' && row.connection.provider === 'copilot');

const finite = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const baseId = (id) => id.toLowerCase().replace(/\[1m\]$/, '').replace(/-\d{8}$/, '');

function priceOf(id, cost) {
  if (cost && cost.free === true) return { input: 0, output: 0 };
  if (cost && cost.perMtok && typeof cost.perMtok === 'object') {
    const p = { input: finite(cost.perMtok.input), output: finite(cost.perMtok.output) };
    return p.input === null && p.output === null ? null : p;
  }
  const list = listPriceFor(id);
  if (list && typeof list === 'object' && finite(list.output) !== null) return { input: finite(list.input), output: list.output };
  const lc = id.toLowerCase();
  const cx = Object.hasOwn(CODEX_PRICES, lc) ? CODEX_PRICES[lc] : null;
  return Array.isArray(cx) ? { input: finite(cx[0]), output: finite(cx[1]) } : null;
}

const tierOf = (price) => (price && price.output !== null ? TIERS.find((t) => price.output >= t.min) || null : null);

function contextOf(row) {
  const caps = row.capabilities && typeof row.capabilities === 'object' ? row.capabilities : {};
  if (Number.isInteger(caps.maxPromptTokens) && caps.maxPromptTokens > 0) return { tokens: caps.maxPromptTokens, from: 'capabilities' };
  if (/\[1m\]$/i.test(row.id) || ONE_M_BUILTINS.has(baseId(row.id))) return { tokens: ONE_M, from: 'built-in' };
  return { tokens: DEFAULT_CONTEXT_TOKENS, from: 'default' };
}

export function modelFacts(rows, { costOf = () => null } = {}) {
  const out = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !row.id) continue;
    let cost = null;
    try { cost = costOf(row.id) || null; } catch { cost = null; }
    const copilot = COPILOT_BILLED(row);
    if (copilot && cost && cost.free === true) cost = null;
    const price = priceOf(row.id, cost);
    const tier = tierOf(price);
    const ctx = contextOf(row);
    const base = baseId(row.id);
    const lp = !cost && Object.hasOwn(LONG_PROMPT_PRICING, base) ? LONG_PROMPT_PRICING[base] : null;
    const caps = row.capabilities && typeof row.capabilities === 'object' ? row.capabilities : {};
    out.push({
      id: row.id,
      label: typeof row.label === 'string' && row.label ? row.label : row.id,
      vendor: vendorOf(row),
      tier: tier ? tier.id : null,
      tierRank: tier ? tier.rank : null,
      price,
      free: (!!cost && cost.free === true) || (!!price && price.input === 0 && price.output === 0),
      ready: !row.needsSignIn,
      context: ctx.tokens,
      contextFrom: ctx.from,
      engines: [...harnessesOf(row)],
      efforts: Array.isArray(row.efforts) ? row.efforts.filter((e) => typeof e === 'string') : [],
      toolCalls: caps.toolCalls !== false,
      vision: caps.vision !== false,
      ...(row.hidden ? { hidden: true } : {}),
      ...(copilot ? { billing: 'copilot' } : {}),
      ...(lp ? { longPrompt: { aboveTokens: lp.aboveTokens, multiplier: lp.multiplier } } : {}),
    });
  }
  return out;
}

export function isPremiumModel(id, { costOf } = {}) {
  if (typeof id !== 'string' || !id) return false;
  return modelFacts([{ id }], costOf ? { costOf } : {})[0]?.tier === 'premium';
}

export function compareFacts(a, b) {
  const v = VENDORS.indexOf(a.vendor) - VENDORS.indexOf(b.vendor);
  if (v) return v;
  const r = (a.tierRank ?? 9) - (b.tierRank ?? 9);
  if (r) return r;
  const pa = a.price && a.price.output !== null ? a.price.output : Infinity;
  const pb = b.price && b.price.output !== null ? b.price.output : Infinity;
  if (pa !== pb) return pa < pb ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

const num = (n) => String(Math.round(n * 1000) / 1000);
export function priceText(price) {
  if (!price) return 'no list price';
  const side = (v) => (v === null || v === undefined ? '?' : `$${num(v)}`);
  return `${side(price.input)}/${side(price.output)} per Mtok`;
}
export function contextText(tokens) {
  if (!Number.isFinite(tokens) || tokens <= 0) return '?';
  return tokens >= ONE_M ? `${num(tokens / ONE_M)}M` : `${Math.round(tokens / 1000)}k`;
}
export function factsBrief(f) {
  if (!f || typeof f !== 'object') return '';
  const parts = [f.vendor];
  if (f.price) parts.push(f.tier ? `${f.tier} tier` : 'unranked', priceText(f.price));
  else parts.push(f.billing === 'copilot' ? 'billed as Copilot premium requests (no token price)' : 'no list price');
  if (f.free) parts.push('free');
  return parts.join(' · ');
}
export function factsLine(f) {
  if (!f || typeof f !== 'object') return '';
  const engines = Array.isArray(f.engines) && f.engines.length ? f.engines.join('/') : 'no engine';
  const parts = [factsBrief(f), `${contextText(f.context)} context`, `runs on ${engines}`];
  if (Array.isArray(f.efforts) && f.efforts.length) parts.push(`efforts ${f.efforts.join('/')}`);
  if (f.ready === false) parts.push('not ready');
  if (f.toolCalls === false) parts.push('no tool calls');
  if (f.vision === false) parts.push('no vision');
  if (f.longPrompt) parts.push(`prompts over ${contextText(f.longPrompt.aboveTokens)} cost ${f.longPrompt.multiplier}×`);
  return parts.join(' · ');
}
