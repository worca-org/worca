import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeSuggestion, judgeSuggestion, suggestionModel, suggestionPrompt, generateSuggestion,
  claimSuggestion, releaseSuggestion, cancelSuggestion, CODEX_SUGGESTION_MODEL,
} from '../src/core/ask/suggest.mjs';

const offline = { bin: '/nonexistent/claude-must-not-spawn', mock: false };

test('sanitizeSuggestion: one short line; labels, quotes, trailing dots and refusals go', () => {
  assert.equal(sanitizeSuggestion('Start the run.'), 'Start the run');
  assert.equal(sanitizeSuggestion('"Open a PR"\nextra'), 'Open a PR');
  assert.equal(sanitizeSuggestion('Suggestion: Show the failing test'), 'Show the failing test');
  assert.equal(sanitizeSuggestion('What failed in the last run?'), 'What failed in the last run?', 'a question to Ask is a valid next prompt');
  assert.equal(sanitizeSuggestion('NONE'), '');
  assert.equal(sanitizeSuggestion("I'm not sure what you want next"), '');
  assert.equal(sanitizeSuggestion('one two three four five six seven eight nine ten eleven twelve thirteen'), '');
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
  assert.equal(judgeSuggestion('one two three four five six seven eight nine ten eleven twelve thirteen').reason, 'too-long');
});

test('the prompt tells the model to answer a closing question or offer, not NONE', async () => {
  const seen = [];
  const run = async (o) => { seen.push(o); return { text: 'Yes, plan it' }; };
  const opts = { ...offline, run, model: 'm' };
  await generateSuggestion({ userText: 'u', replyText: 'Done.\n\nShall I plan this version? It is small.' }, opts);
  await generateSuggestion({ userText: 'u', replyText: 'Done. All good.' }, opts);
  assert.match(seen[0].systemPrompt, /ends with a question or an offer[\s\S]*never output NONE then/);
  assert.match(seen[0].systemPrompt, /Otherwise, if no follow-up is clearly useful, output NONE/);
  assert.match(seen[0].prompt, /ends with a question to the user: answer it/);
  assert.doesNotMatch(seen[1].prompt, /ends with a question/);
});

test('generateSuggestion reports one drop reason: none, refusal, too-long, timeout, failed; a cancel reports none', async () => {
  const drops = async (run, signal) => {
    const got = [];
    await generateSuggestion({ userText: 'u', replyText: 'r' }, { ...offline, run, model: 'm', signal, onDrop: (r) => got.push(r) });
    return got;
  };
  assert.deepEqual(await drops(async () => ({ text: 'NONE' })), ['none']);
  assert.deepEqual(await drops(async () => ({ text: "I can't help" })), ['refusal']);
  assert.deepEqual(await drops(async () => ({ text: 'a b c d e f g h i j k l m' })), ['too-long']);
  assert.deepEqual(await drops(async () => ({ text: 'Open a PR' })), []);
  assert.deepEqual(await drops(async () => { throw new Error('down'); }), ['failed']);
  const hang = (signal) => async () => new Promise((_, rej) => signal.addEventListener('abort', () => rej(signal.reason)));
  const timeout = AbortSignal.timeout(1);
  assert.deepEqual(await drops(hang(timeout), timeout), ['timeout']);
  const ctl = new AbortController();
  const p = drops(hang(ctl.signal), ctl.signal);
  ctl.abort();
  assert.deepEqual(await p, []);
});
