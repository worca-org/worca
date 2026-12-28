import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { clockTime } from '../src/shared/format.mjs';
import { renderRecoveryCard, recoveryTitle } from '../ui/public/ask/recovery-card.mjs';

const doc = new JSDOM('<!doctype html><body></body>').window.document;
const flush = () => new Promise((r) => setTimeout(r, 0));
const recovery = (options) => ({ id: 'r1', kind: 'recovery', recovery: { cls: 'auth', message: 'token expired', options } });

test('recoveryTitle: the step label names what failed, else a plain title', () => {
  assert.equal(recoveryTitle('Build'), 'Build failed');
  assert.equal(recoveryTitle(''), 'A step failed');
  assert.equal(recoveryTitle(), 'A step failed');
});

function mount(render, pq, submit = async () => true) {
  const parent = doc.createElement('div');
  const panel = doc.createElement('div');
  panel.className = 'qpanel';
  parent.appendChild(panel);
  doc.body.appendChild(parent);
  const posts = [];
  const parentClicks = [];
  parent.addEventListener('click', () => parentClicks.push(1));
  render(panel, pq, { doc, title: 'Review needs a decision', chip: 'Gate', wireCopy: ' on A → B (w1)', tagLevel: (el, l) => { el.dataset.minLevel = l; },
    submit: (p) => { posts.push(p); return submit(p); } });
  return { panel, posts, parentClicks, $: (s) => panel.querySelector(s), $$: (s) => [...panel.querySelectorAll(s)] };
}

test('the recovery card shows Abort when the options name abort, else Pause — never both', async () => {
  const a = mount(renderRecoveryCard, recovery([{ id: 'retry' }, { id: 'abort' }]));
  assert.deepEqual(a.$$('.qpanel-foot button').map((b) => b.textContent), ['Abort', 'Retry']);
  assert.equal(a.$('.recovery-pause'), null);
  assert.match(a.$('.issue-detail').textContent, /token expired/);
  a.$('.recovery-abort').click();
  await flush();
  assert.deepEqual(a.posts, [{ decision: 'abort' }]);
  assert.equal(a.parentClicks.length, 0);

  const p = mount(renderRecoveryCard, recovery([{ id: 'retry' }, { id: 'pause' }]));
  assert.deepEqual(p.$$('.qpanel-foot button').map((b) => b.textContent), ['Pause', 'Retry']);
  assert.equal(p.$('.recovery-abort'), null);
  p.$('.recovery-pause').click();
  await flush();
  p.$('.recovery-retry').click();
  await flush();
  assert.deepEqual(p.posts, [{ decision: 'pause' }, { decision: 'retry' }]);

  const old = mount(renderRecoveryCard, recovery(undefined));
  assert.deepEqual(old.$$('.qpanel-foot button').map((b) => b.textContent), ['Pause', 'Retry']);
});

test('the recovery card keeps the network note', () => {
  const pq = recovery([{ id: 'retry' }, { id: 'pause' }]);
  const until = Date.now() + 26 * 3_600_000;
  pq.recovery.network = { host: 'api.example.com', until };
  const { $ } = mount(renderRecoveryCard, pq);
  assert.match($('.recovery-network').textContent, /api\.example\.com is unreachable/);
  assert.ok($('.recovery-network').textContent.includes(`(until ${clockTime(until, { now: Date.now() })})`), 'an end on another day names the day');
});

const finding = (extra) => ({ engine: 'claude', state: 'cli', reason: 'var-no-file', variable: 'WORCA_CLAUDE_BIN', fix: 'restart', ...extra });
const withFinding = (f, options, extra = {}) => ({ id: 'r1', kind: 'recovery', recovery: { cls: 'cli', message: 'x', options, finding: f, ...extra } });
const ADDR = { engine: 'claude', state: 'network', reason: 'address', variable: 'ANTHROPIC_BASE_URL' };
const buttons = (m) => m.$$('.qpanel-foot button').map((b) => b.textContent);

test('a CLI finding that needs a restart: title, grey cause, bold fix, Pause only', () => {
  const m = mount(renderRecoveryCard, withFinding(finding(), [{ id: 'pause' }]));
  assert.match(m.panel.textContent, /^Claude Code can't run/);
  assert.equal(m.$('.finding-cause code').textContent, 'WORCA_CLAUDE_BIN');
  assert.equal(m.$('.finding-fix').textContent, 'Correct the path, then restart Worca.');
  assert.deepEqual(buttons(m), ['Pause']);
  assert.equal(m.$('.gate-intro'), null);
  assert.equal(m.$('.issue-detail'), null);
  assert.doesNotMatch(m.panel.textContent, /could not reach the model/);
});

test('not found offers Retry beside Pause', () => {
  const nf = { engine: 'claude', state: 'missing', reason: 'not-found' };
  assert.deepEqual(buttons(mount(renderRecoveryCard, withFinding(nf, [{ id: 'retry' }, { id: 'pause' }]))), ['Pause', 'Retry']);
});

test('Retry follows the options on a card without a finding', () => {
  assert.deepEqual(buttons(mount(renderRecoveryCard, recovery([{ id: 'pause' }]))), ['Pause']);
  assert.deepEqual(buttons(mount(renderRecoveryCard, recovery(undefined))), ['Pause', 'Retry']);
});

test('address while waiting: VPN fix, retries by itself, grey wrong-address line, Pause and Retry', () => {
  const pq = withFinding(ADDR, [{ id: 'retry' }, { id: 'pause' }], { network: { host: 'ANTHROPIC_BASE_URL', until: Date.now() + 60000 } });
  const m = mount(renderRecoveryCard, pq);
  assert.match(m.panel.textContent, /^Claude Code can't connect/);
  assert.equal(m.$('.finding-cause').textContent, "The address in ANTHROPIC_BASE_URL didn't answer.");
  assert.match(m.$('.finding-fix').textContent, /^Check your VPN\. Worca retries by itself when it answers \(until .+\)\.$/);
  assert.equal(m.$('.finding-hint').textContent, 'Wrong address? Pause, correct it, then restart Worca.');
  assert.deepEqual(buttons(m), ['Pause', 'Retry']);
  assert.equal(m.$('.recovery-network'), null);
});

test('address after its deadline promises no retry by itself', () => {
  const pq = withFinding(ADDR, [{ id: 'retry' }, { id: 'pause' }], { network: { host: 'ANTHROPIC_BASE_URL', until: Date.now() - 60000 } });
  const m = mount(renderRecoveryCard, pq);
  assert.doesNotMatch(m.$('.finding-fix').textContent, /by itself/);
  assert.equal(m.$('.finding-hint'), null);
});

test('an address from the settings file names the file, not a restart', () => {
  const pq = withFinding({ ...ADDR, file: '~/.claude/settings.json' }, [{ id: 'retry' }, { id: 'pause' }], { network: { host: 'x', until: Date.now() + 60000 } });
  const hint = mount(renderRecoveryCard, pq).$('.finding-hint');
  assert.match(hint.textContent, /settings\.json.*then Retry/);
  assert.doesNotMatch(hint.textContent, /restart/);
});

test('a finding card never reads the raw message', () => {
  const pq = withFinding(finding(), [{ id: 'pause' }], { message: 'spawn /secret/place ENOENT' });
  assert.doesNotMatch(mount(renderRecoveryCard, pq).panel.textContent, /secret/);
});

test('recoveryTitle uses the finding when there is one', () => {
  assert.equal(recoveryTitle('Build', { finding: finding() }), "Claude Code can't run");
  assert.equal(recoveryTitle('Build', {}), 'Build failed');
});
