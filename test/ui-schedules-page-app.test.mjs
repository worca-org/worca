// test/ui-schedules-page-app.test.mjs — the Schedules page in the real app (schedules page plan, 2026-12-12, Task 6):
// app.js mounts createSchedulesView on #schedules-page, routes #schedules, the item links (#schedules/t:<id>,
// #schedules/s:<id>) and the old tab links, lands a scheduled New run on its row, repaints after a run-groups load,
// follows Mark all read in the sidebar badge, and hands an example card to New run (#new/schedule).
// One boot per file (useSharedApp). The view keeps its own state across tests (Earlier open, the last data), so the
// rows run in file order: Earlier is closed only until the old activity link opens it.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const PROJECTS = [{ name: 'svc-iam', path: '/a/svc-iam', exists: true }];
const summary = (o = {}) => ({ target: 'project', workflowId: 'wf_default', prompt: 'Do it.', source: null, sourceBranch: null, mock: false, ...o });
const ticket = (id, o = {}) => ({ id, kind: 'once', scheduleId: null, title: `Run ${id}`, projectDir: '/a/svc-iam', workspaceId: null, runAt: iso(Date.now() + 100 * MIN),
  status: 'scheduled', ifMissed: 'run', graceMin: 360, after: null, resumePipelineId: null, summary: summary(), ...o });
const series = (id, o = {}) => ({ id, kind: 'recurring', title: `Series ${id}`, projectDir: '/a/svc-iam', workspaceId: null,
  rule: { freq: 'daily', interval: 1, time: '02:00', tz, anchor: '2026-01-01', end: { type: 'never' } }, overlap: 'skip', maxFailures: 3, failureStreak: 0,
  ifMissed: 'run', graceMin: 360, status: 'active', pauseReason: null, runsCount: 4, nextRunAt: iso(Date.now() + 5 * 3600_000), lastRun: null, summary: summary(), ...o });
const notice = (id, o = {}) => ({ id, scope: 'schedule', severity: 'info', kind: 'completed', scheduleId: null, ticketId: null, pipelineId: null, projectDir: '/a/svc-iam',
  title: 'A run', message: 'finished.', createdAt: iso(Date.now() - 30 * MIN), readAt: null, resolvedAt: null, unread: true, ...o });

// What the server answers; each test sets its own fields (reset in beforeEach below).
const box = {};
const resetBox = () => Object.assign(box, { schedules: [series('sch_a')], tickets: [ticket('tk_a')], chains: [], stoppedChains: [], starts: [], feed: [], groups: [], runAnswer: null, posts: [] });
resetBox();

const json = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
function handler(url, opts = {}) {
  const path = url.split('?')[0];
  const method = opts.method || 'GET';
  if (path === '/api/projects' && method === 'GET') return json({ projects: PROJECTS });
  if (path === '/api/run-groups') return json({ groups: box.groups });
  if (path === '/api/schedules' && method === 'GET') {
    return json({ schedules: box.schedules, tickets: box.tickets, chains: box.chains, stoppedChains: box.stoppedChains,
      counts: { scheduled: box.tickets.length, missed: 0, recurring: box.schedules.length }, defaults: { graceMin: 360, ifMissed: 'run', maxFailures: 3 } });
  }
  if (path === '/api/schedules/history') return json({ starts: box.starts });
  if (path === '/api/notifications' && method === 'GET') {
    const open = (n) => !n.resolvedAt;
    return json({ notifications: url.includes('problems=1') ? box.feed.filter((n) => n.severity === 'problem' && open(n)) : box.feed,
      unread: box.feed.filter((n) => n.unread && open(n)).length });
  }
  if (path === '/api/notifications/read-all' && method === 'POST') {
    box.posts.push(path);
    for (const n of box.feed) { n.unread = false; n.readAt = iso(Date.now()); }
    return json({ ok: true });
  }
  if (path === '/api/run' && method === 'POST') {
    box.posts.push(path);
    return json(box.runAnswer, 202);
  }
  return null;
}

// The page's icons parse with the global DOMParser (a browser global; the shared boot copies only a few globals).
const realDOMParser = globalThis.DOMParser;
const app = useSharedApp({ before, beforeEach, after }, { fetchHandler: handler, setup: (window) => { globalThis.DOMParser = window.DOMParser; } });
after(() => { globalThis.DOMParser = realDOMParser; });
beforeEach(() => { resetBox(); });

const doc = () => app.document;
const view = () => doc().querySelector('section.view[data-view="schedules"]');
const strip = () => view().querySelector('.sx-earlier');
const rowOf = (key) => [...doc().querySelectorAll('#schedules-page .sx-row[data-key]')].find((n) => n.dataset.key === key) || null;

async function openSchedules(hash = 'schedules') {
  app.go(hash);
  await app.settle(12);
}

/** Confirm the open sheet as a one-off run tomorrow at 02:00 (test/ui-new-schedule-first.test.mjs). */
function pickTomorrow(window) {
  const d = window.document;
  const modal = d.getElementById('schedule-modal');
  assert.ok(modal, 'the schedule sheet is open');
  const t = new Date(Date.now() + 86_400_000);
  const date = d.getElementById('sched-date');
  date.value = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  date.dispatchEvent(new window.Event('change', { bubbles: true }));
  const time = d.getElementById('sched-time');
  time.value = '02:00';
  time.dispatchEvent(new window.Event('change', { bubbles: true }));
  modal.querySelector('.sched-ok').click();
}

/** New run: Schedule… first, then the task, then Schedule — the 202 answer comes from box.runAnswer. */
async function scheduleFromNewRun(title) {
  const { window } = app;
  const d = window.document;
  app.go('new');
  await app.settle(8);
  d.getElementById('start-menu-schedule').click();
  await app.settle(3);
  pickTomorrow(window);
  await app.settle(3);
  const psel = d.querySelector('#projectSelect');
  psel.value = '/a/svc-iam';
  psel.dispatchEvent(new window.Event('change', { bubbles: true }));
  await app.settle(4);
  d.querySelector('#title').value = title;
  d.querySelector('#prompt').value = 'upgrade deps';
  d.querySelector('#run-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await app.settle(20);
}

test('#schedules lands on the page with Earlier closed', async () => {
  await openSchedules();
  assert.equal(view().classList.contains('hidden'), false, 'the Schedules page shows');
  assert.equal(app.window.location.hash, '#schedules');
  assert.ok(doc().querySelector('#schedules-page > section.sx-table'), 'the view drew its timetable into #schedules-page');
  assert.equal(strip().getAttribute('aria-expanded'), 'false', 'Earlier starts closed');
  assert.equal(doc().getElementById('sx-earlier-list'), null);
  assert.ok(rowOf('s:sch_a') && rowOf('t:tk_a'), 'the series and the one-off are rows');
  assert.equal(rowOf('t:tk_a').querySelector('.sx-project').textContent, 'svc-iam', 'projectLabel: the name alone, no kind');
  assert.match(doc().getElementById('schedules-headline').textContent, /^Next run starts in /);
  assert.equal(doc().getElementById('schedules-tabs'), null, 'the tab strip is gone');
});

test('old tab links redirect: once and repeating to #schedules, activity to #schedules with Earlier open', async () => {
  for (const old of ['schedules/once', 'schedules/repeating']) {
    await openSchedules(old);
    assert.equal(app.window.location.hash, '#schedules', `${old} lands on the page`);
    assert.equal(view().classList.contains('hidden'), false);
    assert.ok(rowOf('s:sch_a'), `${old} never shows a blank view`);
    assert.equal(strip().getAttribute('aria-expanded'), 'false', `${old} keeps Earlier closed`);
  }
  await openSchedules('schedules/activity');
  assert.equal(app.window.location.hash, '#schedules');
  assert.equal(strip().getAttribute('aria-expanded'), 'true', 'the old Activity tab opens Earlier');
  assert.ok(doc().getElementById('sx-earlier-list'));
});

test('#schedules/s:<id> opens that series\' row', async () => {
  box.schedules = [series('sch_a'), series('sch_b', { title: 'Nightly sweep' })];
  await openSchedules('schedules/s:sch_b');
  assert.equal(app.window.location.hash, '#schedules/s:sch_b', 'a known row keeps its link');
  const row = rowOf('s:sch_b');
  assert.ok(row, 'the series is a row');
  assert.equal(row.querySelector('.sx-row-btn').getAttribute('aria-expanded'), 'true', 'that row is open');
  assert.ok(row.querySelector('.sx-open'), 'its body is drawn');
  assert.equal(rowOf('s:sch_a').querySelector('.sx-row-btn').getAttribute('aria-expanded'), 'false', 'no other row opened');
  // A ticket link opens a ticket row the same way.
  await openSchedules('schedules/t:tk_a');
  assert.equal(rowOf('t:tk_a').querySelector('.sx-row-btn').getAttribute('aria-expanded'), 'true');
  assert.equal(rowOf('s:sch_b').querySelector('.sx-row-btn').getAttribute('aria-expanded'), 'false', 'the one open before closed');
});

test('a scheduled New run submit lands on its row, opened: a one-off by ticket, a series by schedule', async () => {
  box.runAnswer = { runId: 'tk_new', status: 'scheduled', scheduledFor: iso(Date.now() + 86_400_000) };
  box.tickets = [ticket('tk_a'), ticket('tk_new', { title: 'Upgrade deps' })];
  await scheduleFromNewRun('Upgrade deps');
  assert.deepEqual(box.posts, ['/api/run']);
  assert.equal(app.window.location.hash, '#schedules/t:tk_new', 'a one-off lands on its ticket');
  assert.equal(view().classList.contains('hidden'), false);
  assert.equal(rowOf('t:tk_new').querySelector('.sx-row-btn').getAttribute('aria-expanded'), 'true', 'its row is open');

  // A series: the 202 names the schedule; the landing hash is the series', never the first occurrence's ticket.
  box.posts.length = 0;
  box.runAnswer = { runId: 'tk_occ', status: 'scheduled', scheduledFor: iso(Date.now() + 86_400_000), scheduleId: 'sch_new', sentence: 'Every day at 02:00' };
  box.schedules = [series('sch_a'), series('sch_new', { title: 'Nightly deps' })];
  await scheduleFromNewRun('Nightly deps');
  assert.deepEqual(box.posts, ['/api/run']);
  assert.equal(app.window.location.hash, '#schedules/s:sch_new', 'a series lands on its schedule');
  assert.equal(rowOf('s:sch_new').querySelector('.sx-row-btn').getAttribute('aria-expanded'), 'true');
});

test('the sidebar\'s unread badge drops after Mark all read', async () => {
  box.feed = [notice(7)];
  await openSchedules();
  const badge = doc().getElementById('nav-schedules-unread');
  assert.equal(badge.hidden, false, 'one unread notice shows in the sidebar');
  assert.equal(badge.textContent, '1');
  if (strip().getAttribute('aria-expanded') !== 'true') { strip().click(); await app.settle(2); }
  const mark = doc().querySelector('#schedules-page .sx-mark-read');
  assert.ok(mark, 'Earlier offers Mark all read');
  mark.click();
  await app.settle(12);
  assert.deepEqual(box.posts, ['/api/notifications/read-all']);
  assert.equal(badge.hidden, true, 'the badge dropped');
  assert.equal(doc().querySelector('#schedules-page .sx-mark-read'), null);
});

test('a pipelines-changed frame reloads the open page once, a second later (Earlier follows a finished run)', async () => {
  await openSchedules();
  const loads = () => app.calls.filter((c) => c.url.split('?')[0] === '/api/schedules').length;
  const before = loads();
  app.recv({ type: 'pipelines-changed' });
  await app.settle(2);
  app.recv({ type: 'pipelines-changed' });
  await app.settle(2);
  assert.equal(loads(), before, 'not at once');
  await new Promise((r) => setTimeout(r, 1100));
  await app.settle(6);
  assert.equal(loads(), before + 1, 'two frames, one reload');
  assert.ok(app.calls.some((c) => c.url.startsWith('/api/schedules/history')), 'with the past starts');
  // Off the page, a frame reloads nothing.
  app.go('new');
  await app.settle(6);
  const off = loads();
  app.recv({ type: 'pipelines-changed' });
  await new Promise((r) => setTimeout(r, 1100));
  await app.settle(4);
  assert.equal(loads(), off);
});

test('a run-groups load repaints the page\'s sequences', async () => {
  // The sequence's waiting members are tickets the server lists; the group itself comes later, with run-groups.
  const AFTER = '9999-12-31T00:00:00.000Z';
  box.tickets = [3, 4].map((k) => ticket(`tk_s${k}`, { title: `S ${k}`, runAt: AFTER, sourceFromPrevious: true,
    after: { kind: 'ticket', id: `tk_s${k - 1}`, policy: 'hold', title: 'prev', status: 'running', pipelineId: null } }));
  box.schedules = [];
  await openSchedules();
  const seqNode = () => [...doc().querySelectorAll('#schedules-page .sx-chain')].find((n) => n.dataset.chain === 'seq:g_seq') || null;
  assert.equal(seqNode(), null, 'no sequence before its group loads');
  box.groups = [{ id: 'g_seq', kind: 'sequence', title: 'Billing rework', projectKey: 'svc-iam', planning: null, state: 'working', stop: null, members: [
    { position: 1, title: 'S one', pipelineId: 'p_s1', ticketId: 'tk_s1', status: 'done', pr: null, ticket: null, after: null, adhoc: false },
    { position: 2, title: 'S two', pipelineId: 'p_s2', ticketId: 'tk_s2', status: 'running', pr: null, ticket: null, after: null, adhoc: false },
    { position: 3, title: 'S 3', pipelineId: null, ticketId: 'tk_s3', status: null, pr: null, ticket: { id: 'tk_s3', status: 'scheduled', runAt: null, after: true, held: false }, after: 1, adhoc: false },
    { position: 4, title: 'S 4', pipelineId: null, ticketId: 'tk_s4', status: null, pr: null, ticket: { id: 'tk_s4', status: 'scheduled', runAt: null, after: true, held: false }, after: 2, adhoc: false },
  ] }];
  const before = app.calls.filter((c) => c.url.split('?')[0] === '/api/schedules').length;
  app.recv({ type: 'run-groups-changed' });
  await app.settle(10);
  assert.equal(app.calls.filter((c) => c.url.split('?')[0] === '/api/schedules').length, before, 'the page repaints from what it holds: no reload');
  assert.ok(seqNode(), 'the sequence is drawn once the groups land');
});

test('a series\' Edit and a ticket\'s Change open the sheet from app.js and PATCH its answer; a chained ticket keeps its After side', async () => {
  const AFTER = '9999-12-31T00:00:00.000Z';
  // Stored run rules that differ from every default the sheet falls back to (02:00, skip, 3, run, 360): a sheet seeded
  // with less than what is stored would PATCH the defaults over them (review cycle 1, M15).
  const RULE = { freq: 'weekly', interval: 1, weekdays: ['tu', 'th'], time: '07:45', tz, anchor: '2026-01-01', end: { type: 'never' } };
  box.schedules = [series('sch_a', { rule: RULE, overlap: 'queue', maxFailures: 0, ifMissed: 'skip', graceMin: 30 })];
  const AT = iso(Math.ceil((Date.now() + 100 * MIN) / MIN) * MIN);
  box.tickets = [ticket('tk_a', { runAt: AT, ifMissed: 'skip', graceMin: 120 }), ticket('tk_c2', { title: 'C two', runAt: AFTER, sourceFromPrevious: true,
    after: { kind: 'ticket', id: 'tk_c1', policy: 'done', title: 'C one', status: 'running', pipelineId: 'p_c1' } })];
  box.chains = [{ id: 'p:p_c1', title: 'C one', members: [
    { ticketId: 'tk_c1', pipelineId: 'p_c1', title: 'C one', state: 'current', projectKey: 'svc-iam', workspaceId: null, projectDir: '/a/svc-iam', after: null, waitsFor: null },
    { ticketId: 'tk_c2', pipelineId: null, title: 'C two', state: 'waiting', projectKey: 'svc-iam', workspaceId: null, projectDir: '/a/svc-iam', after: 1, waitsFor: null },
  ] }];
  const patches = [];
  const asked = [];
  const page = (url, opts = {}) => {
    const path = url.split('?')[0];
    if (path === '/api/schedules/after-candidates') { asked.push(url); return json({ runs: [], tickets: [] }); }
    if (opts.method === 'PATCH' && path.startsWith('/api/schedules/')) { patches.push([path, JSON.parse(opts.body)]); return json({ ok: true }); }
    return handler(url, opts);
  };
  await app.fresh({ fetchHandler: page });
  const act = (key, a) => rowOf(key)?.querySelector(`.sx-acts [data-act="${a}"]`);
  const title = () => doc().getElementById('sched-title')?.textContent;

  const loads = () => app.calls.filter((c) => c.url.split('?')[0] === '/api/schedules').length;
  await openSchedules('schedules/s:sch_a');
  const beforeEdit = loads();
  act('s:sch_a', 'edit').click();
  await app.settle(4);
  assert.equal(title(), 'Edit schedule', 'the series opens the sheet in series mode');
  doc().querySelector('#schedule-modal .sched-ok').click();
  await app.settle(10);
  assert.equal(patches.length, 1);
  assert.equal(patches[0][0], '/api/schedules/sch_a');
  assert.deepEqual(Object.keys(patches[0][1]).sort(), ['graceMin', 'ifMissed', 'maxFailures', 'overlap', 'rule']);
  assert.deepEqual({ ...patches[0][1], rule: { freq: patches[0][1].rule.freq, weekdays: patches[0][1].rule.weekdays, time: patches[0][1].rule.time } },
    { rule: { freq: 'weekly', weekdays: ['tu', 'th'], time: '07:45' }, overlap: 'queue', maxFailures: 0, ifMissed: 'skip', graceMin: 30 },
    'Save with nothing changed keeps every stored value');
  assert.match([...doc().querySelectorAll('#toasts .toast')].at(-1)?.textContent || '', /Schedule changed/);
  assert.ok(loads() > beforeEdit, 'the page reloads after the PATCH');

  await openSchedules('schedules/t:tk_a');
  act('t:tk_a', 'change').click();
  await app.settle(4);
  assert.equal(title(), 'Change when it starts', 'a one-off opens the ticket sheet with its After side on offer');
  doc().querySelector('#schedule-modal .sched-ok').click();
  await app.settle(10);
  assert.equal(patches.length, 2);
  assert.equal(patches[1][0], '/api/schedules/tk_a');
  assert.deepEqual(patches[1][1], { scheduledFor: AT, ifMissed: 'skip', graceMin: 120 }, 'the stored time and run rules ride the PATCH unchanged');

  // A chained ticket: the sheet opens on its After side, read from the ticket's own project.
  await openSchedules('schedules/t:tk_c2');
  act('t:tk_c2', 'change').click();
  await app.settle(6);
  assert.equal(doc().querySelector('#schedule-modal .sched-kind button[data-kind="after"]')?.classList.contains('on'), true, 'the chain is kept');
  assert.ok(asked.some((u) => u.includes(`projectDir=${encodeURIComponent('/a/svc-iam')}`)), 'the candidates are the ticket\'s project\'s');
  doc().querySelector('#schedule-modal .sched-cancel').click();
  await app.settle(4);
  assert.equal(patches.length, 2, 'a cancelled sheet changes nothing');
});

test('an example card opens New run with the task and the example\'s time in the sheet', async () => {
  box.schedules = [];
  box.tickets = [];
  await openSchedules();
  const card = doc().querySelector('#schedules-page .sx-example[data-example="links"]');
  assert.ok(card, 'the empty page offers examples');
  assert.equal(card.getAttribute('href'), '#new/schedule');
  card.click();
  await app.settle(12);
  assert.equal(app.window.location.hash, '#new', 'the intent is consumed');
  assert.equal(doc().querySelector('section.view[data-view="new"]').classList.contains('hidden'), false, 'New run shows');
  assert.equal(doc().getElementById('prompt').value, 'Find broken links in the docs and fix the ones with an obvious new address.', 'the example\'s task is in the task field');
  const modal = doc().getElementById('schedule-modal');
  assert.ok(modal, 'the sheet opened');
  assert.equal(doc().getElementById('sched-time').value, '07:30', 'the example\'s time is in the sheet (the default is 02:00)');
  assert.equal(doc().querySelector('input[name="source"][value="prompt"]').checked, true, 'the task source is Prompt');
  modal.querySelector('.sched-cancel').click();
  await app.settle(3);
  // Only a saved pick waits on the form (review cycle 1, M9): Cancel leaves no schedule behind.
  assert.equal(doc().getElementById('new-sched').hidden, true, 'a cancelled sheet leaves nothing pending');
  assert.equal(doc().getElementById('start-btn-label')?.textContent ?? 'Start run', 'Start run');
  // The example is taken once: a later plain #new/schedule opens the sheet with no example.
  doc().getElementById('prompt').value = '';
  app.go('new/schedule');
  await app.settle(12);
  assert.equal(doc().getElementById('prompt').value, '', 'no example the second time');
  doc().querySelector('#schedule-modal .sched-cancel')?.click();
  await app.settle(3);
});

/** Open New run, then an example card from the empty Schedules page. */
async function openExample(id) {
  box.schedules = [];
  box.tickets = [];
  await openSchedules();
  doc().querySelector(`#schedules-page .sx-example[data-example="${id}"]`).click();
  await app.settle(12);
}
const confirmShown = () => { const m = doc().getElementById('confirm-modal'); return !!m && !m.classList.contains('hidden') && !m.hidden; };

test('an example over a task already on the form asks first: Keep mine keeps the text and its source, Use the example replaces both (review cycle 1, M8)', async () => {
  const d = doc();
  app.go('new');
  await app.settle(8);
  // A Markdown task on the form.
  d.querySelector('#source-seg button[data-src="markdown"]').click();
  d.getElementById('promptMarkdown').value = '# Release notes\n\nWrite them.';
  await openExample('deps');
  assert.equal(confirmShown(), true, 'the example asks before it replaces the task');
  assert.equal(d.getElementById('schedule-modal'), null, 'the sheet waits for the answer');
  d.getElementById('confirm-cancel').click();
  await app.settle(6);
  assert.equal(d.querySelector('input[name="source"][value="markdown"]').checked, true, 'Keep mine keeps the Markdown source');
  assert.equal(d.getElementById('promptMarkdown').value, '# Release notes\n\nWrite them.');
  assert.ok(d.getElementById('schedule-modal'), 'the sheet still opens with the example\'s time');
  assert.equal(d.getElementById('sched-time').value, '02:00');
  d.querySelector('#schedule-modal .sched-cancel').click();
  await app.settle(3);

  // A typed prompt, then Use the example: the Prompt source, the example's text and an input event.
  d.querySelector('#source-seg button[data-src="prompt"]').click();
  d.getElementById('prompt').value = 'My own task.';
  const inputs = [];
  const onInput = () => inputs.push(d.getElementById('prompt').value);
  d.getElementById('prompt').addEventListener('input', onInput);
  try {
    d.querySelector('#source-seg button[data-src="markdown"]').click();   // the source moved away, the typed text stays
    await openExample('links');
    assert.equal(confirmShown(), true);
    d.getElementById('confirm-ok').click();
    await app.settle(6);
    assert.equal(d.querySelector('input[name="source"][value="prompt"]').checked, true, 'the example\'s task is a Prompt task');
    assert.equal(d.querySelector('#source-seg button[data-src="prompt"]').classList.contains('on'), true);
    assert.equal(d.getElementById('prompt').value, 'Find broken links in the docs and fix the ones with an obvious new address.');
    assert.deepEqual(inputs, ['Find broken links in the docs and fix the ones with an obvious new address.'], 'the form hears the new text');
    assert.equal(d.getElementById('sched-time').value, '07:30');
    d.querySelector('#schedule-modal .sched-cancel').click();
    await app.settle(3);
    // The same task again asks nothing.
    await openExample('links');
    assert.equal(confirmShown(), false, 'the example\'s own text is not a task to keep');
    d.querySelector('#schedule-modal .sched-cancel').click();
    await app.settle(3);
  } finally {
    d.getElementById('prompt').removeEventListener('input', onInput);
    d.getElementById('prompt').value = '';
  }
});

test('the after-run example opens the sheet on its After side; with no run picked nothing waits on the form and nothing starts (review cycle 1, M9)', async () => {
  const d = doc();
  d.getElementById('prompt').value = '';
  await openExample('tests');
  const modal = d.getElementById('schedule-modal');
  assert.ok(modal, 'the sheet opened');
  assert.equal(modal.querySelector('.sched-kind button[data-kind="after"]')?.classList.contains('on'), true, 'the After side is on');
  modal.querySelector('.sched-ok').click();   // no run picked: Save stays put
  await app.settle(4);
  assert.ok(d.getElementById('schedule-modal'), 'Save with no run picked keeps the sheet open');
  d.querySelector('#schedule-modal .sched-cancel').click();
  await app.settle(3);
  assert.equal(d.getElementById('new-sched').hidden, true, 'nothing waits on the form');
  assert.equal(box.posts.filter((p) => p === '/api/run').length, 0, 'nothing started');
  d.getElementById('prompt').value = '';
});

test('the Runs list\'s scheduled row and the search rows link to the item', async () => {
  box.tickets = [ticket('tk_a'), ticket('tk_s', { kind: 'recurring', scheduleId: 'sch_a', title: 'Series sch_a', runAt: iso(Date.now() + 200 * MIN) })];
  await openSchedules();   // the view's load feeds the Runs list's Scheduled rows
  app.go('runs');
  await app.settle(12);
  const runsRow = (key) => doc().querySelector(`a.runs-row[data-row-key="${key}"]`);
  assert.ok(runsRow('sched:tk_a'), 'the one-off is a Runs list row');
  assert.equal(runsRow('sched:tk_a').getAttribute('href'), '#schedules/t:tk_a', 'a one-off opens its own row');
  assert.ok(runsRow('sched:tk_s'), 'the series occurrence is a Runs list row');
  assert.equal(runsRow('sched:tk_s').getAttribute('href'), '#schedules/s:sch_a', 'a series occurrence opens its series');

  const { window } = app;
  const input = doc().getElementById('tsearch-input');
  const pick = async (query, title) => {
    doc().body.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }));
    await app.settle(8);   // the lazy /api/schedules read lands before the query
    input.value = query;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    const o = [...doc().querySelectorAll('#tsearch-pop [role="option"]')].find((x) => x.querySelector('.tsearch-title')?.textContent === title);
    assert.ok(o, `search lists "${title}"`);
    o.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await app.settle(12);
    return window.location.hash;
  };
  assert.equal(await pick('Series sch_a', 'Series sch_a'), '#schedules/s:sch_a', 'a series row opens that series\' row');
  assert.equal(rowOf('s:sch_a')?.querySelector('.sx-row-btn')?.getAttribute('aria-expanded'), 'true', 'and the page opens it in place');
  app.go('runs');
  await app.settle(6);
  assert.equal(await pick('Run tk_a', 'Run tk_a'), '#schedules/t:tk_a', 'a one-off row opens that one-off\'s row');
  assert.equal(rowOf('t:tk_a')?.querySelector('.sx-row-btn')?.getAttribute('aria-expanded'), 'true');
});
