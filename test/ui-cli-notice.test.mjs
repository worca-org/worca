import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage } from './helpers/fake-host.mjs';
import { notify } from '../ui/public/feedback.mjs';

const page = usePage({ beforeEach, afterEach });
let n = 0;
const load = () => import(`../ui/public/cli-notice.mjs?t=${++n}`);
const store = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, has: (k) => m.has(k) };
};
const row = (name, finding, extra = {}) => ({ name, label: name === 'claude' ? 'Claude Code' : name === 'copilot' ? 'GitHub Copilot CLI' : name, ready: !finding, finding: finding || undefined, command: name, inUse: true, ...extra });
const cli = (engine = 'claude', extra = {}) => ({ engine, state: 'cli', reason: 'var-no-file', variable: 'WORCA_CLAUDE_BIN', fix: 'restart', ...extra });
const missing = (engine) => ({ engine, state: 'missing', reason: 'not-found' });
const spy = () => { const calls = []; return { calls, notify: (a) => { calls.push(a); return notify(a); } }; };

test('rows without a finding, or unused missing CLIs as the server really sends them, paint nothing', async () => {
  const { paintCliNotice } = await load();
  const s = spy();
  paintCliNotice([row('claude'), row('codex', missing('codex'), { inUse: false }), row('copilot', missing('copilot'), { inUse: false }), row('goose', missing('goose'), { inUse: false })],
    { storage: store(), notify: s.notify });
  assert.deepEqual(s.calls, []);
});

test('one notice, for the worst in-use CLI: Claude Code can\'t run beats a missing Copilot; it stays until closed and has no action', async () => {
  const { paintCliNotice, cliNoticeFor } = await load();
  const rows = [row('claude', cli()), row('copilot', missing('copilot'))];
  assert.equal(cliNoticeFor(rows, { runEngine: 'claude' }).engine, 'claude');
  const s = spy();
  paintCliNotice(rows, { storage: store(), notify: s.notify, runEngine: 'claude' });
  assert.equal(s.calls.length, 1);
  const [call] = s.calls;
  assert.deepEqual([call.tone, call.title, call.timeout, call.key, call.subject, call.action], ['err', "Claude Code can't run", 0, 'cli-finding', 'cli-finding:claude', undefined]);
  assert.equal(call.detail, "WORCA_CLAUDE_BIN leads to a file that doesn't exist. Correct the path, then restart Worca.");
  assert.doesNotMatch(call.detail, /`/);
});

test('a missing Copilot in use is named with the row\'s label', async () => {
  const { cliNoticeFor } = await load();
  assert.equal(cliNoticeFor([row('claude'), row('copilot', missing('copilot'))], { chatEngine: 'copilot' }).title, "GitHub Copilot CLI wasn't found");
});

test('X stores the signature: a second start with the same rows shows nothing, a changed reason shows again', async () => {
  const st = store();
  const rows = [row('claude', cli())];
  const first = await load();
  const s1 = spy();
  first.paintCliNotice(rows, { storage: st, notify: s1.notify });
  page.document.querySelector('.toast-x').click();
  assert.equal(st.getItem('worca-cc.cliNoticeClosed'), 'claude:var-no-file:WORCA_CLAUDE_BIN');
  const second = await load();
  const s2 = spy();
  second.paintCliNotice(rows, { storage: st, notify: s2.notify });
  assert.deepEqual(s2.calls, []);
  const third = await load();
  const s3 = spy();
  third.paintCliNotice([row('claude', cli('claude', { reason: 'wrong-program' }))], { storage: st, notify: s3.notify });
  assert.equal(s3.calls.length, 1);
});

test('it runs once per page start, and a start with no finding drops the closed key', async () => {
  const st = store();
  st.setItem('worca-cc.cliNoticeClosed', 'claude:var-no-file:WORCA_CLAUDE_BIN');
  const { paintCliNotice } = await load();
  const s = spy();
  paintCliNotice([row('claude')], { storage: st, notify: s.notify });
  assert.equal(st.has('worca-cc.cliNoticeClosed'), false);
  paintCliNotice([row('claude', cli())], { storage: st, notify: s.notify });
  assert.deepEqual(s.calls, []);
});

test('clearCliNotice closes the notice without storing a signature; another engine\'s notice stays', async () => {
  const st = store();
  const { paintCliNotice, clearCliNotice } = await load();
  paintCliNotice([row('claude', cli())], { storage: st });
  assert.equal(page.document.querySelectorAll('.toast').length, 1);
  st.setItem('worca-cc.cliNoticeClosed', 'claude:var-no-file:WORCA_CLAUDE_BIN');
  clearCliNotice('codex', { storage: st });
  assert.equal(page.document.querySelectorAll('.toast').length, 1);
  assert.equal(st.has('worca-cc.cliNoticeClosed'), true);
  clearCliNotice('claude', { storage: st });
  assert.equal(page.document.querySelectorAll('.toast').length, 0);
  assert.equal(st.has('worca-cc.cliNoticeClosed'), false);
});

test('the detail holds the variable name and never a value planted in the row', async () => {
  const { cliNoticeFor } = await load();
  const hit = cliNoticeFor([row('claude', cli('claude', { path: '/secret/dir/claude', value: '/secret/dir/claude' }))], {});
  assert.doesNotMatch(`${hit.title} ${hit.detail}`, /secret/);
  assert.match(hit.detail, /WORCA_CLAUDE_BIN/);
});

test('a failed fetch keeps a closed notice closed and uses up nothing', async () => {
  const st = store();
  const rows = [row('claude', cli())];
  st.setItem('worca-cc.cliNoticeClosed', 'claude:var-no-file:WORCA_CLAUDE_BIN');
  const failed = await load();
  const s1 = spy();
  failed.paintCliNotice(null, { storage: st, notify: s1.notify });
  assert.deepEqual(s1.calls, []);
  assert.equal(st.getItem('worca-cc.cliNoticeClosed'), 'claude:var-no-file:WORCA_CLAUDE_BIN');
  failed.paintCliNotice(rows, { storage: st, notify: s1.notify });
  assert.deepEqual(s1.calls, []);
  const fresh = await load();
  const s2 = spy();
  fresh.paintCliNotice(rows, { storage: st, notify: s2.notify });
  assert.deepEqual(s2.calls, []);
});
