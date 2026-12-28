import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, DETECT } from './helpers/setup-guide-rig.mjs';

const row = (name, label, finding) => ({ name, label, ready: false, line: 'x', cause: finding.state, finding, command: name, inUse: true });
const detect = (rows) => ({ checks: [
  ...DETECT.checks.filter((c) => c.id !== 'claude'),
  { id: 'claude', label: 'claude', state: 'ok', line: 'claude line', facts: { installed: true, auth: 'signed-in' } },
  { id: 'harnesses', label: 'harnesses', state: 'warn', line: 'x', facts: { engines: rows } },
] });
const CLI = { engine: 'claude', state: 'cli', reason: 'var-no-file', variable: 'WORCA_CLAUDE_BIN', fix: 'restart' };

test('the Welcome step draws an engine look card with a state word, the cause with code and a strong fix; only a fix without a restart gets Check again', async () => {
  const h = await open({ detect: detect([row('claude', 'Claude Code', CLI), row('codex', 'OpenAI Codex', { engine: 'codex', state: 'missing', reason: 'not-found' })]) });
  const cards = h.$$('.sg-body .sg-look-card');
  assert.deepEqual(cards.map((c) => c.dataset.key).slice(0, 2), ['harness.claude', 'harness.codex']);
  const [claude, codex] = cards;
  assert.equal(claude.querySelector('.mdl-st.fail').textContent, "Can't run");
  assert.equal(claude.querySelector('.badge.amber'), null);
  assert.equal(claude.querySelector('.sg-look-body code').textContent, 'WORCA_CLAUDE_BIN');
  assert.equal(claude.querySelector('.sg-look-body strong').textContent, 'Correct the path, then restart Worca.');
  assert.equal(claude.querySelector('button.sg-look-act'), null);
  assert.equal(codex.querySelector('.mdl-st.fail').textContent, 'Not found');
  assert.equal(codex.querySelector('button.sg-look-act').textContent, 'Check again');
  assert.equal(h.$$('.sg-body .sg-found-name').some((n) => /Claude Code/.test(n.textContent)), false, 'not in Found on this machine');
});

test('a wsl warn shows the Projects row with an amber state word, a bold fix and Check again', async () => {
  const wsl = { id: 'wsl', label: 'Windows and WSL', state: 'warn', line: 'x', facts: { worcaIn: 'wsl', projects: ['shop-api', 'shop-web'] } };
  const h = await open({ detect: { checks: [...DETECT.checks, wsl] } });
  const card = h.$('.sg-body .sg-look-card[data-key="wsl"]');
  assert.equal(card.querySelector('.mdl-st.need').textContent, 'On the Windows drive');
  assert.equal(card.querySelector('.badge'), null);
  assert.match(card.querySelector('.sg-look-body').textContent, /shop-api and shop-web open slower/);
  assert.equal(card.querySelector('.sg-look-body strong code').textContent, '~/src');
  assert.equal(card.querySelector('button.sg-look-act').textContent, 'Check again');
});
