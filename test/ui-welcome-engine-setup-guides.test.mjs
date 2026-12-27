import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { usePage, held } from './helpers/fake-host.mjs';
import { createGuides } from '../ui/public/getting-started/guides.mjs';
import { CLI_NOTICE_KEY } from '../ui/public/cli-notice.mjs';
import { notify } from '../ui/public/feedback.mjs';

const page = usePage({ beforeEach, afterEach });
const $ = (sel) => page.$(sel);
const welcome = new JSDOM(readFileSync(new URL('../ui/public/runs/welcome.html', import.meta.url), 'utf8')).window.document;
const modalHtml = welcome.getElementById('engine-setup-modal').outerHTML;
const STATUS = { steps: { claude: true }, claude: { auth: 'signed-in', bin: 'claude' }, welcomeSeen: true, roleDefaultsNoticeSeen: true, hidden: false };
const READY = { name: 'claude', bin: 'claude', installed: true, ready: true, reason: null, finding: null, uses: [], shell: null };
const RESTART = { ...READY, ready: false, finding: { engine: 'claude', state: 'cli', reason: 'var-no-file', variable: 'WORCA_CLAUDE_BIN', fix: 'restart' } };
const MISSING = { ...READY, installed: false, ready: false, finding: { engine: 'claude', state: 'missing', reason: 'not-found' } };

function rig({ hints = new Map() } = {}) {
  page.body(`<nav class="nav"></nav><div id="getting-started-host"></div><p id="gsSettingsMsg"></p><button id="gsShowAgain"></button>${modalHtml}`);
  const { deps } = page.deps({
    currentView: () => 'getting-started', router: { get currentShownView() { return 'getting-started'; } }, parseHash: () => ['getting-started', ''],
    state: { projects: [] }, localStorage: page.window.localStorage, isPhoneNav: () => false, claudeSignedOutHints: hints, serverMock: { on: true },
    acctFly: { isOpen: () => false, close() {} },
  });
  const guides = createGuides({ host: {}, deps });
  guides.wire();
  page.answers['GET /api/onboarding'] = STATUS;
  return guides;
}
const asked = (prefix) => page.calls.filter((c) => c.url.startsWith(prefix)).map((c) => `${c.method} ${c.url}`);

test('opening asks GET /api/engines/claude/setup and GET /api/onboarding?recheck=1, never the POST', async () => {
  const guides = rig();
  page.answers['GET /api/engines/claude/setup'] = READY;
  guides.openEngineSetup('claude');
  await page.settle();
  assert.deepEqual(asked('/api/engines'), ['GET /api/engines/claude/setup']);
  assert.ok(asked('/api/onboarding').includes('GET /api/onboarding?recheck=1'));
});

test('the state word follows the fresh onboarding answer: setup says Ready, onboarding says signed-out', async () => {
  const guides = rig();
  page.answers['GET /api/engines/claude/setup'] = READY;
  page.answers['GET /api/onboarding'] = { ...STATUS, claude: { auth: 'signed-out', bin: 'claude' } };
  guides.openEngineSetup('claude');
  await page.settle();
  assert.equal($('#engine-setup-state').textContent, 'Not signed in');
});

test('the state word follows the fresh onboarding answer: setup says Sign in, onboarding says signed-in', async () => {
  const guides = rig();
  page.answers['GET /api/engines/claude/setup'] = { ...READY, ready: false, finding: { engine: 'claude', state: 'signin', reason: 'signed-out' } };
  guides.openEngineSetup('claude');
  await page.settle();
  assert.equal($('#engine-setup-state').textContent, 'Ready');
});

test('opening the dialog refreshes the onboarding state: a Sign in hint elsewhere goes away without Check again', async () => {
  let restored = 0;
  const guides = rig({ hints: new Map([['x', () => { restored += 1; }]]) });
  page.answers['GET /api/engines/claude/setup'] = READY;
  const before = asked('/api/onboarding').length;
  guides.openEngineSetup('claude');
  await page.settle();
  assert.equal(asked('/api/onboarding').length, before + 1);
  assert.deepEqual(asked('/api/onboarding').slice(before), ['GET /api/onboarding?recheck=1']);
  assert.ok(restored > 0);
});

test('the head holds the mark, the name and the state word; Docs, Close and Check again are in the foot, in that order', async () => {
  const guides = rig();
  page.answers['GET /api/engines/claude/setup'] = READY;
  guides.openEngineSetup('claude');
  await page.settle();
  const head = $('.dlg-head .card-head');
  assert.ok(head.querySelector('#engine-setup-mark .mdl-mark'));
  assert.equal(head.querySelector('#engine-setup-title').textContent, 'Claude Code');
  assert.deepEqual([head.querySelector('.mdl-st').className, head.querySelector('.mdl-st').textContent], ['mdl-st ok', 'Ready']);
  assert.equal($('.dlg-head #engine-setup-close'), null, 'Close left the head');
  const foot = [...$('.dlg-foot .stop-actions').children].map((n) => n.id);
  assert.deepEqual(foot, ['engine-setup-docs', 'engine-setup-close', 'engine-setup-check']);
  assert.match($('#engine-setup-modal').getAttribute('aria-describedby'), /engine-setup-state/);
});

test('Check again is a POST, then Getting started reads a plain GET; a 403 says why', async () => {
  const guides = rig();
  page.answers['GET /api/engines/claude/setup'] = MISSING;
  guides.openEngineSetup('claude');
  await page.settle();
  assert.equal(page.document.querySelectorAll('#engine-setup-guide .md-code button[aria-label="Copy command"]').length, 2);
  page.answers['POST /api/engines/claude/setup'] = READY;
  page.click($('#engine-setup-check'));
  await page.settle();
  assert.deepEqual(asked('/api/engines'), ['GET /api/engines/claude/setup', 'POST /api/engines/claude/setup']);
  assert.ok(asked('/api/onboarding').includes('GET /api/onboarding'));
  assert.equal(asked('/api/onboarding').filter((c) => c.includes('recheck')).length, 1, 'only the open asked for a recheck');
  page.answers['POST /api/engines/claude/setup'] = { status: 403, body: { error: 'An agent cannot run Check again.', code: 'ENGINE_CHECK_AGENT_BLOCKED' } };
  page.click($('#engine-setup-check'));
  await page.settle();
  assert.match($('#engine-setup-status').textContent, /^Couldn't check just now: /);
});

test('a restart-only finding hides Check again', async () => {
  const guides = rig();
  page.answers['GET /api/engines/claude/setup'] = RESTART;
  guides.openEngineSetup('claude');
  await page.settle();
  assert.equal($('#engine-setup-check').hidden, true);
  assert.equal($('#engine-setup-state').textContent, "Can't run");
  assert.equal(page.document.querySelectorAll('#engine-setup-guide .md-code').length, 0);
});

test('a Check again whose answer has no cli or missing finding drops the closed-notice key; a still-broken one does not', async () => {
  const guides = rig();
  page.window.localStorage.setItem(CLI_NOTICE_KEY, 'claude:not-found:');
  page.answers['GET /api/engines/claude/setup'] = MISSING;
  guides.openEngineSetup('claude');
  await page.settle();
  page.answers['POST /api/engines/claude/setup'] = MISSING;
  page.click($('#engine-setup-check'));
  await page.settle();
  assert.equal(page.window.localStorage.getItem(CLI_NOTICE_KEY), 'claude:not-found:');
  page.answers['POST /api/engines/claude/setup'] = READY;
  page.click($('#engine-setup-check'));
  await page.settle();
  assert.equal(page.window.localStorage.getItem(CLI_NOTICE_KEY), null);
});

test('a Check again that passes after its dialog was closed and reopened on another engine still clears the notice', async () => {
  const guides = rig();
  page.window.localStorage.setItem(CLI_NOTICE_KEY, 'claude:not-found:');
  page.answers['GET /api/engines/claude/setup'] = MISSING;
  page.answers['GET /api/engines/codex/setup'] = { ...READY, name: 'codex', bin: 'codex' };
  guides.openEngineSetup('claude');
  await page.settle();
  notify({ title: 'Claude Code cannot start', subject: 'cli-finding:claude' }, { doc: page.document });
  const noticeUp = () => page.document.querySelectorAll('[data-subject="cli-finding:claude"]').length;
  assert.equal(noticeUp(), 1);
  const [answer, release] = held(READY);
  page.answers['POST /api/engines/claude/setup'] = answer;
  page.click($('#engine-setup-check'));
  await page.settle();
  page.click($('#engine-setup-close'));
  guides.openEngineSetup('codex');
  await page.settle();
  release();
  await page.settle();
  assert.equal(page.window.localStorage.getItem(CLI_NOTICE_KEY), null);
  assert.equal(noticeUp(), 0);
});

test('when Check again goes away while it has focus, Close takes the focus, in a browser that blurs a disabled button too', async () => {
  const P = page.window.HTMLButtonElement.prototype;
  const d0 = Object.getOwnPropertyDescriptor(P, 'disabled');
  Object.defineProperty(P, 'disabled', { configurable: true, get() { return d0.get.call(this); },
    set(v) { if (v && this.ownerDocument.activeElement === this) this.blur(); d0.set.call(this, v); } });
  try {
    const guides = rig();
    page.answers['GET /api/engines/claude/setup'] = RESTART;
    guides.openEngineSetup('claude');
    await page.settle();
    assert.equal($('#engine-setup-check').hidden, true);
    assert.equal(page.document.activeElement, $('#engine-setup-close'));
  } finally { Object.defineProperty(P, 'disabled', d0); }
});
