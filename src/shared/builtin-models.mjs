const ONE_M = 1_000_000;

const TO_MAX = Object.freeze(['medium', 'high', 'xhigh', 'max']);
const TO_MAX_NO_XHIGH = Object.freeze(['medium', 'high', 'max']);
const CODEX_TO_ULTRA = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const CODEX_TO_MAX = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);

// Why: The claude CLI refuses claude-haiku-4-5[1m]; Mythos runs only for verified organizations.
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

export const ONE_M_BUILTINS = Object.freeze(new Set(CLAUDE_BUILTINS
  .filter((m) => m.window === ONE_M && !m.id.endsWith('[1m]')).map((m) => m.id)));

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
