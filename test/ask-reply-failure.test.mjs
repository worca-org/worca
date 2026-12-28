import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorNoticeBlock, lateShellWanted, diagnoseReplyFailure } from '../src/core/ask/reply-failure.mjs';

const addressFinding = { engine: 'claude', reason: 'address', state: 'network', variable: 'ANTHROPIC_BASE_URL', command: 'claude' };
const base = { message: 'connect failed', cliErrorText: null, errorClass: 'network', notInstalled: null, engine: 'claude', clean: (t) => t, max: 2000 };

test('errorNoticeBlock keeps an address finding\'s URL as ANTHROPIC_BASE_URL and shortens paths only with a finding', () => {
  const text = 'fetch https://user.example.test:8443/v1 failed at /Users/me/secret/dir/file.js';
  const withFinding = errorNoticeBlock({ ...base, message: text, cliFinding: addressFinding });
  assert.equal(withFinding.detail, 'fetch ANTHROPIC_BASE_URL failed at file.js');
  const without = errorNoticeBlock({ ...base, message: text, cliFinding: null });
  assert.equal(without.detail, text);
});

test('errorNoticeBlock setupEngine follows the finding\'s engine', () => {
  const finding = { engine: 'codex', reason: 'not-found', state: 'missing', command: 'codex' };
  const block = errorNoticeBlock({ ...base, errorClass: 'cli', cliFinding: finding });
  assert.deepEqual([block.claudeSetup, block.setupEngine], [true, 'codex']);
});

test('lateShellWanted is false for an errorClass, a finding, signed out or a timeout', () => {
  const ok = { shellCheck: true, engine: 'claude', mock: null, injected: () => null };
  assert.equal(lateShellWanted(ok), true);
  for (const bad of [{ errorClass: 'network' }, { cliFinding: addressFinding }, { signedOut: true }, { timedOut: true }]) {
    assert.equal(lateShellWanted({ ...ok, ...bad }), false, JSON.stringify(bad));
  }
});

test('diagnoseReplyFailure returns the cli finding from the start test, and probed false when checks are off', async () => {
  const finding = { engine: 'claude', reason: 'other', state: 'cli', command: 'claude' };
  const deps = { cliCheck: async () => finding, failedBecauseSignedOut: async () => false };
  const found = await diagnoseReplyFailure({ err: new Error('boom'), engine: 'claude', model: 'm', mock: null, relay: false, timedOut: false, deps });
  assert.deepEqual([found.cliFinding, found.errorClass, found.probed], [finding, 'cli', true]);
  const off = await diagnoseReplyFailure({ err: new Error('boom'), engine: 'claude', model: 'm', mock: true, relay: false, timedOut: false, deps });
  assert.deepEqual([off.cliFinding, off.probed], [null, false]);
});

test('the address check counts as a check a Stop can overtake: probed is true whether it finds the address or not', async () => {
  for (const found of [null, addressFinding]) {
    const err = Object.assign(new Error('boom'), { errorClass: 'network' });
    const deps = { checkAddress: async () => found, failedBecauseSignedOut: async () => false };
    const out = await diagnoseReplyFailure({ err, engine: 'claude', model: 'm', mock: false, relay: false, timedOut: false, deps });
    assert.equal(out.probed, true);
    assert.equal(out.cliFinding, found);
  }
});
