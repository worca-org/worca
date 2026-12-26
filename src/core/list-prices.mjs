import { CLAUDE_BUILTINS, CODEX_BUILTINS } from '../shared/builtin-models.mjs';

export const PREDEFINED_LIST_PRICES = Object.freeze(Object.fromEntries(
  CLAUDE_BUILTINS.filter((m) => m.price).map((m) => [m.id, m.price])));

export const CODEX_PRICES = Object.freeze(Object.fromEntries(CODEX_BUILTINS.map((m) => [m.id, m.price])));

export const CODEX_DEFAULT_MODEL = 'gpt-6.2-sol';

export function codexCachedRate(row) {
  return Number.isFinite(row?.[2]) ? row[2] : row[0] / 10;
}

export const LONG_PROMPT_PRICING = Object.freeze({
  'claude-haiku-5-5': Object.freeze({ aboveTokens: 100_000, multiplier: 5 }),
});

export function listPriceFor(modelId) {
  const id = typeof modelId === 'string' ? modelId.trim().toLowerCase() : '';
  if (!id) return null;
  const base = id.replace(/\[1m\]$/, '').replace(/-\d{8}$/, '');
  return PREDEFINED_LIST_PRICES[base] ?? null;
}
