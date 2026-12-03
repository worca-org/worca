// test/ui-shape-run-stop-home.test.mjs — run 10 (D6): a stopped run's page and panel name the stop and link to where it
// is answered, with no answer controls (ui/public/shape/run-stop-home.mjs: the model and its mount). The app's call
// sites are proven in test/ui-shape-app-wiring.test.mjs. The module is imported inside each test, so each behaviour
// fails on its own until it exists.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';

const trackDom = useDomRelease(afterEach);
const load = () => import('../ui/public/shape/run-stop-home.mjs');
/** The `/slice` answer of a stopped run of a marked feature (the fields the model reads). */
const INFO = (over = {}) => ({ featureId: 'f1', threadId: 'ask_1', index: 5, total: 7, sliceTitle: 'Run 5 · Reset and sign-up emails',
  state: 'stopped', owns: [], ...over });
const CHAT = { href: '#chat/ask_1', link: 'Answer it on the feature\'s card in Chat' };
const PAGE = { href: '#feature/f1', link: 'Answer it on the feature page' };
const TITLE = 'Your turn: run 5 stopped';

function newHost() {
  const doc = trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
  return doc.body.appendChild(doc.createElement('div'));
}

test('D6: a stopped run reads the stop\'s title and links to the feature\'s card in Chat', async () => {
  const { runStopHomeModel } = await load();
  assert.deepEqual(runStopHomeModel(INFO(), { plain: false }), { title: TITLE, ...CHAT });
});

test('D6: a feature no chat started links to the feature page', async () => {
  const { runStopHomeModel } = await load();
  for (const threadId of [null, undefined, '']) {
    assert.deepEqual(runStopHomeModel(INFO({ threadId }), { plain: false }), { title: TITLE, ...PAGE }, String(threadId));
  }
});

test('D6: the plain wording names the run by its title, with no run number', async () => {
  const { runStopHomeModel } = await load();
  assert.deepEqual(runStopHomeModel(INFO(), { plain: true }), { title: 'Your turn: Reset and sign-up emails stopped', ...CHAT });
});

test('D6: a failed run (error or failed) counts as stopped and reads the same title', async () => {
  const { runStopHomeModel } = await load();
  for (const state of ['error', 'failed']) assert.deepEqual(runStopHomeModel(INFO({ state }), { plain: false }), { title: TITLE, ...CHAT }, state);
});

test('D6: no line for a run that is not stopped, a run of an unmarked feature, or no slice answer', async () => {
  const { runStopHomeModel } = await load();
  const { owns: _owns, ...unmarked } = INFO();
  const none = {
    running: INFO({ state: 'running' }), paused: INFO({ state: 'paused' }), done: INFO({ state: 'done' }), questions: INFO({ state: 'questions' }),
    approval: INFO({ state: 'approval' }), held: INFO({ state: 'held' }), unmarked, 'no run number': INFO({ index: null }),
    'a Verifier answer': { verifier: true, featureId: 'f1', threadId: null }, 'no answer': null, missing: undefined,
  };
  for (const [name, info] of Object.entries(none)) assert.equal(runStopHomeModel(info, { plain: false }), null, name);
});

test('D6: the mounted line is one .stop-home with the title and one link, and no answer control', async () => {
  const { runStopHomeModel, mountRunStopHome } = await load();
  for (const state of ['stopped', 'failed']) {
    const host = newHost();
    mountRunStopHome(host, runStopHomeModel(INFO({ state }), { plain: false }));
    const lines = host.querySelectorAll('.stop-home');
    assert.equal(lines.length, 1, state);
    assert.equal(lines[0].tagName, 'DIV');
    assert.ok(lines[0].textContent.includes(TITLE), lines[0].textContent);
    assert.equal(lines[0].textContent.split(TITLE).length - 1, 1, 'the title once');
    const links = host.querySelectorAll('a');
    assert.equal(links.length, 1);
    assert.ok(links[0].classList.contains('rd-fact-link'), links[0].className);
    assert.equal(links[0].getAttribute('href'), '#chat/ask_1');
    assert.equal(links[0].textContent, CHAT.link);
    assert.equal(host.querySelectorAll('button, input, textarea, select, [role="radio"], .qopt, .stopa-actions').length, 0, 'no answer controls');
  }
});

test('D6: the title and link are text, never markup', async () => {
  const { runStopHomeModel, mountRunStopHome } = await load();
  const host = newHost();
  mountRunStopHome(host, runStopHomeModel(INFO({ sliceTitle: '<img src=x onerror=alert(1)>' }), { plain: true }));
  assert.equal(host.querySelector('img'), null);
  assert.ok(host.textContent.includes('<img src=x onerror=alert(1)>'));
});

test('D6: mounting again keeps one line and follows the model', async () => {
  const { runStopHomeModel, mountRunStopHome } = await load();
  const host = newHost();
  const model = runStopHomeModel(INFO(), { plain: false });
  mountRunStopHome(host, model);
  mountRunStopHome(host, model);
  assert.equal(host.querySelectorAll('.stop-home').length, 1);
  assert.equal(host.querySelectorAll('a').length, 1);
  mountRunStopHome(host, runStopHomeModel(INFO({ threadId: null }), { plain: true }));
  assert.equal(host.querySelectorAll('.stop-home').length, 1);
  assert.equal(host.querySelector('a').getAttribute('href'), '#feature/f1');
  assert.ok(host.textContent.includes('Reset and sign-up emails stopped'));
  assert.equal(host.textContent.includes(TITLE), false);
});

test('D6: with no model the host is emptied and holds no .stop-home', async () => {
  const { runStopHomeModel, mountRunStopHome } = await load();
  const host = newHost();
  mountRunStopHome(host, null);
  assert.equal(host.querySelector('.stop-home'), null);
  assert.equal(host.classList.contains('stop-home'), false, 'the host itself never takes the class');
  mountRunStopHome(host, runStopHomeModel(INFO(), { plain: false }));
  assert.ok(host.querySelector('.stop-home'));
  mountRunStopHome(host, runStopHomeModel(INFO({ state: 'running' }), { plain: false }));
  assert.equal(host.querySelector('.stop-home'), null);
  assert.equal(host.textContent, '');
  assert.equal(host.classList.contains('stop-home'), false);
});
