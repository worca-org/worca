// test/engine-error-classes.test.mjs — every engine puts the same provider failure in the same class, so a run is
// retried, paused or failed the same way whichever engine it runs on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyError, classifyEngineError } from '../src/core/recoverable-error.mjs';
import { classifyCodexError } from '../src/core/engines/codex.mjs';
import { classifyCopilotError } from '../src/core/engines/copilot.mjs';
import { classifyCursorError } from '../src/core/engines/cursor.mjs';
import { classifyGeminiError } from '../src/core/engines/gemini.mjs';
import { classifyFamilyError } from '../src/core/engines/gemini-family.mjs';
import { classifyQwenError } from '../src/core/engines/qwen.mjs';
import { classifyGooseError } from '../src/core/engines/goose.mjs';
import { classifyOpencodeError } from '../src/core/engines/opencode.mjs';
import { upstreamMessage } from '../src/core/bridge/errors.mjs';
import { ChatStreamTranslator } from '../src/core/bridge/translate/stream.mjs';
import { ResponsesStreamTranslator } from '../src/core/bridge/translate/responses-stream.mjs';

const CLASSIFIERS = {
  claude: classifyError,
  codex: classifyCodexError,
  copilot: classifyCopilotError,
  cursor: classifyCursorError,
  gemini: classifyGeminiError,
  'gemini-family': classifyFamilyError,
  goose: classifyGooseError,
  opencode: classifyOpencodeError,
};

const SAME = [
  // A 429 whose body says the account has no quota left: waiting does not help, so it pauses as quota.
  ['429 insufficient_quota', 'quota'],
  ['Error: 429 {"error":{"type":"insufficient_quota","message":"You exceeded your current quota"}}', 'quota'],
  // 5xx and timeouts are transient on every provider: they retry as network.
  ['503 Service Unavailable', 'network'],
  ['HTTP 502 Bad Gateway', 'network'],
  ['504 Gateway Timeout', 'network'],
  ['API Error: 503 {"type":"error"}', 'network'],
  ['request timed out', 'network'],
  ['UND_ERR_HEADERS_TIMEOUT', 'network'],
  // A rate limit retries.
  ['429 Too Many Requests', 'rate_limit'],
  ['rate limit exceeded', 'rate_limit'],
];

for (const [engine, classify] of Object.entries(CLASSIFIERS)) {
  test(`${engine}: the shared failures land in the shared classes`, () => {
    for (const [msg, want] of SAME) {
      assert.equal(classify(msg), want, `${engine}: ${msg}`);
      assert.equal(classify(new Error(msg)), want, `${engine}: Error(${msg})`);
    }
  });
}

test('each adapter keeps its own extra words at the shared step', () => {
  const OWN = [
    [classifyError, 'API Error: Connection closed mid-response.', 'network'],
    [classifyError, 'usage limit reached', 'quota'],
    [classifyCodexError, 'stream error: unexpected EOF', 'network'],
    [classifyCodexError, 'other side closed', 'network'],
    [classifyGeminiError, 'RESOURCE_EXHAUSTED', 'rate_limit'],
    [classifyGeminiError, 'other side closed', 'network'],
    [classifyGeminiError, 'Your organization\'s prepaid balance is insufficient', 'quota'],
    [classifyFamilyError, 'RESOURCE_EXHAUSTED', 'rate_limit'],
    [classifyGooseError, 'Credits exhausted', 'quota'],
    [classifyGooseError, 'error sending request for url', 'network'],
  ];
  for (const [classify, msg, want] of OWN) assert.equal(classify(msg), want, `${classify.name}: ${msg}`);
  // Those words stay the adapter's own.
  assert.equal(classifyCursorError('RESOURCE_EXHAUSTED'), null);
  assert.equal(classifyCopilotError('error sending request for url'), null);
});

test('qwen classifies through the gemini family', () => {
  assert.equal(classifyQwenError, classifyFamilyError);
});

test('a 429 that names a per-minute quota is a rate limit on goose and opencode too, not an empty account', () => {
  const msg = "429 Quota exceeded for quota metric 'Generate Content API requests per minute'";
  assert.equal(classifyGooseError(msg), 'rate_limit');
  assert.equal(classifyOpencodeError(msg), 'rate_limit');
  assert.equal(classifyError(msg), 'rate_limit');
  // OpenCode's structured error carries the status apart from its words: the same rule reads them together.
  assert.equal(classifyOpencodeError({ statusCode: 429, message: msg.slice(4) }), 'rate_limit');
  assert.equal(classifyOpencodeError({ statusCode: 429, message: 'Too Many Requests' }), 'rate_limit');
  assert.equal(classifyOpencodeError({ statusCode: 429, message: 'insufficient_quota' }), 'quota');
});

// OpenAI's own words for an account with no credit left. The code `insufficient_quota` sits beside this message in the
// answer's body, and an engine that passes on the message alone drops it.
const OPENAI_EMPTY = 'You exceeded your current quota, please check your plan and billing details. For more information on '
  + 'this error, read the docs: https://platform.openai.com/docs/guides/error-codes/api-errors.';
// Google opens its per-minute limit with the very same sentence.
const GOOGLE_WINDOW = 'You exceeded your current quota, please check your plan and billing details. For more information on '
  + 'this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits.\n* Quota exceeded for metric: '
  + 'generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 10\nPlease retry in 34.07s.';

test('OpenAI\'s empty account pauses as quota on every engine, without its code too', () => {
  for (const [engine, classify] of Object.entries(CLASSIFIERS)) {
    assert.equal(classify(`429 ${OPENAI_EMPTY}`), 'quota', engine);
    assert.equal(classify(`Rate limit exceeded: ${OPENAI_EMPTY}`), 'quota', engine);
    // Copilot never talks to Google, and "quota exceeded" is its own monthly allowance.
    if (engine !== 'copilot') assert.equal(classify(`429 ${GOOGLE_WINDOW}`), 'rate_limit', `${engine}: a limit that lifts in a minute retries`);
  }
  assert.equal(classifyOpencodeError({ statusCode: 429, message: OPENAI_EMPTY }), 'quota');
  assert.equal(classifyOpencodeError({ statusCode: 429, message: GOOGLE_WINDOW }), 'rate_limit');
  // Each sign of a window alone keeps it a rate limit: engines cut Google's message at different places.
  const sentence = 'You exceeded your current quota, please check your plan and billing details.';
  for (const sign of ['See https://ai.google.dev/gemini-api/docs/rate-limits', 'Quota exceeded for metric: x', 'Please retry in 20s',
    '{"status":"RESOURCE_EXHAUSTED"}', 'limit: 10 requests per minute', 'GenerateRequestsPerDayPerProjectPerModel']) {
    assert.equal(classifyEngineError(`429 ${sentence} ${sign}`), 'rate_limit', sign);
  }
});

test('a bridged model keeps the code that says the account is empty', () => {
  for (const error of [{ message: OPENAI_EMPTY, type: 'insufficient_quota', code: 'insufficient_quota' },
    { message: 'No credit left on this key.', code: 'insufficient_quota' },
    { message: 'No credit left on this key.', type: 'insufficient_quota' }]) {
    const msg = upstreamMessage(JSON.stringify({ error }));
    assert.ok(msg.startsWith(error.message), msg);
    assert.equal(msg.match(/insufficient_quota/g).length, 1, msg);
    assert.equal(classifyError(`API Error: 429 ${msg}`), 'quota', msg);
  }
  // A long message is cut, never the code; a message that already says it is not given it twice.
  const long = upstreamMessage(JSON.stringify({ error: { message: 'x'.repeat(5000), code: 'insufficient_quota' } }));
  assert.match(long, /insufficient_quota/);
  assert.ok(long.length <= upstreamMessage('y'.repeat(9000)).length + ' (insufficient_quota)'.length, 'the message is still cut');
  assert.equal(upstreamMessage(JSON.stringify({ error: { message: 'insufficient_quota: empty', code: 'insufficient_quota' } })), 'insufficient_quota: empty');
  assert.equal(upstreamMessage(JSON.stringify({ error: { message: 'Slow down', code: 'rate_limit_exceeded' } })), 'Slow down');
  // A failure that arrives inside a stream says it too.
  const error = { message: 'No credit left on this key.', code: 'insufficient_quota' };
  const said = 'upstream stream error: No credit left on this key. (insufficient_quota)';
  const last = (events) => events.at(-1).data.error.message;
  assert.equal(last(new ChatStreamTranslator({ model: 'm' }).push({ error })), said);
  assert.equal(last(new ResponsesStreamTranslator({ model: 'm' }).push({ type: 'response.failed', response: { error } })), said);
  assert.equal(last(new ResponsesStreamTranslator({ model: 'm' }).push({ type: 'error', ...error })), said);
  assert.equal(classifyError(said), 'quota');
});

test('classifyEngineError: the shared order, the adapter\'s own words first', () => {
  const own = { auth: /bad key/i, model: /no such model/i, usageLimit: /monthly cap/i };
  assert.equal(classifyEngineError('bad key: no such model', own), 'auth', 'auth before model');
  assert.equal(classifyEngineError('bad key: no such model', { ...own, modelFirst: true }), 'model', 'modelFirst puts the model check first');
  assert.equal(classifyEngineError('monthly cap hit (429 insufficient_quota)', own), 'usage_limit', 'the usage limit before the shared words');
  assert.equal(classifyEngineError('429 insufficient_quota', own), 'quota');
  assert.equal(classifyEngineError('429 billing hard limit', own), 'rate_limit', 'a 429 before the quota and billing words');
  assert.equal(classifyEngineError('billing hard limit', own), 'quota');
  assert.equal(classifyEngineError('Your credit balance is too low', {}), 'quota');
  assert.equal(classifyEngineError('payment required', {}), 'quota');
  assert.equal(classifyEngineError('rate limit while the network was down', {}), 'rate_limit', 'a rate limit before network');
  assert.equal(classifyEngineError('quota spent; connection reset', {}), 'quota', 'quota before network');
  assert.equal(classifyEngineError('HTTP 500 Internal Server Error', {}), 'network');
  assert.equal(classifyEngineError('ECONNRESET', {}), 'network');
  assert.equal(classifyEngineError('something odd', {}), null);
  assert.equal(classifyEngineError('', {}), null);
  // Model words are the adapter's own: no adapter, no model class.
  assert.equal(classifyEngineError('model not found', {}), null);
});

test('classifyEngineError: an adapter\'s extra words join the shared ones at their step', () => {
  assert.equal(classifyEngineError('RESOURCE_EXHAUSTED', {}), null);
  assert.equal(classifyEngineError('RESOURCE_EXHAUSTED', { rateLimit: /RESOURCE_EXHAUSTED/ }), 'rate_limit');
  assert.equal(classifyEngineError('credits exhausted', { quota: /credits? exhausted/i }), 'quota');
  assert.equal(classifyEngineError('error sending request', {}), null);
  assert.equal(classifyEngineError('error sending request', { network: /error sending request/i }), 'network');
  assert.equal(classifyEngineError('429 and error sending request', { network: /error sending request/i }), 'rate_limit', 'extra network words stay at the network step');
});
