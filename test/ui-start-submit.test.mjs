// test/ui-start-submit.test.mjs — New run's Start always comes back: after a pick that failed, a refusal or a lost
// connection the form says so, both Start buttons work again and the next Start is sent.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { cardAlertOf } from './helpers/feedback.mjs';
import { checkRows } from './helpers/rows.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { UNREACHABLE_DETAIL } from '../ui/public/action-errors.mjs';

const json = (status, body) => Promise.resolve({ ok: status < 300, status, json: async () => body });
const posts = [];
let answer;   // what POST /api/run answers: () => a Response, or a throw

const app = useSharedApp({ before, beforeEach, after }, {
  resetHash: 'new',
  fetchHandler: (url, opts) => {
    if (url === '/api/run' && opts.method === 'POST') { posts.push(JSON.parse(opts.body)); return answer(); }
    if (url === '/api/projects') return json(200, { projects: [{ name: 'svc', path: '/a/svc', exists: true, key: 'svc-00000001' }] });
    if (url.startsWith('/api/branches')) return json(200, { branches: ['main'], current: 'main' });
    return null;
  },
});

const $ = (id) => app.document.getElementById(id);
const alertNow = () => cardAlertOf($('run-form'));
const started = () => json(200, { runId: app.uid('run-') });
const pills = () => [...app.document.querySelectorAll('#extrasPills .extra-pill-name')].map((n) => n.textContent);
const b64 = (text) => Buffer.from(text).toString('base64');

function press() { $('run-form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true })); }
async function start() { press(); await app.settle(10); }

const file = (name, body = name) => new app.window.File([body], name, { lastModified: 1000 });
/** A file whose size can not be read: the pick that holds it fails. */
function brokenFile(name) {
  const f = file(name);
  Object.defineProperty(f, 'size', { get() { throw new Error(`${name} is gone`); } });
  return f;
}
async function pick(...files) {
  Object.defineProperty($('extras'), 'files', { value: files, configurable: true });
  $('extras').dispatchEvent(new app.window.Event('change', { bubbles: true }));
  await app.settle(3);
}

beforeEach(async () => {
  for (let x; (x = app.document.querySelector('#extrasPills .extra-pill-x'));) x.click();
  $('projectSelect').value = '/a/svc';
  $('projectSelect').dispatchEvent(new app.window.Event('change', { bubbles: true }));
  await app.settle(5);
  $('prompt').value = 'Do the thing';
  posts.length = 0;
  answer = started;
});

function assertUnlocked(when) {
  assert.deepEqual([$('start-btn').disabled, $('start-more').disabled], [false, false], `${when}: Start and its menu work again`);
}

test('a pick that failed stops one Start with its reason, then the form starts runs again', async () => {
  await pick(brokenFile('spec.md'));
  await start();
  assert.equal(posts.length, 0, 'a run without the picked file is not sent silently');
  assert.deepEqual(alertNow(), { title: 'Run not started', detail: 'Error: spec.md is gone' });
  assertUnlocked('after the failed pick');
  await pick(file('notes.md', 'good'));
  await start();
  assert.deepEqual(posts.map((p) => p.extras), [[{ name: 'notes.md', dataBase64: b64('good') }]]);
  assert.equal(alertNow(), null);
});

test('a good pick after the failed one does not hide the failure, and the pills show every file a Start would send', async () => {
  await pick(file('a.md', 'a'), brokenFile('b.md'), file('c.md'));
  assert.deepEqual(pills(), ['a.md'], 'the files taken before the failure have their pills');
  await pick(file('d.md', 'd'));
  assert.deepEqual(pills(), ['a.md', 'd.md'], 'a later pick still works');
  await start();
  assert.equal(posts.length, 0);
  assert.equal(alertNow()?.detail, 'Error: b.md is gone');
  await start();
  assert.deepEqual(posts[0]?.extras, [{ name: 'a.md', dataBase64: b64('a') }, { name: 'd.md', dataBase64: b64('d') }]);
});

test('after a refusal or a lost connection the form says why and the next Start is sent', async () => {
  const row = (name, first, detail, title = 'Run not started') => ({ name, run: async () => {
    posts.length = 0;
    answer = first;
    $('prompt').value = 'Do the thing';
    await start();
    assert.equal(posts.length, 1);
    assert.deepEqual(alertNow(), { title, detail });
    assertUnlocked(name);
    answer = started;
    await start();
    assert.equal(posts.length, 2, 'the second Start is sent');
    assert.equal(alertNow(), null);
    app.go('new');
    await app.settle(5);
  } });
  await checkRows([
    row('a 400', () => json(400, { error: 'prompt is too long' }), 'prompt is too long'),
    row('an engine refusal the person may override', () => json(409, { code: 'engine-refused', overridable: true, error: 'Codex cannot enforce these rules.' }),
      'Tick Allow unguarded to run anyway.'),
    row('a network throw', () => Promise.reject(new TypeError('Failed to fetch')), UNREACHABLE_DETAIL, 'No answer from Worca'),
  ]);
});

test('a Start while one is on its way sends nothing, and both buttons wait for the answer', async () => {
  let release;
  answer = () => new Promise((resolve) => { release = () => resolve({ ok: true, status: 200, json: async () => ({ runId: app.uid('run-') }) }); });
  await start();
  assert.equal(posts.length, 1);
  assert.deepEqual([$('start-btn').disabled, $('start-more').disabled], [true, true]);
  await start();   // Enter in a field submits past the disabled button
  assert.equal(posts.length, 1, 'the second Start is ignored');
  release();
  await app.settle(10);
  assertUnlocked('after the answer');
  answer = started;
  app.go('new');
  await app.settle(5);
  $('prompt').value = 'And the next thing';
  await start();
  assert.equal(posts.length, 2);
});
