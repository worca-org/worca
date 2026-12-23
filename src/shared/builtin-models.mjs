// src/shared/builtin-models.mjs
// The built-in models, one row each: adding a model, or a price that moves, is one edit here. The tables the rest of
// worca reads are built from these rows: PREDEFINED_MODELS (config.mjs), PREDEFINED_LIST_PRICES and CODEX_PRICES
// (list-prices.mjs), the Codex built-ins' efforts (codex-catalog.mjs) and the 1M windows (ONE_M_BUILTINS below).
// Imports nothing: the credential broker's process loads it for its price table, and the browser may load it too.

const ONE_M = 1_000_000;

// The effort lists the rows share. A row lists what its model takes, a subset of its harness's (connections.mjs HARNESS_EFFORTS).
const TO_MAX = Object.freeze(['medium', 'high', 'xhigh', 'max']);
const TO_MAX_NO_XHIGH = Object.freeze(['medium', 'high', 'max']);
const CODEX_TO_ULTRA = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const CODEX_TO_MAX = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);

/**
 * Claude's built-ins, in picker order: { id, label, efforts, window?, price? }.
 *
 * `id`: the alias the installed `claude` CLI is expected to accept. Verify a new one against your CLI. The canonical
 * dated id for Haiku 4.5 is `claude-haiku-4-5-20251001`; the bare alias `claude-haiku-4-5` is used here and must be
 * confirmed to resolve. Any id that does not resolve can be replaced here or added as a custom model.
 *
 * `efforts`: `xhigh` is listed only on models that support it; medium/high/max are broad.
 *
 * `window`: stated only where it is known to be 1M; a row without one keeps the default window (model-tiers.mjs). The
 * `[1m]` suffix selects the 1M-token long-context variant. Opus 4.6–4.8 and Sonnet 4.6 1M ids were verified to resolve
 * via `claude --model`; Haiku 4.5 1M is intentionally omitted — the CLI rejects it ("long context beta is not yet
 * available for this subscription"). Fable 5.1 needs no `[1m]` suffix: its context window is 1M by default (verified to
 * resolve via `claude --model`, CLI 2.1.257). It replaced Fable 5 (`claude-fable-5`) on 2026-09-01; db.mjs V26 moves
 * every stored pin on the retired id to the successor, so nothing keeps it here. Opus 5.5 (`claude-opus-5-5`) and
 * Sonnet 5 (`claude-sonnet-5`) are likewise 1M-only and carry no `[1m]` twin. Opus 5.5 replaced Opus 5
 * (`claude-opus-5`) on 2026-09-22 (verified to resolve via `claude --model`, CLI 2.1.280); db.mjs V35 moved the stored
 * pins the same way. Opus 5 came back beside it on 2026-09-23 so both can be picked; V35 is shipped and stays, so pins
 * it already moved stay on Opus 5.5. Opus 5's own window is stated nowhere, so its row has none.
 * Sonnet 5.5 (`claude-sonnet-5-5`, 1M-only, no `[1m]` twin) joined beside Sonnet 5 on 2026-09-28 (verified to resolve
 * via `claude --model`, CLI 2.1.284); nothing is renamed, and the Sonnet 5 defaults (Auto classifier, defrag, scan)
 * stay put. Haiku 5.5 (`claude-haiku-5-5`, 1M-only, no `[1m]` twin, all five efforts) joined beside Haiku 4.5 on
 * 2026-10-07 (verified to resolve via `claude --model`, CLI 2.1.293 — 2.1.292 serves it but warns "unrecognized_model"
 * and caps the window at 200k); nothing is renamed, and the Haiku 4.5 defaults (title model, broker probe) stay put.
 * Mythos 5.2 (`claude-mythos-5-2`) and Mythos 5.1 (`claude-mythos-5-1`) joined after Fable 5.1 on 2026-11-28: the same
 * surface and prices as Fable 5.2 and 5.1, 1M-only with no `[1m]` twin (CLI 2.1.332's model table: window 1e6,
 * native_1m); Fable 5.2 is 1M-only the same way. Anthropic serves them only to verified organizations, so a run on one
 * fails at its first turn on any other account; no default points at them.
 * Opus 5.6 (`claude-opus-5-6`) and Sonnet 5.6 (`claude-sonnet-5-6`) joined above their 5.5 twins on 2026-12-21
 * (1M-only, no `[1m]` twin; verified to resolve via `claude --model`, CLI 2.1.354, contextWindow 1e6). Nothing is
 * renamed, and the defaults on Opus 5.5 and Sonnet 5.5 stay put.
 *
 * `price`: Anthropic's list price in USD per MILLION tokens, from its published pricing
 * (platform.claude.com/docs/en/pricing — snapshot 2026-06-24; Opus 5.5 added 2026-09-22, Sonnet 5.5 2026-09-28,
 * Haiku 5.5 2026-10-07, Fable 5.2 2026-11-21, Mythos 5.2 and 5.1 2026-11-28 at their Fable twins' prices, Opus 5.6 and
 * Sonnet 5.6 2026-12-21). A `[1m]` row has none: twins and dated ids resolve to their base row (the long-context
 * premium is not modelled). Haiku 5.5 is priced by prompt length; its price is the prompts-up-to-100k tier, and prompts
 * over 100k (5× every rate: $0.50 / $2.50) are under-priced here. cacheWrite = 1.25× input (5-minute TTL), cacheWrite1h
 * = 2× input, cacheRead = 0.1× input except Fable/Mythos 5.1 and 5.2 (0.025×) and Opus 5.5, Opus 5.6 and Sonnet 5.6
 * (0.05×). Refresh by hand when Anthropic moves a price.
 */
export const CLAUDE_BUILTINS = Object.freeze([
  { id: 'claude-opus-5-6',       label: 'Opus 5.6',        efforts: TO_MAX, window: ONE_M, price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 } },
  { id: 'claude-opus-5-5',       label: 'Opus 5.5',        efforts: TO_MAX, window: ONE_M, price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 } },
  { id: 'claude-opus-5',         label: 'Opus 5',          efforts: TO_MAX, price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 } },
  { id: 'claude-fable-5-2',      label: 'Fable 5.2',       efforts: TO_MAX, window: ONE_M, price: { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10, cacheWrite1h: 16 } },
  { id: 'claude-fable-5-1',      label: 'Fable 5.1 (1M)',  efforts: TO_MAX, window: ONE_M, price: { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5, cacheWrite1h: 20 } },
  { id: 'claude-mythos-5-2',     label: 'Mythos 5.2',      efforts: TO_MAX, window: ONE_M, price: { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10, cacheWrite1h: 16 } },
  { id: 'claude-mythos-5-1',     label: 'Mythos 5.1',      efforts: TO_MAX, window: ONE_M, price: { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5, cacheWrite1h: 20 } },
  { id: 'claude-opus-4-8',       label: 'Opus 4.8',        efforts: TO_MAX, price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 } },
  { id: 'claude-opus-4-8[1m]',   label: 'Opus 4.8 (1M)',   efforts: TO_MAX, window: ONE_M },
  { id: 'claude-opus-4-7',       label: 'Opus 4.7',        efforts: TO_MAX, price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 } },
  { id: 'claude-opus-4-7[1m]',   label: 'Opus 4.7 (1M)',   efforts: TO_MAX, window: ONE_M },
  { id: 'claude-opus-4-6',       label: 'Opus 4.6',        efforts: TO_MAX_NO_XHIGH, price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 } },
  { id: 'claude-opus-4-6[1m]',   label: 'Opus 4.6 (1M)',   efforts: TO_MAX_NO_XHIGH, window: ONE_M },
  { id: 'claude-sonnet-5-6',     label: 'Sonnet 5.6',      efforts: TO_MAX, window: ONE_M, price: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, cacheWrite1h: 4 } },
  { id: 'claude-sonnet-5-5',     label: 'Sonnet 5.5',      efforts: TO_MAX, window: ONE_M, price: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5, cacheWrite1h: 4 } },
  { id: 'claude-sonnet-5',       label: 'Sonnet 5',        efforts: TO_MAX, window: ONE_M, price: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5, cacheWrite1h: 4 } },
  { id: 'claude-sonnet-4-6',     label: 'Sonnet 4.6',      efforts: TO_MAX_NO_XHIGH, price: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6 } },
  { id: 'claude-sonnet-4-6[1m]', label: 'Sonnet 4.6 (1M)', efforts: TO_MAX_NO_XHIGH, window: ONE_M },
  { id: 'claude-haiku-5-5',      label: 'Haiku 5.5',       efforts: TO_MAX, window: ONE_M, price: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, cacheWrite1h: 0.2 } },
  { id: 'claude-haiku-4-5',      label: 'Haiku 4.5',       efforts: Object.freeze(['medium', 'high']), price: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25, cacheWrite1h: 2 } },
]);

/** The built-ins that are 1M under their plain id. A `[1m]` row is left out: the suffix says it, and its base id keeps
 *  the default window. */
export const ONE_M_BUILTINS = Object.freeze(new Set(CLAUDE_BUILTINS
  .filter((m) => m.window === ONE_M && !m.id.endsWith('[1m]')).map((m) => m.id)));

/**
 * Codex's built-ins, in picker order (the fallback while no models_cache.json is there): { id, price, efforts? }.
 *
 * `price`: OpenAI's API list price (developers.openai.com/api/docs/pricing, standard tier, short context — snapshot
 * 2026-12-12) as [input, output] or [input, output, cachedInput], USD per million tokens. Cached input is 0.1× input
 * unless a third value says otherwise. gpt-5.3-codex-spark is not on that page; its price is the earlier estimate.
 *
 * `efforts`: as codex-cli 0.177.1's models_cache.json listed them (2026-12-12, levels outside Codex's vocabulary left
 * out). A row without the key is a model whose support is unknown: it takes Codex's default efforts. An empty list
 * would mean the model takes none.
 */
export const CODEX_BUILTINS = Object.freeze([
  { id: 'gpt-6.3-astra',       price: [8, 40, 0.4],  efforts: CODEX_TO_ULTRA },
  { id: 'gpt-6.2-sol',         price: [2, 10, 0.1],  efforts: CODEX_TO_ULTRA },
  { id: 'gpt-6.2-astra',       price: [8, 40, 0.4],  efforts: CODEX_TO_ULTRA },
  { id: 'gpt-6.1-terra',       price: [1, 5, 0.05],  efforts: CODEX_TO_ULTRA },
  { id: 'gpt-6.1-sol',         price: [2, 10, 0.1],  efforts: CODEX_TO_ULTRA },
  { id: 'gpt-6-astra',         price: [10, 50],      efforts: CODEX_TO_ULTRA },
  { id: 'gpt-6-sol',           price: [2, 10],       efforts: CODEX_TO_ULTRA },
  { id: 'gpt-6-luna',          price: [0.1, 0.5],    efforts: CODEX_TO_MAX },
  { id: 'gpt-5.6-sol',         price: [4, 20],       efforts: CODEX_TO_ULTRA },
  { id: 'gpt-5.6-terra',       price: [2, 12],       efforts: CODEX_TO_ULTRA },
  { id: 'gpt-5.6-luna',        price: [0.2, 1.2],    efforts: CODEX_TO_MAX },
  { id: 'gpt-5.5',             price: [5, 30] },
  { id: 'gpt-5.3-codex-spark', price: [0.5, 3] },
]);
