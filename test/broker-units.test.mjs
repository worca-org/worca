import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { seal, open, keyId, suffixOf } from '../src/broker/vault.mjs';
import { createUsageTap, priceUsage } from '../src/broker/usage.mjs';
import { createLimits } from '../src/broker/limits.mjs';
import { openStore } from '../src/broker/store.mjs';

test('vault: round trip; a row moved to another person or slot, a tampered row, or another key all fail', () => {
  const key = randomBytes(32);
  const s = seal(key, 'sk-ant-secret-value-1234', { billTo: 'ada@acme.dev', slot: 'anthropic' });
  assert.equal(open(key, s, { billTo: 'ada@acme.dev', slot: 'anthropic' }), 'sk-ant-secret-value-1234');
  assert.throws(() => open(key, s, { billTo: 'bob@acme.dev', slot: 'anthropic' }));
  assert.throws(() => open(key, s, { billTo: 'ada@acme.dev', slot: 'openai' }));
  assert.throws(() => open(randomBytes(32), s, { billTo: 'ada@acme.dev', slot: 'anthropic' }));
  const flipped = Buffer.from(s.ciphertext); flipped[0] ^= 0xff;
  const tampered = { ...s, ciphertext: flipped };
  assert.throws(() => open(key, tampered, { billTo: 'ada@acme.dev', slot: 'anthropic' }));
  assert.equal(s.keyId, keyId(key));
  assert.equal(suffixOf('sk-ant-secret-value-1234'), '1234');
  assert.equal(suffixOf('short'), '');
});

test('usage: Anthropic SSE split across chunks, cumulative output from the last delta', () => {
  const tap = createUsageTap('anthropic', 'text/event-stream');
  const sse = [
    `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { model: 'claude-sonnet-5', usage: { input_tokens: 1000, output_tokens: 1, cache_read_input_tokens: 200, cache_creation_input_tokens: 50 } } })}\n\n`,
    `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', usage: { output_tokens: 500 } })}\n\n`,
  ].join('');
  for (let i = 0; i < sse.length; i += 7) tap.write(Buffer.from(sse.slice(i, i + 7)));
  const u = tap.end();
  assert.deepEqual([u.model, u.inputTokens, u.outputTokens, u.cacheReadTokens, u.cacheWriteTokens], ['claude-sonnet-5', 1000, 500, 200, 50]);
  assert.equal(priceUsage(u).toFixed(6), ((1000 * 2 + 500 * 10 + 200 * 0.2 + 50 * 2.5) / 1e6).toFixed(6));
});

test('usage: JSON bodies, OpenAI shapes, and an upstream-reported cost winning over the list price', () => {
  const a = createUsageTap('anthropic', 'application/json');
  a.write(JSON.stringify({ type: 'message', model: 'claude-haiku-4-5', usage: { input_tokens: 10, output_tokens: 5 } }));
  assert.equal(a.end().outputTokens, 5);
  const o = createUsageTap('openai', 'application/json');
  o.write(JSON.stringify({ model: 'x/y', usage: { prompt_tokens: 7, completion_tokens: 3, cost: 0.0123, prompt_tokens_details: { cached_tokens: 2 } } }));
  const u = o.end();
  assert.deepEqual([u.inputTokens, u.outputTokens, u.cacheReadTokens], [5, 3, 2]);
  assert.equal(priceUsage(u), 0.0123);
});

test('usage: OpenAI cached input tokens are billed once, at the cache-read rate', () => {
  const chat = createUsageTap('openai', 'application/json');
  chat.write(JSON.stringify({ model: 'gpt-5.5', usage: { prompt_tokens: 1000, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 800 } } }));
  const u = chat.end();
  assert.deepEqual([u.inputTokens, u.cacheReadTokens], [200, 800]);
  assert.equal(priceUsage(u).toFixed(6), '0.001400');
  const responses = createUsageTap('openai', 'text/event-stream');
  responses.write(`data: ${JSON.stringify({ type: 'response.completed', response: { model: 'gpt-5.5', usage: { input_tokens: 1000, output_tokens: 10, input_tokens_details: { cached_tokens: 800 } } } })}\n\n`);
  const streamed = responses.end();
  assert.deepEqual([streamed.inputTokens, streamed.cacheReadTokens, streamed.outputTokens], [200, 800, 10]);
  const over = createUsageTap('openai', 'application/json');
  over.write(JSON.stringify({ model: 'gpt-5.5', usage: { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 300 } } }));
  const capped = over.end();
  assert.deepEqual([capped.inputTokens, capped.cacheReadTokens], [0, 100], 'and never more than the whole input as cache reads');
});


test('a person at the daily or monthly broker limit is refused, and only that person on that provider', () => {
  const NOON = Date.parse('2026-10-15T12:00:00Z');
  const MIDNIGHT = Date.parse('2026-10-16T00:00:00Z');
  const NEXT_MONTH = Date.parse('2026-11-01T00:00:00Z');
  const book = (store, usd) => store.insertUsage({ at: NOON, billTo: 'ada', slot: 'anthropic', usd });
  const doorOf = (store, { own = null, team = {}, at = NOON, person = 'ada', slot = 'anthropic' }) => {
    const limits = createLimits({ store, config: { defaultDailyUsd: null, defaultMonthlyUsd: null, ...team }, now: () => at });
    const door = () => limits.acquire({ tokenRow: { hash: 'h', bill_to: person, budget_usd: null }, slot: { id: slot }, credentialRow: own }).status ?? 'open';
    return { door, limits };
  };
  const day = { own: { daily_usd: 5 }, spent: 5 };
  const month = { own: { monthly_usd: 50 }, spent: 50 };
  for (const [state, want, { spent, ...input }] of [
    ['own daily limit reached', 403, day],
    ['own daily limit, one cent left', 'open', { ...day, spent: 4.99 }],
    ['own daily limit, just before midnight UTC', 403, { ...day, at: MIDNIGHT - 1 }],
    ['own daily limit, after midnight UTC', 'open', { ...day, at: MIDNIGHT }],
    ['own monthly limit reached', 403, month],
    ['own monthly limit, one cent left', 'open', { ...month, spent: 49.99 }],
    ['own monthly limit, after midnight UTC', 403, { ...month, at: MIDNIGHT }],
    ['own monthly limit, on the first of the next month', 'open', { ...month, at: NEXT_MONTH }],
    ['team daily limit, none of the own', 403, { team: { defaultDailyUsd: 5 }, spent: 5 }],
    ['team monthly limit, none of the own', 403, { team: { defaultMonthlyUsd: 50 }, spent: 50 }],
    ['another person', 'open', { team: { defaultDailyUsd: 5 }, spent: 5, person: 'bob' }],
    ['another provider', 'open', { team: { defaultDailyUsd: 5 }, spent: 5, slot: 'openai' }],
  ]) {
    const store = openStore();
    book(store, spent);
    assert.equal(doorOf(store, input).door(), want, state);
    store.close();
  }

  const store = openStore();
  const { door, limits } = doorOf(store, { own: { daily_usd: 5 } });
  assert.equal(door(), 'open');
  book(store, 5);
  limits.invalidate('ada', 'anthropic');
  assert.equal(door(), 403, 'a booking counts for the very next call');
  assert.deepEqual([store.deleteOldUsage(MIDNIGHT), store.spentSince('ada', 'anthropic', 0)], [0, 5], 'the clean-up leaves the bookings of the last 400 days');
  store.close();
});
