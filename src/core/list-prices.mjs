// src/core/list-prices.mjs
// List prices for the built-in model ids, looked up by id. The figures themselves, their sources and their dates are in
// the model rows (src/shared/builtin-models.mjs). This module imports only those rows, themselves import-free, so both
// config.mjs (the chat footer's live estimate) and the credential broker (src/broker/usage.mjs: per-person budgets)
// price from one table.
import { CLAUDE_BUILTINS, CODEX_BUILTINS } from '../shared/builtin-models.mjs';

/** Anthropic's list prices by base id, in USD per MILLION tokens. A `[1m]` row states none (listPriceFor maps it). */
export const PREDEFINED_LIST_PRICES = Object.freeze(Object.fromEntries(
  CLAUDE_BUILTINS.filter((m) => m.price).map((m) => [m.id, m.price])));

/** OpenAI's list prices of the Codex built-ins, as [input, output] or [input, output, cachedInput] in USD per million
 *  tokens (codexCachedRate). The key order is the picker's (codex-catalog.mjs CODEX_BUILTIN_MODELS). */
export const CODEX_PRICES = Object.freeze(Object.fromEntries(CODEX_BUILTINS.map((m) => [m.id, m.price])));

/** The model a codex spawn runs when worca names none: codex's own bundled default (GPT-6.2 Sol since
 *  codex-cli ~0.174, priority-1 in its bundled catalog; 0.153.4's was GPT-6.1 Sol). It lives in this
 *  leaf so pure modules (role-defaults.mjs) can read it; engines/codex.mjs re-exports it. */
export const CODEX_DEFAULT_MODEL = 'gpt-6.2-sol';

/** The cached-input rate of a CODEX_PRICES row. */
export function codexCachedRate(row) {
  return Number.isFinite(row?.[2]) ? row[2] : row[0] / 10;
}

/** Ids whose list price depends on the prompt's length: past `aboveTokens` every rate is `multiplier`× the row above
 *  (the row is the short-prompt tier). Display facts only (model-tiers.mjs) — the cost estimates keep the row. */
export const LONG_PROMPT_PRICING = Object.freeze({
  'claude-haiku-5-5': Object.freeze({ aboveTokens: 100_000, multiplier: 5 }),
});

/** The list-price row for a model id (`[1m]` twins and dated ids map to their base), or null. */
export function listPriceFor(modelId) {
  const id = typeof modelId === 'string' ? modelId.trim().toLowerCase() : '';
  if (!id) return null;
  const base = id.replace(/\[1m\]$/, '').replace(/-\d{8}$/, '');
  return PREDEFINED_LIST_PRICES[base] ?? null;
}
