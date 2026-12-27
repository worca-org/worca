import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyError, limitResetAt } from '../src/core/recoverable-error.mjs';
import { checkRows } from './helpers/rows.mjs';

test('classifyError: auth / rate_limit / quota / usage_limit over the real CLI strings', async () => {
  await checkRows([
    { name: 'classifies the reported headless auth failure as auth', run: () => {
      const e = new Error('claude exited with code 1: Failed to authenticate. API Error: 401 Invalid authentication credentials');
      assert.equal(classifyError(e), 'auth');
    } },
    { name: 'classifies authentication_error / not-logged-in as auth', run: () => {
      assert.equal(classifyError(new Error('authentication_error: token expired')), 'auth');
      assert.equal(classifyError(new Error('Not logged in. Please run claude login')), 'auth');
    } },
    { name: 'classifies 429 / 529 / overloaded as rate_limit', run: () => {
      assert.equal(classifyError(new Error('API Error: 429 rate_limit_error')), 'rate_limit');
      assert.equal(classifyError(new Error('API Error: 529 Overloaded')), 'rate_limit');
    } },
    { name: 'classifies credit/quota/billing as quota', run: () => {
      assert.equal(classifyError(new Error('Your credit balance is too low to access the API')), 'quota');
      assert.equal(classifyError(new Error('usage limit reached')), 'quota');
    } },
    { name: 'classifies the session/usage cap (resets after a wait) as usage_limit', run: () => {
      assert.equal(classifyError(new Error("You've hit your session limit · resets 6pm (Europe/Sofia)")), 'usage_limit');
      assert.equal(classifyError(new Error("You've reached your weekly limit")), 'usage_limit');
      assert.equal(classifyError(new Error('claude exited with code 1: limit reached · resets 11am')), 'usage_limit');
      assert.equal(classifyError(new Error('API Error: 429 rate_limit_error')), 'rate_limit');
    } },
  ]);
});

test('classifyError: network (connectivity, mid-response drop, API timeout, HTTP 500)', async () => {
  await checkRows([
    { name: 'classifies connectivity failures as network', run: () => {
      assert.equal(classifyError(new Error('request to https://api.anthropic.com failed, reason: ECONNRESET')), 'network');
      assert.equal(classifyError(new Error('fetch failed')), 'network');
      assert.equal(classifyError(new Error('socket hang up')), 'network');
    } },
    { name: 'classifies the Claude CLI mid-response disconnect as network', run: () => {
      assert.equal(
        classifyError(new Error('claude exited with code 1: API Error: Connection closed mid-response. The response above may be incomplete.')),
        'network',
      );
      assert.equal(classifyError(new Error('API Error: Connection closed mid-response.')), 'network');
      assert.equal(classifyError(new Error('Connection error.')), 'network');
    } },
    { name: 'classifies the Claude CLI API timeout as network', run: () => {
      assert.equal(classifyError(new Error('claude exited with code 1: Request timed out')), 'network');
      assert.equal(classifyError(new Error('Request timed out')), 'network');
      assert.equal(classifyError(new Error('API Error: Request timeout')), 'network');
      assert.equal(classifyError(new Error('the request timed-out after 60000ms')), 'network');
    } },
    { name: 'classifies HTTP 500 errors as network', run: () => {
      assert.equal(classifyError(new Error('API Error: 500 Internal Server Error')), 'network');
      assert.equal(classifyError(new Error('HTTP request failed with status 500')), 'network');
      assert.equal(classifyError(new Error('Error: Request failed: Internal Server Error')), 'network');
    } },
  ]);
});

test('classifyError: model refusal, without swallowing auth/network/rate_limit or ordinary mentions', async () => {
  await checkRows([
    { name: 'classifies the model id itself being refused as model', run: () => {
      assert.equal(classifyError(new Error('claude exited with code 1: API Error: 403 No access to this model: claude-opus-5-5')), 'model');
      assert.equal(
        classifyError(new Error('"claude-opus-5-5" isn\'t described by this version\'s model catalog; update Claude Code')),
        'model',
      );
      assert.equal(classifyError(new Error('the endpoint replied: model not found')), 'model');
      assert.equal(
        classifyError(new Error('[claude-code:unrecognized_model] {"model":"claude-opus-5-5","query_source":"sdk"}')),
        null,
      );
    } },
    { name: 'model classification does not swallow neighbouring classes or ordinary mentions', run: () => {
      assert.equal(classifyError(new Error('the agent edited model.ts and broke the build')), null);
      assert.equal(classifyError(new Error('claude exited with code 1: API Error: 401 for model claude-opus-5-5')), 'auth');
      assert.equal(classifyError(new Error('connection error while sending model claude-opus-5-5')), 'network');
      assert.equal(classifyError(new Error('API Error: 429 rate_limit_error')), 'rate_limit');
    } },
  ]);
});


test('when a limit ends: a table of real limit messages', async () => {
  const MORNING = '2026-10-11T11:00:00Z';
  const NIGHT_THE_CLOCKS_CHANGE = '2026-10-24T22:00:00Z';
  await checkRows([
    ["You've hit your session limit · resets 6pm", '2026-10-11T15:00:00Z'],
    ['limit reached · resets 11am', '2026-10-12T08:00:00Z'],
    ["You've hit your session limit · resets 6pm (America/New_York)", '2026-10-11T22:00:00Z'],
    ["You've reached your weekly limit · resets Mon 9am", '2026-10-12T06:00:00Z'],
    ["You've reached your weekly limit · resets Oct 12, 3pm", '2026-10-12T12:00:00Z'],
    ["You've hit your usage limit. Try again in 45 seconds.", '2026-10-11T11:00:45Z'],
    ["You've hit your usage limit. Try again in 2 hours 13 minutes.", '2026-10-11T13:13:00Z'],
    ['Quota exhausted. Resets in 1d2h30m.', '2026-10-12T13:30:00Z'],
    ['Rate limit exceeded: free-models-per-day-high-balance. ', '2026-10-12T00:00:00Z'],
    ['Rate limit exceeded: free-models-per-day. resets 2026-10-11T18:00:00.000Z', '2026-10-11T18:00:00Z'],
    ['Rate limit exceeded: free-models-per-day. resets 2026-10-11T00:00:00Z', '2026-10-12T00:00:00Z'],
    ["You've reached your weekly limit · resets Oct 1, 3pm", null],
    ['limit reached · resets 13pm', null],
    ['usage limit reached', null],
    ['limit resets 6pm', '2026-10-25T16:00:00Z', NIGHT_THE_CLOCKS_CHANGE],
    ['limit resets 3:30am', '2026-10-25T00:30:00Z', NIGHT_THE_CLOCKS_CHANGE],
  ].map(([message, end, now = MORNING]) => ({ name: `${message} (at ${now})`, run: () => {
    const at = limitResetAt(new Error(message), { now: Date.parse(now), tz: 'Europe/Sofia' });
    assert.equal(at === null ? null : new Date(at).toISOString().replace('.000Z', 'Z'), end);
  } })));
});
