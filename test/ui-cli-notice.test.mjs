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

const marked = (name, otherSide = 'windows') => ({ name, otherSide });

test('paintCliNotice returns null, false or true', async () => {
  const { paintCliNotice } = await load();
  assert.equal(paintCliNotice('x', { storage: store() }), null);
  assert.equal(paintCliNotice([row('claude')], { storage: store(), notify: spy().notify }), false);
  const l2 = await load();
  assert.equal(l2.paintCliNotice([row('claude', cli())], { storage: store(), notify: spy().notify, runEngine: 'claude' }), true);
  const l3 = await load();
  const closed = store();
  closed.setItem('worca-cc.cliNoticeClosed', 'claude:var-no-file:WORCA_CLAUDE_BIN');
  assert.equal(l3.paintCliNotice([row('claude', cli())], { storage: closed, notify: spy().notify, runEngine: 'claude' }), false);
});

test('sideNoticeFor leaves out a project whose folder is gone', async () => {
  const { sideNoticeFor } = await load();
  assert.equal(sideNoticeFor([{ name: 'a', otherSide: 'windows', exists: false }]), null);
  const n = sideNoticeFor([{ name: 'live', otherSide: 'windows', exists: true }, { name: 'gone', otherSide: 'windows', exists: false }]);
  assert.match(n.detail, /live/);
  assert.doesNotMatch(n.detail, /gone/);
});

test('sideNoticeFor: texts both ways and the number only above 3', async () => {
  const { sideNoticeFor } = await load();
  const a = sideNoticeFor([marked('shop-api'), marked('shop-web'), { name: 'home' }]);
  assert.deepEqual([a.signature, a.title], ['side:wsl', 'Projects are on the Windows drive']);
  assert.equal(a.detail, 'Worca runs in WSL, where shop-api and shop-web open slower. Move them to a WSL folder, such as ~/src.');
  const w = sideNoticeFor([marked('x', 'wsl')]);
  assert.deepEqual([w.signature, w.title], ['side:windows', 'Projects are in WSL']);
  assert.match(sideNoticeFor(['a', 'b', 'c', 'd'].map((n) => marked(n))).detail, /where 4 projects open slower/);
  assert.equal(sideNoticeFor([{ name: 'a' }]), null);
  assert.equal(sideNoticeFor([marked('a')], { closed: 'side:wsl' }), null);
});

test('closing the projects notice keeps it closed at the next start; a clean start drops the key', async () => {
  const st = store();
  const first = await load();
  const s = spy();
  first.paintSideNotice([marked('a')], { storage: st, notify: s.notify });
  assert.equal(s.calls.length, 1);
  assert.deepEqual([s.calls[0].tone, s.calls[0].timeout, s.calls[0].subject], ['warn', 0, 'wsl-side']);
  page.document.querySelector('[data-subject="wsl-side"] .toast-x').click();
  assert.equal(st.getItem('worca-cc.sideNoticeClosed'), 'side:wsl');
  const next = await load();
  const s2 = spy();
  next.paintSideNotice([marked('a')], { storage: st, notify: s2.notify });
  assert.deepEqual(s2.calls, []);
  const clean = await load();
  clean.paintSideNotice([{ name: 'a' }], { storage: st, notify: s2.notify });
  assert.equal(st.has('worca-cc.sideNoticeClosed'), false);
});

test('clearSideNotice dismisses the toast and drops the key', async () => {
  const st = store();
  const m = await load();
  m.paintSideNotice([marked('a')], { storage: st });
  st.setItem('worca-cc.sideNoticeClosed', 'side:wsl');
  m.clearSideNotice({ storage: st });
  assert.equal(st.has('worca-cc.sideNoticeClosed'), false);
  assert.equal(page.document.querySelector('[data-subject="wsl-side"]'), null);
});

test('paintBootNotices: a painted CLI notice suppresses the projects notice; no finding paints it; bad lists paint nothing', async () => {
  const run = async (rows, projects) => {
    const m = await load();
    const s = spy();
    let asked = 0;
    await m.paintBootNotices(rows, { storage: store(), notify: s.notify, runEngine: 'claude', projects: () => { asked += 1; return projects(); } });
    return { subjects: s.calls.map((c) => c.subject), asked };
  };
  assert.deepEqual(await run([row('claude', cli())], async () => [marked('a')]), { subjects: ['cli-finding:claude'], asked: 0 });
  assert.deepEqual(await run([row('claude')], async () => [marked('a')]), { subjects: ['wsl-side'], asked: 1 });
  assert.deepEqual(await run('bad', async () => [marked('a')]), { subjects: [], asked: 0 });
  assert.deepEqual((await run([row('claude')], async () => { throw new Error('x'); })).subjects, []);
  assert.deepEqual((await run([row('claude')], async () => null)).subjects, []);
});

test('the projects notice has no link', async () => {
  const { sideNoticeFor, paintSideNotice } = await load();
  const link = /:\/\/|\]\(|<a|www\.|\.md|docs\//i;
  for (const side of ['windows', 'wsl']) {
    const n = sideNoticeFor([marked('a', side)]);
    assert.doesNotMatch(`${n.title} ${n.detail}`, link);
  }
  paintSideNotice([marked('a')], { storage: store(), notify });
  const el = page.document.querySelector('[data-subject="wsl-side"]');
  assert.ok(el);
  assert.equal(el.querySelector('a'), null);
});

test('the start notice for a variable-led other-side names the variable and says restart', async () => {
  const { cliNoticeFor } = await load();
  const hit = cliNoticeFor([row('claude', { engine: 'claude', state: 'cli', reason: 'other-side', worcaIn: 'wsl', variable: 'WORCA_CLAUDE_BIN', fix: 'restart' })], {});
  assert.match(hit.detail, /WORCA_CLAUDE_BIN leads to the Windows version/);
  assert.match(hit.detail, /Correct it, then restart Worca\./);
  assert.doesNotMatch(hit.detail, /Install/);
});
