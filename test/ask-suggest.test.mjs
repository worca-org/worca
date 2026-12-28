import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeSuggestion, judgeSuggestion, suggestionModel, suggestionPrompt, generateSuggestion,
  claimSuggestion, releaseSuggestion, cancelSuggestion, CODEX_SUGGESTION_MODEL,
} from '../src/core/ask/suggest.mjs';

const RAMBLE = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone';
const offline = { bin: '/nonexistent/claude-must-not-spawn', mock: false };

test('sanitizeSuggestion: one short line; labels, quotes, trailing dots and refusals go', () => {
  assert.equal(sanitizeSuggestion('Start the run.'), 'Start the run');
  assert.equal(sanitizeSuggestion('"Open a PR"\nextra'), 'Open a PR');
  assert.equal(sanitizeSuggestion('Suggestion: Show the failing test'), 'Show the failing test');
  assert.equal(sanitizeSuggestion('What failed in the last run?'), 'What failed in the last run?', 'a question to Ask is a valid next prompt');
  assert.equal(sanitizeSuggestion('NONE'), '');
  assert.equal(sanitizeSuggestion("I'm not sure what you want next"), '');
  assert.equal(sanitizeSuggestion('one two three four five six seven eight nine ten eleven twelve thirteen'), 'one two three four five six seven eight nine ten eleven twelve thirteen');
  assert.equal(sanitizeSuggestion(RAMBLE), '');
  assert.equal(sanitizeSuggestion(''), '');
});

const owners = (id) => (/^claude-/.test(id) ? ['claude'] : /^gpt-/.test(id) ? ['codex'] : null);
test('suggestionModel: Claude follows the Quick role, else Haiku 5.5, never the chat\'s model', () => {
  const base = { owners, claudeAuth: 'signed-in', ready: () => true };
  assert.equal(suggestionModel('claude', { ...base, roles: {}, chatModel: 'claude-opus-5-5' }), 'claude-haiku-5-5');
  assert.equal(suggestionModel('claude', { ...base, roles: { claude: { quick: { model: 'claude-haiku-4-5' } } }, chatModel: 'claude-opus-5-5' }), 'claude-haiku-4-5');
  assert.equal(suggestionModel('claude', { ...base, roles: {}, claudeAuth: 'signed-out', chatModel: 'claude-opus-5-5' }), null, 'a refusal: no suggestion, never the chat model');
  assert.match(suggestionModel('codex', { ...base, roles: {}, chatModel: 'gpt-6.1-sol' }), /^gpt-/);
  assert.notEqual(suggestionModel('codex', { ...base, roles: {}, chatModel: 'gpt-6.1-sol' }), 'gpt-6.1-sol', 'Codex never takes the chat model');
  assert.equal(typeof CODEX_SUGGESTION_MODEL, 'string');
});

test('suggestionModel: a not-ready pick gives null', () => {
  assert.equal(suggestionModel('claude', { owners, claudeAuth: 'signed-in', roles: {}, ready: () => false }), null);
});

test('generateSuggestion: hardened aux call, sanitized, never throws', async () => {
  const seen = [];
  const run = async (o) => { seen.push(o); return { text: 'Open a PR.' }; };
  const s = await generateSuggestion({ userText: 'summarize the diff', replyText: 'The diff adds X.' },
    { ...offline, run, model: 'claude-haiku-4-5', cwd: '/tmp', tools: [], permissionMode: 'dontAsk' });
  assert.equal(s, 'Open a PR');
  assert.equal(seen[0].model, 'claude-haiku-4-5');
  assert.equal(seen[0].permissionMode, 'dontAsk');
  assert.match(seen[0].prompt, /summarize the diff[\s\S]*The diff adds X\./);
  const errors = [];
  assert.equal(await generateSuggestion({ userText: 'a', replyText: 'b' }, { ...offline, run: async () => { throw new Error('down'); }, model: 'm', onError: (e) => errors.push(e) }), '');
  assert.equal(errors.length, 1);
  assert.equal(await generateSuggestion({ userText: 'a', replyText: '' }, { ...offline, run, model: 'm' }), '', 'no reply, no call');
  assert.equal(await generateSuggestion({ userText: 'a', replyText: 'b' }, { ...offline, run, model: null }), '', 'no model, no call');
  assert.equal(seen.length, 1);
});

test('claim/cancel: a newer claim or a cancel aborts the older call; release only frees its own slot', () => {
  const a = claimSuggestion('t1');
  const b = claimSuggestion('t1');
  assert.equal(a.signal.aborted, true);
  assert.equal(b.signal.aborted, false);
  releaseSuggestion('t1', a);
  cancelSuggestion('t1');
  assert.equal(b.signal.aborted, true);
});

test('suggestionPrompt keeps the reply tail', () => {
  const p = suggestionPrompt('u', `${'x'.repeat(5000)}END`);
  assert.match(p, /END/);
});

test('judgeSuggestion keeps first-person answers and names the reason for every drop', () => {
  for (const t of ['I want orders only', "I'd start with orders", "I'll take orders", "I've checked it, start the run", 'Yes, plan it']) {
    assert.deepEqual(judgeSuggestion(t), { text: t, reason: null }, t);
  }
  for (const t of ["I'm not sure what you want next", "I can't help", 'I cannot help with that', "I don't know", 'Sorry, no idea', 'As an AI I cannot']) {
    assert.equal(judgeSuggestion(t).reason, 'refusal', t);
  }
  for (const t of ['NONE', 'none.', 'N/A', '']) assert.deepEqual(judgeSuggestion(t), { text: '', reason: 'none' }, t);
  assert.equal(judgeSuggestion(RAMBLE).reason, 'too-long');
});

test('judgeSuggestion keeps a one-sentence suggestion of up to 20 words whole and cuts a long one at a word', () => {
  for (const t of ['Which of those is best for a cold day, the museums or the baths?', 'Are the Vitosha cable car and Aleko lifts running on Sunday, and what time do they open?',
    'a b c d e f g h i j k l m n o p q r s t']) {
    assert.deepEqual(judgeSuggestion(t), { text: t, reason: null }, t);
  }
  const long = `${'extraordinarily, '.repeat(9)}end`;
  const j = judgeSuggestion(long);
  assert.equal(j.reason, null);
  assert.ok(j.text.length <= 120 && long.startsWith(j.text) && !/[\s,;:–—-]$/.test(j.text), j.text);
});

test('the prompt points the model at the reply\'s ending, with or without a question mark', async () => {
  const seen = [];
  const run = async (o) => { seen.push(o); return { text: 'Yes, plan it' }; };
  const opts = { ...offline, run, model: 'm' };
  const offer = "If you tell me what you're after, I can narrow it down. Or if you'd like me to try a web search, I can do that.";
  const ends = [offer, 'Shall I plan this version? It is small.', '你想让我继续吗？', 'Done. All good.'];
  const replies = [`Intro.\n\n${offer}`, `Done.\n\n${ends[1]}`, `好的。\n\n${ends[2]}`, ends[3]];
  for (const r of replies) await generateSuggestion({ userText: 'u', replyText: r }, opts);
  ends.forEach((e, i) => {
    assert.ok(seen[i].prompt.includes(`The reply ends with:\n${e}`), e);
    assert.match(seen[i].prompt, /accept the offer or pick an option/);
  });
  assert.match(seen[0].systemPrompt, /offering to do something/);
  assert.match(seen[0].systemPrompt, /accept the offer, or pick one of the options/);
  assert.match(seen[0].systemPrompt, /never output NONE then/);
  assert.match(seen[0].systemPrompt, /Otherwise, if no follow-up is clearly useful, output NONE/);
  assert.match(seen[0].systemPrompt, /2-8 words/);
});

test('the ending in the prompt comes from the redacted tail', () => {
  const p = suggestionPrompt('u', `${'x'.repeat(5000)}\n\nUse ghp_abcdefghijklmnopqrstuvwxyz0123456789 now?`);
  assert.doesNotMatch(p, /ghp_abcdefghij/);
  assert.match(p, /The reply ends with:\nUse ghp_<redacted> now\?/);
});

test('generateSuggestion reports one drop reason: none, refusal, too-long, timeout, failed; a cancel reports none', async () => {
  const drops = async (run, signal) => {
    const got = [];
    await generateSuggestion({ userText: 'u', replyText: 'r' }, { ...offline, run, model: 'm', signal, onDrop: (r) => got.push(r) });
    return got;
  };
  assert.deepEqual(await drops(async () => ({ text: 'NONE' })), ['none']);
  assert.deepEqual(await drops(async () => ({ text: "I can't help" })), ['refusal']);
  assert.deepEqual(await drops(async () => ({ text: RAMBLE })), ['too-long']);
  assert.deepEqual(await drops(async () => ({ text: 'Open a PR' })), []);
  assert.deepEqual(await drops(async () => { throw new Error('down'); }), ['failed']);
  // Why: AbortSignal.timeout does not keep Node running; the interval stands in for the agent process that does.
  const hang = (signal) => async () => new Promise((_, rej) => {
    const held = setInterval(() => {}, 60_000);
    signal.addEventListener('abort', () => { clearInterval(held); rej(signal.reason); });
  });
  const timeout = AbortSignal.timeout(1);
  assert.deepEqual(await drops(hang(timeout), timeout), ['timeout']);
  const ctl = new AbortController();
  const p = drops(hang(ctl.signal), ctl.signal);
  ctl.abort();
  assert.deepEqual(await p, []);
});
