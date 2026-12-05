// test/ui-pr-auto-view.test.mjs — ui/public/pr-auto-view.mjs: the New run form's PR fields (only a changed value is sent),
// the read-only fact on a run's page, the Workspace page's setting and the Schedules row text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { prFormState, prBodyOf, renderRunPrFact, mountWorkspacePrSetting, createRunPrFields, paintRunPrAuto, prRowText, knownPrExempt } from '../ui/public/pr-auto-view.mjs';
import * as PR_AUTO from '../src/shared/pr-auto.mjs';

// The server still answers `slices` until plan 08, 08-8b; the form reads `open` only.
const PROJECT = { pr: { scope: 'project', open: { value: 'draft', source: 'project' }, slices: { value: 'each', source: 'default' } } };
const WORKSPACE = { pr: { scope: 'workspace', open: { value: 'none', source: 'team' }, slices: null } };
const tick = () => new Promise((r) => setTimeout(r, 0));
const dom = (html = '') => new JSDOM(`<!doctype html><body>${html}</body>`).window;

test('prFormState: a preset value has source run; the form has no slices (08-7b)', () => {
  assert.deepEqual(prFormState(PROJECT), { open: { value: 'draft', source: 'project' } });
  assert.deepEqual(prFormState(PROJECT, { open: 'ready', slices: 'one' }), { open: { value: 'ready', source: 'run' } });
  assert.deepEqual(prFormState(WORKSPACE, { open: 'ready' }), { open: { value: 'ready', source: 'run' } });
  assert.deepEqual(prFormState(null), { open: { value: 'none', source: 'default' } });
});

test('prBodyOf sends only a changed open, never slices', () => {
  assert.equal(prBodyOf({ open: 'draft' }, PROJECT), undefined);
  assert.deepEqual(prBodyOf({ open: 'ready' }, PROJECT), { open: 'ready' });
  assert.equal(prBodyOf({ open: 'draft', slices: 'one' }, PROJECT), undefined, '08-7b: slices is never sent');
  assert.equal(prBodyOf({ open: 'ready' }, null), undefined, 'no defaults read: nothing is sent');
});

const flat = (n) => (n.nodeType === 3 ? n.data : [...n.childNodes].map(flat).join(n.tagName === 'A' || n.tagName === 'SPAN' ? '' : ' '));
const text = (el) => flat(el).replace(/\s+/g, ' ').trim();

test('renderRunPrFact: normal / exempt / outcomes; a stored Shaper slice reads its own value and outcome', () => {
  const w = dom();
  const fact = (pa) => renderRunPrFact(w.document, pa);
  const normal = fact({ open: 'draft', slices: 'each', source: { open: 'project' }, scope: 'project' });
  assert.equal(normal.className, 'hd-pr-auto');
  assert.equal(text(normal), 'Create a draft PR · Project setting', 'a normal run has no slices part');
  assert.equal(normal.querySelector('input,select,button'), null, 'read-only: no control');
  // 08-7b: a slice's feature facts are not read any more: no slices part, no feature source, no feature outcome.
  const slice = fact({ open: 'draft', slices: 'one', source: { open: 'team' }, feature: { id: 'f1', source: { open: 'team' }, outcome: { status: 'opened', urls: ['https://github.com/o/r/pull/9'] } }, outcome: { status: 'waiting' } });
  assert.equal(text(slice), 'Create a draft PR · Team default');
  const done = fact({ open: 'draft', source: { open: 'project' }, outcome: { status: 'opened', urls: ['https://github.com/o/r/pull/9'] } });
  assert.match(text(done), /Opened: https:\/\/github\.com\/o\/r\/pull\/9$/);
  assert.equal(done.querySelector('a').getAttribute('href'), 'https://github.com/o/r/pull/9');
  assert.equal(done.querySelector('a').rel, 'noopener noreferrer');
  assert.equal(text(fact({ open: 'none', exempt: 'automation', source: { open: 'default' } })), "The Git automation opens this run's PR");
  const skipped = fact({ open: 'ready', slices: null, source: { open: 'run' }, outcome: { status: 'skipped', reason: 'the run ended with status error' } });
  assert.equal(text(skipped), 'Create a PR ready for review · This run Not opened: the run ended with status error');
  assert.equal(text(fact({ open: 'none', slices: null, source: { open: 'default' }, outcome: { status: 'skipped', reason: 'x' } })), "Don't create a PR · Worca default", 'a none setting has no outcome line');
  assert.equal(text(fact(null)), '');
});

// ---- A stored outcome keeps its old reason; only the display says it in the new words (R-arch-6) ----
const OLD_REASON = 'small runs ship a PR per run';

test('a member\'s PR fact reads From the run sequence', () => {
  const w = dom();
  const seq = { id: 'seq_0123456789ab', title: 'Team accounts', position: 2, total: 4 };
  const waiting = renderRunPrFact(w.document, { open: 'draft', slices: null, source: { open: 'sequence' }, readOnly: true, sequence: seq,
    outcome: { status: 'waiting', final: false, reason: PR_AUTO.PR_SEQUENCE_WAITING } });
  assert.equal(PR_AUTO.prSourceText('sequence'), 'From the run sequence');
  assert.equal(text(waiting), `Create a draft PR · From the run sequence ${PR_AUTO.PR_SEQUENCE_WAITING}`);
  assert.equal(waiting.querySelector('.hd-pr-auto-outcome').className, 'hd-pr-auto-outcome waiting');
  // 08-7b: a stored Shaper slice's waiting outcome is no run sequence's: it shows no waiting line.
  const slice = renderRunPrFact(w.document, { open: 'draft', slices: 'one', source: { open: 'team' }, feature: { id: 'f1', source: { open: 'team' } }, outcome: { status: 'waiting' } });
  assert.equal(text(slice), 'Create a draft PR · Team default');
  assert.equal(slice.querySelector('.hd-pr-auto-outcome'), null);
  const opened = renderRunPrFact(w.document, { open: 'ready', source: { open: 'sequence' }, sequence: seq, outcome: { status: 'opened', final: true, urls: ['https://github.com/o/r/pull/9'] } });
  assert.equal(text(opened), 'Create a PR ready for review · From the run sequence Opened: https://github.com/o/r/pull/9');
});

test('a stored skipped outcome keeps its stored reason (08-7b; the old Shaper\'s flag left in 08-12a), and the record is not rewritten', () => {
  const flagged = dom();
  for (const status of ['skipped', 'failed', 'blocked']) {
    const prAuto = { open: 'ready', slices: 'each', source: { open: 'run' }, outcome: { status, reason: OLD_REASON, final: true } };
    const stored = Object.freeze(structuredClone(prAuto));
    assert.equal(renderRunPrFact(flagged.document, prAuto).querySelector('.hd-pr-auto-outcome').textContent, `Not opened: ${OLD_REASON}`, status);
    assert.deepEqual(prAuto, stored, 'the record is not rewritten');
  }
});

test('paintRunPrAuto fills the fact row, hides it for a run from before v86, and drops an answer for another run', async () => {
  const w = dom('<div class="rd-kv-row" hidden><dt>Pull request</dt><dd class="rd-kv-v"></dd></div>');
  const row = w.document.querySelector('.rd-kv-row');
  let calls = 0;
  const fetchFn = async () => { calls++; return { ok: true, json: async () => ({ prAuto: { open: 'draft', slices: null, source: { open: 'project' }, outcome: { status: 'opened', urls: ['u'] } } }) }; };
  await paintRunPrAuto(row, 'abcd0001', 'done', () => true, { fetchFn });
  assert.equal(row.hidden, false);
  assert.match(text(row.querySelector('.hd-pr-auto')), /^Create a draft PR · Project setting Opened: u$/);
  await paintRunPrAuto(row, 'abcd0001', 'done', () => true, { fetchFn });
  assert.equal(calls, 1, 'a terminal answer is kept');
  const stale = dom('<div class="rd-kv-row" hidden><dd class="rd-kv-v"></dd></div>').document.querySelector('.rd-kv-row');
  await paintRunPrAuto(stale, 'abcd0002', 'done', () => false, { fetchFn });
  assert.equal(stale.hidden, true, 'isCurrent() was false after the await');
  const old = dom('<div class="rd-kv-row"><dd class="rd-kv-v">x</dd></div>').document.querySelector('.rd-kv-row');
  await paintRunPrAuto(old, 'abcd0003', 'done', () => true, { fetchFn: async () => ({ ok: true, json: async () => ({ prAuto: null }) }) });
  assert.equal(old.hidden, true);
});

test('knownPrExempt: a fetched exempt answer is known for the run whatever its status', async () => {
  const w = dom('<div class="rd-kv-row" hidden><dd class="rd-kv-v"></dd></div>');
  const row = w.document.querySelector('.rd-kv-row');
  assert.equal(knownPrExempt('ver00001'), null);
  const fetchFn = async () => ({ ok: true, json: async () => ({ prAuto: { exempt: 'verify' } }) });
  await paintRunPrAuto(row, 'ver00001', 'running', () => true, { fetchFn });
  assert.equal(knownPrExempt('ver00001'), 'verify');
  assert.equal(knownPrExempt('ver0000'), null, 'another id never matches by prefix');
  assert.equal(knownPrExempt('abcd0001'), null, 'an answer without an exemption');
});

test('paintRunPrAuto: a waiting sequence member is asked again after RECHECK_MS and shows its PR once it is set', async () => {
  const w = dom('<div class="rd-kv-row" hidden><dd class="rd-kv-v"></dd></div>');
  const row = w.document.querySelector('.rd-kv-row');
  const seq = { id: 'seq_0123456789ab', title: 'Team accounts', position: 2, total: 4 };
  const waiting = { open: 'draft', source: { open: 'sequence' }, sequence: seq, outcome: { status: 'waiting', final: false } };
  const opened = { ...waiting, outcome: { status: 'opened', final: true, urls: ['https://github.com/o/r/pull/9'] } };
  let answer = waiting; let calls = 0; let clock = 1000;
  const opts = { fetchFn: async () => { calls++; return { ok: true, json: async () => ({ prAuto: answer }) }; }, now: () => clock };
  await paintRunPrAuto(row, 'abcd0010', 'done', () => true, opts);
  assert.ok(text(row).endsWith(PR_AUTO.PR_SEQUENCE_WAITING));
  clock += 1000;
  await paintRunPrAuto(row, 'abcd0010', 'done', () => true, opts);
  assert.equal(calls, 1, 'inside RECHECK_MS the answer is reused');
  answer = opened; clock += 5000;
  await paintRunPrAuto(row, 'abcd0010', 'done', () => true, opts);
  assert.equal(calls, 2);
  assert.match(text(row), /Opened: https:\/\/github\.com\/o\/r\/pull\/9$/);
  clock += 60000;
  await paintRunPrAuto(row, 'abcd0010', 'done', () => true, opts);
  assert.equal(calls, 2, 'the opened outcome is terminal');
  // 08-7b: a stored Shaper slice's feature outcome is not read: its own waiting outcome is asked again.
  answer = { open: 'draft', slices: 'one', source: { open: 'team' }, feature: { id: 'f1', outcome: { status: 'opened', urls: ['u'] } }, outcome: { status: 'waiting', final: true } };
  await paintRunPrAuto(row, 'abcd0011', 'done', () => true, opts);
  clock += 5000;
  await paintRunPrAuto(row, 'abcd0011', 'done', () => true, opts);
  assert.equal(calls, 4, 'not terminal');
});

test('paintRunPrAuto: another run\'s line is cleared while a failed fetch is pending', async () => {
  const w = dom('<div class="rd-kv-row"><dd class="rd-kv-v"></dd></div>');
  const row = w.document.querySelector('.rd-kv-row');
  const pa = { open: 'draft', slices: null, source: { open: 'project' }, outcome: { status: 'opened', urls: ['u'], final: true } };
  await paintRunPrAuto(row, 'abcd0020', 'done', () => true, { fetchFn: async () => ({ ok: true, json: async () => ({ prAuto: pa }) }) });
  assert.equal(row.hidden, false);
  await paintRunPrAuto(row, 'abcd0021', 'done', () => true, { fetchFn: async () => ({ ok: false }) });
  assert.equal(row.hidden, true);
  assert.equal(row.querySelector('.rd-kv-v').childNodes.length, 0);
});

test('mountWorkspacePrSetting: shows the source; PATCH and clear', async () => {
  const w = dom('<section id="h"></section>');
  const host = w.document.getElementById('h');
  const calls = [];
  let own = {};
  const view = () => ({ own, effective: { 'pr.open': own['pr.open'] ? { value: own['pr.open'], source: 'workspace' } : { value: 'draft', source: 'team' } }, team: { 'pr.open': 'draft' } });
  const fetchFn = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
    if (opts.method === 'PATCH') {
      const b = JSON.parse(opts.body);
      if (b['pr.open'] === 'bogus') return { ok: false, status: 400, json: async () => ({ error: 'pr.open must be one of none | draft | ready' }) };
      if (b['pr.open']) own = { 'pr.open': b['pr.open'] }; else own = {};
    }
    return { ok: true, status: 200, json: async () => view() };
  };
  await mountWorkspacePrSetting(host, { workspaceId: 'wks-a-00000001', fetchFn });
  assert.equal(calls[0].url, '/api/workspaces/wks-a-00000001/settings');
  assert.equal(text(host.querySelector('.hint')), 'Now: Create a draft PR (Team default)');
  const select = host.querySelector('select');
  assert.deepEqual([...select.options].map((o) => [o.value, o.textContent]), [['', 'Use team policy / Worca default'], ['none', "Don't create a PR"], ['draft', 'Create a draft PR'], ['ready', 'Create a PR ready for review']]);
  assert.equal(select.value, '');
  select.value = 'ready';
  host.querySelector('button').click();
  await tick(); await tick();
  assert.deepEqual(calls.at(-1), { url: '/api/workspaces/wks-a-00000001/settings', method: 'PATCH', body: { 'pr.open': 'ready' } });
  assert.equal(text(host.querySelector('.hint')), 'Now: Create a PR ready for review (Workspace setting)');
  assert.equal(host.querySelector('select').value, 'ready');
  host.querySelector('select').value = '';
  host.querySelector('button').click();
  await tick(); await tick();
  assert.deepEqual(calls.at(-1).body, { 'pr.open': null }, 'the empty choice clears it');
  assert.equal(text(host.querySelector('.hint')), 'Now: Create a draft PR (Team default)');
});

test('mountWorkspacePrSetting: a refusal is a card alert and keeps the pick', async () => {
  const w = dom('<section id="h"></section>');
  const host = w.document.getElementById('h');
  const fetchFn = async (url, opts = {}) => (opts.method === 'PATCH'
    ? { ok: false, status: 400, json: async () => ({ error: 'pr.open must be one of none | draft | ready' }) }
    : { ok: true, status: 200, json: async () => ({ own: {}, effective: { 'pr.open': { value: 'none', source: 'default' } }, team: { 'pr.open': null } }) });
  await mountWorkspacePrSetting(host, { workspaceId: 'wks-a-00000001', fetchFn });
  host.querySelector('select').value = 'draft';
  host.querySelector('button').click();
  await tick(); await tick();
  assert.match(text(host.querySelector('.card-alert')), /Not saved.*pr\.open must be one of none \| draft \| ready/);
  assert.equal(host.querySelector('select').value, 'draft');
});

const FORM = '<div id="pr-open-row" hidden><select id="prOpen"></select><small id="prOpenSource"></small></div>';

test('createRunPrFields: prefilled from the scope with its source; only a change is sent', async () => {
  const w = dom(FORM);
  const d = w.document;
  let target = { kind: 'project', projectDir: '/p', workspaceId: '' };
  const urls = [];
  const fetchFn = async (url) => { urls.push(url); return { ok: true, json: async () => (url.includes('workspaceId') ? WORKSPACE : PROJECT) }; };
  let changed = 0;
  const f = createRunPrFields({ doc: d, getTarget: () => target, fetchFn, onChange: () => { changed++; } });
  await f.refresh();
  assert.equal(urls[0], '/api/run-defaults?projectDir=%2Fp');
  assert.deepEqual([d.getElementById('prOpen').value, d.getElementById('prOpenSource').textContent], ['draft', 'Project setting']);
  assert.equal(d.getElementById('pr-open-row').hidden, false);
  assert.equal(f.body(), undefined, 'untouched: nothing is sent');
  const open = d.getElementById('prOpen');
  open.value = 'ready';
  open.dispatchEvent(new w.Event('change'));
  assert.equal(changed, 1);
  assert.equal(d.getElementById('prOpenSource').textContent, 'This run only');
  assert.deepEqual(f.body(), { open: 'ready' });
  open.value = 'draft';
  open.dispatchEvent(new w.Event('change'));
  assert.equal(d.getElementById('prOpenSource').textContent, 'Project setting', 'back to the setting: nothing is sent');
  assert.equal(f.body(), undefined);
  target = { kind: 'workspace', projectDir: '', workspaceId: 'wks-a-00000001' };
  await f.refresh();
  assert.equal(urls[1], '/api/run-defaults?workspaceId=wks-a-00000001');
  assert.deepEqual([d.getElementById('prOpen').value, d.getElementById('prOpenSource').textContent], ['none', 'Team default'], 'a new target drops the old picks');
  assert.equal(f.body(), undefined);
  target = { kind: 'none', projectDir: '', workspaceId: '' };
  await f.refresh();
  assert.equal(d.getElementById('pr-open-row').hidden, true);
  assert.equal(f.body(), undefined);
});

test('createRunPrFields: a preset lays its values over the scope (source run) and they are sent; leaving it restores the scope', async () => {
  const w = dom(FORM);
  const d = w.document;
  const f = createRunPrFields({ doc: d, getTarget: () => ({ kind: 'project', projectDir: '/p', workspaceId: '' }), fetchFn: async () => ({ ok: true, json: async () => PROJECT }) });
  f.apply({ open: 'ready', slices: 'one' });
  await f.refresh();
  assert.deepEqual([d.getElementById('prOpen').value, d.getElementById('prOpenSource').textContent], ['ready', 'This run']);
  assert.deepEqual(f.body(), { open: 'ready' }, '08-7b: never slices');
  f.apply(null);
  assert.deepEqual([d.getElementById('prOpen').value, f.body()], ['draft', undefined]);
});

test('createRunPrFields: a stale answer is dropped; a failed read hides the fields and sends nothing', async () => {
  const w = dom(FORM);
  const d = w.document;
  let release;
  const slow = new Promise((r) => { release = r; });
  let n = 0;
  const fetchFn = async () => { n++; if (n === 1) await slow; return n === 1 ? { ok: true, json: async () => PROJECT } : { ok: false, json: async () => null }; };
  const f = createRunPrFields({ doc: d, getTarget: () => ({ kind: 'project', projectDir: '/p', workspaceId: '' }), fetchFn });
  const first = f.refresh();
  await f.refresh();
  release();
  await first;
  assert.equal(d.getElementById('pr-open-row').hidden, true, 'the later (failed) read wins');
  assert.equal(f.body(), undefined);
});

test('createRunPrFields: a workspace target with no id yet reads nothing, and the restored id refreshes the row', async () => {
  const w = dom(FORM);
  const d = w.document;
  let target = { kind: 'workspace', projectDir: '', workspaceId: '' };
  const urls = [];
  const f = createRunPrFields({ doc: d, getTarget: () => target, fetchFn: async (url) => { urls.push(url); return { ok: true, json: async () => ({ pr: { scope: 'workspace', open: { value: 'draft', source: 'workspace' }, slices: null } }) }; } });
  await f.refresh();
  assert.deepEqual(urls, [], 'no request without a workspace id');
  assert.equal(d.getElementById('pr-open-row').hidden, true);
  assert.equal(f.body(), undefined);
  target = { kind: 'workspace', projectDir: '', workspaceId: 'wks-a-00000001' };
  await f.refresh();
  assert.deepEqual(urls, ['/api/run-defaults?workspaceId=wks-a-00000001']);
  assert.equal(d.getElementById('pr-open-row').hidden, false);
  assert.equal(d.getElementById('prOpen').value, 'draft');
});

test('createRunPrFields: a preset\'s values are still sent when the scope read failed', async () => {
  const w = dom(FORM);
  const f = createRunPrFields({ doc: w.document, getTarget: () => ({ kind: 'project', projectDir: '/p', workspaceId: '' }), fetchFn: async () => ({ ok: false }) });
  f.apply({ open: 'ready', slices: 'one', junk: 1 });
  await f.refresh();
  assert.deepEqual(f.body(), { open: 'ready' });
});

test('prRowText for the Schedules details: the open value alone (08-7b)', () => {
  assert.equal(prRowText({ open: 'draft', slices: 'one' }), 'Create a draft PR');
  assert.equal(prRowText({ open: null, slices: 'each' }), '');
  assert.equal(prRowText(undefined), '');
});
