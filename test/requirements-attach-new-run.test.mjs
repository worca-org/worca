// test/requirements-attach-new-run.test.mjs — Requirements features attached to New run, in the real app: the button and
// its picker, the `#` search in both prompt boxes, the Target guard, what Start sends, and when the list is read, kept
// and spent. The attach modules have their own tests (requirements-attach-*.test.mjs).
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { applyFlags } from '../ui/public/flags.mjs';
import { cancelDialog, confirmDialog, dialogText } from './helpers/confirm-modal.mjs';
import { cardAlertOf, fieldErrorText, lastToast } from './helpers/feedback.mjs';
import { checkRows } from './helpers/rows.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const STORE_KEY = 'worca-cc.attach.newrun';
const feat = (seq, title) => ({ seq, id: `FEAT-${seq}`, title, criteriaCount: 2, startable: true, ready: true, label: null });
const FEATURES = [feat(7, 'Cancel order'), feat(8, 'Refund order')];
const PROJECTS = [
  { name: 'shop', path: '/a/shop', exists: true, key: 'shop-1' },
  { name: 'api', path: '/a/api', exists: true, key: 'api-1' },
];
const workspace = (id, name) => ({ id, name, projectPaths: ['/a/shop'], projectKeys: ['shop-1'], exists: [true] });
const JIRA = { type: 'plugin', plugin: 'jira', sourceId: 'jira', displayName: 'Jira', multiProfile: false,
  inputs: [{ key: 'task', type: 'task-browser', label: 'Task', options: [], optionsFrom: null, default: null }] };

const json = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
const posts = [];      // the body of every POST /api/run
const searches = [];   // the query of every feature search
const resolves = [];   // the body of every revalidation
let answer;            // what POST /api/run answers
let statusOf;          // seq -> the status the server gives an attached feature
let sources;           // the plugin task sources

const app = useSharedApp({ before, beforeEach, after }, {
  resetHash: 'new',
  flags: { requirements: true },
  // The list is read from the session once, when the page loads.
  session: { [STORE_KEY]: JSON.stringify({ items: [FEATURES[0]], scope: null }) },
  fetchHandler: (url, opts) => {
    const u = new URL(url, 'http://localhost:4317');
    const post = opts.method === 'POST' ? JSON.parse(opts.body) : null;
    if (u.pathname === '/api/run' && post) { posts.push(post); return answer(); }
    if (u.pathname === '/api/projects') return json({ projects: PROJECTS });
    if (u.pathname === '/api/workspaces') return json({ workspaces: [workspace('ws-a', 'A'), workspace('ws-b', 'B')] });
    if (u.pathname === '/api/branches') return json({ branches: ['main'], current: 'main' });
    if (u.pathname === '/api/sources') return json({ sources });
    if (u.pathname === '/api/sources/call') {
      const tasks = [{ id: 'A-1', title: 'Alpha', state: 'open', labels: [], updatedAt: '' }];
      return json({ ok: true, result: post.op === 'listTasks' ? { tasks } : { ok: true } });
    }
    if (u.pathname === '/api/requirements/search') {
      const q = Object.fromEntries(u.searchParams);
      searches.push(q);
      const out = (q.exclude || '').split(',');
      return json({ features: FEATURES.filter((f) => f.title.toLowerCase().includes(q.q.toLowerCase()) && !out.includes(String(f.seq))) });
    }
    if (u.pathname === '/api/requirements/attach/resolve') {
      resolves.push(post);
      return json({ items: post.seqs.map((seq) => ({ ...FEATURES.find((f) => f.seq === seq), status: statusOf(seq) })) });
    }
    return null;
  },
});

const $ = (id) => app.document.getElementById(id);
const event = (type, init) => new app.window.Event(type, { bubbles: true, cancelable: true, ...init });
const chips = () => [...app.document.querySelectorAll('#attach-cards .ask-chip-feature')].map((c) => Number(c.dataset.seq));
const chipStatus = () => [...app.document.querySelectorAll('#attach-cards .ask-chip-status')].map((n) => n.textContent);
const target = () => app.document.querySelector('#target-seg button.on').dataset.target;
const asking = () => !$('confirm-modal').classList.contains('hidden');
const hashPopup = () => app.document.querySelector('[data-ui="attach-hash-popup"]');
const segment = (name) => app.document.querySelector(`#target-seg button[data-target="${name}"]`);
const setFlag = (on) => applyFlags({ requirements: on }, app.document);

async function choose(id, value) {
  $(id).value = value;
  $(id).dispatchEvent(event('change'));
  await app.settle(6);
}
async function type(id, text) {
  $(id).focus();
  $(id).value = text;
  $(id).dispatchEvent(event('input'));
  await app.settle(3);
}
async function key(id, name) {
  $(id).dispatchEvent(new app.window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  await app.settle(6);
}
/** Attach features the way a person does: `#` in the prompt, Enter on the match. */
async function attach(...titles) {
  for (const title of titles) {
    await type('prompt', `#${title}`);
    await key('prompt', 'Enter');
  }
}
/** Remove every attached feature by its own button; one pass, so a remove that does nothing fails here instead of looping. */
function detachAll() {
  for (const seq of chips()) app.document.querySelector(`#attach-cards [data-seq="${seq}"] .ask-chip-x`).click();
  assert.deepEqual(chips(), [], 'no feature is attached any more');
}
async function start() {
  $('run-form').dispatchEvent(event('submit'));
  await app.settle(12);
}
async function openForm() {
  app.go('new');
  await app.settle(6);
}
/** The Workspace target on workspace A. */
async function toWorkspace() {
  segment('workspace').click();
  await app.settle(4);
  await choose('workspaceSelect', 'ws-a');
}

let atBoot;   // what the page showed before any test
before(async () => {
  statusOf = () => 'ok';
  sources = [];
  await app.settle(8);
  atBoot = { chips: chips(), checked: resolves.map((b) => b.seqs) };
});

beforeEach(async () => {
  statusOf = () => 'ok';
  sources = [];
  answer = () => json({ error: 'not now' }, 400);
  $('source-seg').querySelector('button[data-src="prompt"]').click();
  await app.settle(3);
  detachAll();
  segment('project').click();
  await app.settle(3);
  await choose('projectSelect', '/a/shop');
  for (const id of ['title', 'prompt', 'promptMarkdown']) $(id).value = '';
  for (const list of [posts, searches, resolves]) list.length = 0;
});

test('the button sits right after the Task source field, with the cards beside it, and only the button is behind the flag', () => {
  const btn = $('pull-from-requirements');
  assert.equal(btn.getAttribute('data-flag'), 'requirements');
  assert.equal(app.document.querySelectorAll('#pull-from-requirements').length, 1);
  assert.equal($('source-field').nextElementSibling, $('pull-field'), 'its field follows #source-field');
  assert.ok($('pull-field').contains(btn) && $('pull-field').contains($('attach-cards')));
  for (let n = $('attach-cards'); n; n = n.parentElement) {
    assert.doesNotMatch(n.getAttribute('data-flag') || '', /\brequirements\b/, `${n.id || n.tagName} must not be flag-gated`);
  }
});

test('the button opens the picker on the run target; what is picked is counted on the button and kept for the tab', async () => {
  const btn = $('pull-from-requirements');
  assert.equal(btn.textContent, 'Pull from Requirements');
  btn.click();
  await app.settle(6);
  assert.ok(app.document.querySelector('.req-dlg.feature-pick'), 'the multi-select picker');
  assert.deepEqual([searches[0].scopeType, searches[0].scopeKey], ['project', 'shop-1']);
  $('attach-pick-7').click();
  app.document.querySelector('[data-ui="attach-pick-attach"]').click();
  await app.settle(6);
  assert.deepEqual(chips(), [7]);
  assert.equal(btn.textContent, '1 feature');
  assert.deepEqual(JSON.parse(app.window.sessionStorage.getItem(STORE_KEY)).items.map((i) => i.seq), [7]);
});

test('a # in either prompt box searches the run target; Enter attaches the match and starts nothing', async () => {
  for (const id of ['prompt', 'promptMarkdown']) {
    searches.length = 0;
    await type(id, 'see #can');
    assert.deepEqual(searches, [{ scopeType: 'project', scopeKey: 'shop-1', q: 'can' }], id);
    assert.ok(hashPopup(), `${id}: the search is open`);
    await key(id, 'Enter');
    assert.deepEqual([$(id).value, chips(), hashPopup()], ['see ', [7], null], id);
    app.document.querySelector('#attach-cards .ask-chip-x').click();
  }
  await toWorkspace();
  searches.length = 0;
  await type('prompt', '#can');
  assert.deepEqual(searches, [{ scopeType: 'workspace', scopeKey: 'ws-a', q: 'can' }]);
  assert.equal(posts.length, 0);
});

test('with the # search and the @ menu both open, Enter goes to the # search', async (t) => {
  Object.defineProperty($('extras'), 'files', { value: [new app.window.File(['x'], '@notes.md')], configurable: true });
  t.after(() => app.document.querySelector('#extrasPills .extra-pill-x').click());
  $('extras').dispatchEvent(event('change'));
  await app.settle(3);
  FEATURES[1].title = 'Refund (@no order';
  t.after(() => { FEATURES[1].title = 'Refund order'; });
  await type('prompt', '#(@no');
  assert.ok(hashPopup() && !$('mention-popup').hidden, 'both are open');
  await key('prompt', 'Enter');
  assert.deepEqual([chips(), $('prompt').value], [[8], '']);
});

// The three ways to change the run target from the form. `now` reads the target back.
const CHANGES = [
  { name: 'the project select', setup: async () => {}, change: () => choose('projectSelect', '/a/api'), now: () => $('projectSelect').value, was: '/a/shop', next: '/a/api' },
  { name: 'the target segment', setup: async () => {}, change: async () => { segment('workspace').click(); await app.settle(4); }, now: target, was: 'project', next: 'workspace' },
  { name: 'the workspace select', setup: toWorkspace, change: () => choose('workspaceSelect', 'ws-b'), now: () => $('workspaceSelect').value, was: 'ws-a', next: 'ws-b' },
];

test('a change of target asks before it removes attached features: Cancel puts the target back, OK changes it', async () => {
  await checkRows(CHANGES.map((c) => ({ name: c.name, run: async () => {
    segment('project').click();
    await app.settle(3);
    await choose('projectSelect', '/a/shop');
    await c.setup();
    await attach('cancel');
    await c.change();
    assert.ok(asking(), 'it asks');
    assert.equal(dialogText(app.window).title, 'Remove attached features?');
    await cancelDialog(app.window);
    await app.settle(4);
    assert.deepEqual([c.now(), chips()], [c.was, [7]], 'Cancel');
    await c.change();
    await confirmDialog(app.window);
    await app.settle(6);
    assert.deepEqual([c.now(), chips()], [c.next, []], 'OK');
  } })));
});

test('a change of target with nothing attached, or to the target it is on, asks nothing', async () => {
  await choose('projectSelect', '/a/api');
  assert.deepEqual([asking(), $('projectSelect').value], [false, '/a/api']);
  await attach('cancel');
  await choose('projectSelect', '/a/api');
  segment('project').click();
  await app.settle(4);
  assert.deepEqual([asking(), chips()], [false, [7]]);
});

test('Tab in the # search goes on to the next project, through the same question', async () => {
  await type('prompt', '#r');
  await key('prompt', 'Tab');
  assert.equal($('projectSelect').value, '/a/api', 'nothing attached: at once');
  assert.equal(searches.at(-1).scopeKey, 'api-1', 'the open search follows');
  await toWorkspace();
  await attach('cancel');
  await type('prompt', '#r');
  await key('prompt', 'Tab');
  assert.deepEqual([asking(), target()], [true, 'workspace'], 'the target waits for the answer');
  await cancelDialog(app.window);
  await app.settle(4);
  assert.deepEqual([target(), $('workspaceSelect').value, chips()], ['workspace', 'ws-a', [7]]);
  await type('prompt', '#r');
  await key('prompt', 'Tab');
  await confirmDialog(app.window);
  await app.settle(6);
  assert.deepEqual([target(), chips()], ['project', []]);
});

test('attached features stand in for the text: Start sends their numbers only, from the prompt and the markdown source', async () => {
  for (const [src, id, error] of [
    ['prompt', 'prompt', 'Provide a prompt describing the task.'],
    ['markdown', 'promptMarkdown', 'Provide markdown text or load a .md file.'],
  ]) {
    $('source-seg').querySelector(`button[data-src="${src}"]`).click();
    await app.settle(3);
    posts.length = 0;
    await start();
    assert.deepEqual([posts.length, fieldErrorText($(id))], [0, error], `${src}: nothing to run`);
    await attach('cancel', 'refund');
    await start();
    assert.equal(posts.length, 1, src);
    assert.deepEqual(posts[0].requirements, [{ seq: 7 }, { seq: 8 }], src);
    assert.ok(!('prompt' in posts[0]) && !('promptMarkdown' in posts[0]), `${src}: no empty text`);
    $(id).value = 'and be quick';
    await start();
    assert.deepEqual([posts[1][id], posts[1].requirements.length], ['and be quick', 2], `${src}: typed text goes along`);
    $(id).value = '';
    detachAll();
  }
});

test('with the flag off Start sends no features, and the list is kept', async () => {
  await attach('cancel');
  setFlag(false);
  $('prompt').value = 'do it';
  await start();
  assert.equal(posts.length, 1);
  assert.ok(!('requirements' in posts[0]) && !posts[0].title, 'no features and no title from them');
  assert.deepEqual([chips(), chipStatus()], [[7], ['Requirements unavailable']]);
});

test('the title: suggested from the features in the empty field, sent when it is left empty, never over a typed one', async () => {
  const empty = $('title').placeholder;
  await attach('cancel');
  assert.equal($('title').placeholder, 'Cancel order');
  await attach('refund');
  assert.equal($('title').placeholder, 'Cancel order + 1 more');
  await start();
  $('title').value = 'Mine';
  await start();
  assert.deepEqual(posts.map((p) => p.title), ['Cancel order + 1 more', 'Mine']);
  detachAll();
  assert.equal($('title').placeholder, empty);
});

test('a plugin task source brings its own task: the button is off, the cards wait and nothing of them is sent', async () => {
  await attach('cancel');
  sources = [JIRA];
  app.go('runs');
  await app.settle(3);
  await openForm();
  $('source-seg').querySelector('button[data-plugin-src="jira/jira"]').click();
  await app.settle(12);
  assert.deepEqual([$('pull-from-requirements').disabled, $('attach-cards').hidden], [true, true]);
  app.document.querySelector('.sp-row').click();
  await app.settle(3);
  await start();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].source.taskId, 'A-1');
  assert.ok(!('requirements' in posts[0]));
  $('source-seg').querySelector('button[data-src="prompt"]').click();
  await app.settle(3);
  assert.deepEqual([$('pull-from-requirements').disabled, chips()], [false, [7]]);
});

test('a feature that already has a run: Start asks, and only a yes sends it again', async () => {
  answer = () => json({ code: 'RUN_IN_PROGRESS', error: 'FEAT-7 is already running.' }, 409);
  await attach('cancel');
  await start();
  assert.deepEqual([dialogText(app.window).title, dialogText(app.window).message], ['A feature is already running', 'FEAT-7 is already running.']);
  await cancelDialog(app.window);
  await app.settle(6);
  assert.deepEqual([posts.length, lastToast(app.document).title, chips()], [1, 'Start cancelled', [7]]);
  await start();
  await confirmDialog(app.window);
  await app.settle(6);
  assert.equal(posts.length, 3);
  assert.deepEqual(posts[2], { ...posts[1], confirmAttachedRunning: true });
});

test('a feature the server no longer accepts: the form says which, and keeps the list', async () => {
  answer = () => json({ code: 'REQUIREMENTS_UNAVAILABLE', error: 'FEAT-7 was archived.' }, 409);
  await attach('cancel');
  await start();
  assert.deepEqual(cardAlertOf($('run-form')), { title: 'Run not started', detail: 'FEAT-7 was archived.' });
  assert.deepEqual([posts.length, asking(), chips()], [1, false, [7]]);
});

test('the list is back when the page loads, and is checked with the server each time New run is shown', async () => {
  assert.deepEqual(atBoot.chips, [7], 'from the session');
  assert.deepEqual(atBoot.checked[0], [7]);
  await attach('cancel');
  app.go('runs');
  await app.settle(6);
  resolves.length = 0;
  statusOf = () => 'archived';
  app.window.location.hash = 'new';
  await app.settle(8);
  assert.deepEqual(resolves, [{ seqs: [7], scopeType: 'project', scopeKey: 'shop-1' }]);
  assert.deepEqual([chips(), chipStatus()], [[7], ['Archived: remove to send/run']], 'it stays, and says why it cannot run');
});

test('an accepted run spends the features, a refused one keeps them', async () => {
  await attach('cancel');
  await start();
  assert.deepEqual([posts.length, chips()], [1, [7]], 'refused');
  answer = () => json({ runId: app.uid('run-') });
  await start();
  await openForm();
  assert.deepEqual([posts.length, chips(), $('pull-from-requirements').textContent], [2, [], 'Pull from Requirements']);
});

test('each card removes its own feature; the field goes only when the flag is off and no card is left', async () => {
  const shown = () => [$('pull-field').hidden, $('pull-from-requirements').hidden, $('attach-cards').hidden];
  assert.deepEqual(shown(), [false, false, true], 'on, nothing attached');
  setFlag(false);
  assert.deepEqual(shown(), [true, true, true], 'off, nothing attached: at once');
  setFlag(true);
  assert.deepEqual(shown(), [false, false, true], 'and back');
  await attach('cancel', 'refund');
  assert.deepEqual(shown(), [false, false, false], 'on, attached');
  app.document.querySelector('#attach-cards [data-seq="7"] .ask-chip-x').click();
  assert.deepEqual(chips(), [8]);
  setFlag(false);
  await app.settle(3);
  assert.deepEqual([...shown(), chipStatus()], [false, true, false, ['Requirements unavailable']], 'off, attached: the card says why');
  app.document.querySelector('#attach-cards .ask-chip-x').click();
  assert.deepEqual(shown(), [true, true, true], 'the last card takes the field with it');
});
