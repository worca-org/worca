// test/ui-plugin-settings-errors.test.mjs — a failure inside the plugin Settings
// modal is reported INSIDE it, and the user's typing survives:
//   1. a rejected Save keeps the modal open and shows the error in it (it used
//      to close the modal and post the error on the Plugins page behind it);
//   2. a rejected profile Add re-asks with the typed id and the error, instead
//      of dropping both and posting the error behind the Settings modal;
//   3. a rejected profile Remove is reported in the Settings modal too.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { lastToast } from './helpers/feedback.mjs';
import { discardChanges, discardPrompt, openTypedForm, pressEscape } from './helpers/popups.mjs';
import { UNREACHABLE_DETAIL, UNREACHABLE_READ } from '../ui/public/action-errors.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

// Release each booted window after its test (see test/helpers/jsdom-release.mjs).
const trackDom = useDomRelease(afterEach);

const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));

const json = (body, status = 200) =>
  Promise.resolve({ ok: status < 400, status, json: async () => body });

// Boot app.js in jsdom with a controllable fetch (mirrors ui-plugin-connect).
async function boot(handlers) {
  const dom = trackDom(new JSDOM(readIndexHtml(), { url: 'http://localhost:4319/' }));
  const { window } = dom;
  window.Element.prototype.scrollIntoView = function () {};
  window.WebSocket = class {
    constructor() { this.readyState = 1; this._listeners = {}; }
    send() {} close() {}
    addEventListener(t, fn) { (this._listeners[t] ||= []).push(fn); }
  };
  window.fetch = (url, opts) => {
    const u = String(url);
    for (const [prefix, fn] of Object.entries(handlers)) {
      if (u.includes(prefix)) return fn(u, opts || {});
    }
    if (u.includes('/api/projects')) return json({ projects: [] });
    if (u.includes('/api/sources') && !u.includes('/call')) return json({ sources: [] });
    if (u.includes('/api/workflows')) return json({ workflows: [] });
    return json({ config: { steps: {}, customModels: [] }, models: [], efforts: [], branches: [] });
  };
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator', 'HTMLInputElement', 'HTMLSelectElement']) {
    try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch {}
  }
  globalThis.window = window; globalThis.document = window.document;
  await import(pathToFileURL(appPath).href + `?b=${Date.now()}_${Math.random()}`);
  await new Promise((r) => setTimeout(r, 0));
  return { window };
}

async function waitFor(fn, what, { timeoutMs = 3000, everyMs = 10 } = {}) {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

// Team policy › Configure… opens the plugin's Settings modal (LEAD-CALLS L2): the section's own delegated listener.
function openSettings(doc, name) {
  const btn = doc.createElement('button');
  btn.className = 'pl-policy-configure';
  btn.dataset.name = name;
  doc.querySelector('section[data-view="team-policy"]').appendChild(btn);
  btn.click();
}

const modalOpen = (doc, id) => !doc.getElementById(id).classList.contains('hidden');
const actionBtn = (doc, label) =>
  [...doc.querySelectorAll('#plugin-modal-actions button')].find((b) => b.textContent === label);

test('a rejected Save keeps the Settings modal open and shows the error inside it', async () => {
  let reject = true;
  const puts = [];
  const { window } = await boot({
    '/api/plugins/jira/config': (u, opts) => {
      if ((opts.method || 'GET') === 'PUT') {
        puts.push(JSON.parse(opts.body));
        return reject ? json({ error: 'sampleUrl must be an http(s) URL' }, 400) : json({ ok: true });
      }
      return json({
        sources: [{ id: 'jira', schema: [{ key: 'sampleUrl', type: 'text', label: 'Sample ticket URL' }], values: {} }],
        channels: [],
      });
    },
  });
  const doc = window.document;

  openSettings(doc, 'jira');
  await waitFor(() => modalOpen(doc, 'plugin-modal') && actionBtn(doc, 'Save'), 'the settings modal');
  const input = doc.querySelector('#plugin-modal-body input[data-key="sampleUrl"]');
  input.value = 'not a url';
  actionBtn(doc, 'Save').click();

  const err = await waitFor(() => {
    const e = doc.querySelector('#plugin-modal-body .pl-settings-err');
    return e && !e.hidden && e.textContent ? e : null;
  }, 'the in-modal error');
  assert.match(err.textContent, /sampleUrl must be an http\(s\) URL/);
  assert.ok(modalOpen(doc, 'plugin-modal'), 'the modal stays open');
  assert.equal(doc.querySelector('#plugin-modal-body input[data-key="sampleUrl"]').value, 'not a url',
    'the typed value is still there to correct');
  assert.equal(doc.getElementById('plugins-msg').textContent, '', 'nothing posted behind the modal');

  reject = false;
  input.value = 'https://tracker.example.com/browse/PROJ-1';
  actionBtn(doc, 'Save').click();
  await waitFor(() => !modalOpen(doc, 'plugin-modal'), 'the modal to close on success');
  assert.equal(lastToast(doc).title, 'Settings saved.');
  assert.equal(doc.getElementById('plugins-msg').textContent, '');
  assert.equal(puts.at(-1).values.sampleUrl, 'https://tracker.example.com/browse/PROJ-1');
});

test('a Save whose second form got no answer says to check what was changed, not that nothing was', async () => {
  const src = (id) => ({ id, schema: [{ key: 'url', type: 'text', label: 'URL' }], values: {} });
  const puts = [];
  const { window } = await boot({
    '/api/plugins/two/config': (u, opts) => {
      if ((opts.method || 'GET') !== 'PUT') return json({ sources: [src('a'), src('b')], channels: [] });
      puts.push(JSON.parse(opts.body).sourceId);
      return puts.length === 1 ? json({ ok: true }) : Promise.reject(new TypeError('Failed to fetch'));
    },
  });
  const doc = window.document;
  openSettings(doc, 'two');
  await waitFor(() => modalOpen(doc, 'plugin-modal') && actionBtn(doc, 'Save'), 'the settings modal');
  actionBtn(doc, 'Save').click();
  const err = await waitFor(() => doc.querySelector('#plugin-modal-body .pl-settings-err:not([hidden])'), 'the in-modal error');
  assert.deepEqual([puts, err.textContent], [['a', 'b'], UNREACHABLE_DETAIL]);
  assert.doesNotMatch(err.textContent, /Nothing/, 'the first form is saved');
});

test('Escape or Cancel while Save or Connect is out stops it: no question, the next form is not written, no source is connected', async () => {
  const puts = [];
  const releases = [];
  const src = (id) => ({ id, schema: [{ key: 'url', type: 'text', label: 'URL' }], values: {} });
  let connects = 0;
  const { window } = await boot({
    '/api/plugins/two/config': (u, opts) => {
      if ((opts.method || 'GET') !== 'PUT') return json({ sources: [src('a'), src('b')], channels: [] });
      puts.push(JSON.parse(opts.body).sourceId);
      return new Promise((r) => { releases.push(r); }).then(() => json({ ok: true }));
    },
    '/api/sources/call': () => { connects += 1; return json({ ok: true, result: { ok: true } }); },
  });
  const doc = window.document;
  const ticks = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); };
  for (const [label, leave] of [['Save', () => pressEscape(window)], ['Connect', () => pressEscape(window)], ['Save', () => actionBtn(doc, 'Cancel').click()]]) {
    puts.length = 0;
    openSettings(doc, 'two');
    await waitFor(() => modalOpen(doc, 'plugin-modal') && actionBtn(doc, 'Save'), 'the settings modal');
    const input = doc.querySelector('#plugin-modal-body input[data-key="url"]');
    input.value = 'https://a.example';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    actionBtn(doc, label).click();
    await ticks();
    assert.deepEqual(puts, ['a'], `${label}: the first form is being saved`);
    leave();
    assert.equal(discardPrompt(doc), null, `${label}: a question would let the rest go out behind it`);
    assert.equal(modalOpen(doc, 'plugin-modal'), false);
    releases.shift()();
    await ticks();
    assert.deepEqual(puts, ['a'], `${label}: the second form was never written`);
    assert.equal(connects, 0);
  }
  assert.doesNotMatch(doc.getElementById('toasts')?.textContent || '', /Settings saved/, 'half a save is not called saved');
});

test('Save or Connect pressed while the settings are being saved does nothing: each form is written once, one toast', async () => {
  const puts = [];
  const releases = [];
  const src = (id) => ({ id, schema: [{ key: 'url', type: 'text', label: 'URL' }], values: {} });
  let connects = 0;
  const { window } = await boot({
    '/api/plugins/two/config': (u, opts) => {
      if ((opts.method || 'GET') !== 'PUT') return json({ sources: [src('a'), src('b')], channels: [] });
      puts.push(JSON.parse(opts.body).sourceId);
      return new Promise((r) => { releases.push(r); }).then(() => json({ ok: true }));
    },
    '/api/sources/call': () => { connects += 1; return json({ ok: true, result: { ok: true } }); },
  });
  const doc = window.document;
  const ticks = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); };
  openSettings(doc, 'two');
  await waitFor(() => modalOpen(doc, 'plugin-modal') && actionBtn(doc, 'Save'), 'the settings modal');
  for (const label of ['Save', 'Save', 'Connect']) actionBtn(doc, label).click();
  await ticks();
  assert.deepEqual(puts, ['a']);
  while (releases.length) { releases.shift()(); await ticks(); }
  assert.deepEqual([puts, connects, modalOpen(doc, 'plugin-modal')], [['a', 'b'], 0, false]);
  assert.deepEqual([...doc.querySelectorAll('#toasts .toast .tt')].map((t) => t.textContent), ['Settings saved.']);
});

test('plugin settings and their own Save: opened again meanwhile they show what was saved; text typed since the press keeps the dialog open', async () => {
  let url = 'https://old.example';
  let land;
  const { window } = await boot({
    '/api/plugins/jira/config': (u, opts) => {
      if ((opts.method || 'GET') !== 'PUT') return json({ sources: [{ id: 'jira', schema: [{ key: 'url', type: 'text', label: 'URL' }], values: { url } }], channels: [] });
      return new Promise((r) => { land = () => { url = JSON.parse(opts.body).values.url; r(); }; }).then(() => json({ ok: true }));
    },
  });
  const doc = window.document;
  const ticks = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); };
  const field = () => doc.querySelector('#plugin-modal-body input[data-key="url"]');
  const typeUrl = (value) => { field().value = value; field().dispatchEvent(new window.Event('input', { bubbles: true })); };
  openSettings(doc, 'jira');
  await waitFor(() => modalOpen(doc, 'plugin-modal') && field(), 'the settings modal');
  typeUrl('https://new.example');
  actionBtn(doc, 'Save').click();
  await ticks();
  actionBtn(doc, 'Cancel').click();
  openSettings(doc, 'jira');
  await ticks();
  land();
  await waitFor(() => modalOpen(doc, 'plugin-modal'), 'the settings modal, again');
  assert.equal(field().value, 'https://new.example');

  typeUrl('https://third.example');
  actionBtn(doc, 'Save').click();
  await ticks();
  typeUrl('https://typed-since.example');
  land();
  await ticks();
  assert.deepEqual([url, modalOpen(doc, 'plugin-modal'), field().value], ['https://third.example', true, 'https://typed-since.example']);
  assert.match(doc.querySelector('.pl-settings-err').textContent, /^Saved, without what you changed meanwhile/);
  actionBtn(doc, 'Save').click();
  await ticks();
  land();
  await ticks();
  assert.deepEqual([url, modalOpen(doc, 'plugin-modal')], ['https://typed-since.example', false]);
});

test('a refused Save of untouched plugin settings leaves nothing to discard: another profile opens without a question', async () => {
  const reads = [];
  const { window } = await boot({
    '/api/plugins/jira/config': (u, opts) => ((opts.method || 'GET') === 'PUT' ? json({ error: 'disk full' }, 500)
      : reads.push(u) && json({ sources: [{ id: 'jira', multiProfile: true, profile: 'a', profiles: ['a', 'b'], schema: [{ key: 'url', type: 'text', label: 'URL' }], values: { url: 'https://old.example' } }], channels: [] })),
  });
  const doc = window.document;
  openSettings(doc, 'jira');
  await waitFor(() => modalOpen(doc, 'plugin-modal') && doc.querySelector('.pl-profile-sel'), 'the settings modal');
  actionBtn(doc, 'Save').click();
  await waitFor(() => /disk full/.test(doc.querySelector('.pl-settings-err').textContent), 'the refusal');
  const sel = doc.querySelector('.pl-profile-sel');
  sel.value = 'b';
  sel.dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => /profile=b/.test(reads.at(-1)), 'the other profile, asked for at once');
});

// The dialog is gone, so its error line is too: what a Save or a Connect did after that is a toast.
test('a Save or Connect whose dialog was closed says what became of it: saved in part, refused, or saved', async () => {
  const src = (id) => ({ id, schema: [{ key: 'url', type: 'text', label: 'URL' }], values: {} });
  const saved = { ok: true };
  const refused = { error: 'url must be an http(s) URL' };
  for (const { label, sources = ['a', 'b'], leave = 'Escape', answers, sent, toast } of [
    { label: 'Save', answers: [saved], sent: ['a'], toast: ['warn', 'Settings of two were saved in part', '1 of 2 groups was saved before the dialog closed.'] },
    { label: 'Save', leave: 'Cancel', answers: [saved], sent: ['a'], toast: ['warn', 'Settings of two were saved in part', '1 of 2 groups was saved before the dialog closed.'] },
    { label: 'Connect', answers: [saved], sent: ['a'], toast: ['warn', 'Settings of two were saved in part', '1 of 2 groups was saved before the dialog closed.'] },
    { label: 'Save', answers: [refused], sent: ['a'], toast: ['err', 'Settings of two were not saved', refused.error] },
    { label: 'Connect', sources: ['a'], answers: [refused], sent: ['a'], toast: ['err', 'Settings of two were not saved', refused.error] },
    { label: 'Save', sources: ['a'], answers: [null], sent: ['a'], toast: ['err', 'Settings of two may not have been saved', UNREACHABLE_DETAIL] },
    { label: 'Save', sources: ['a'], answers: [saved], sent: ['a'], toast: ['ok', 'Settings saved.', ''] },
    { label: 'Connect', sources: ['a'], answers: [saved], sent: ['a'], toast: ['ok', 'Settings saved.', ''] },
    // The first form went through while the dialog stood; the second one's refusal came after it closed.
    { label: 'Save', leaveAt: 1, answers: [saved, refused], sent: ['a', 'b'], toast: ['err', 'Settings of two were saved in part', `1 of 2 groups was saved. ${refused.error}`] },
  ].map((row) => ({ ...row, answers: row.answers.map((a, i) => ({ a, leaves: i === (row.leaveAt || 0) })) }))) {
    const puts = [];
    const releases = [];
    let connects = 0;
    const { window } = await boot({
      '/api/plugins/two/config': (u, opts) => {
        if ((opts.method || 'GET') !== 'PUT') return json({ sources: sources.map(src), channels: [] });
        puts.push(JSON.parse(opts.body).sourceId);
        return new Promise((r) => { releases.push(r); });
      },
      '/api/sources/call': () => { connects += 1; return json({ ok: true, result: { ok: true } }); },
    });
    const doc = window.document;
    const ticks = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); };
    openSettings(doc, 'two');
    await waitFor(() => modalOpen(doc, 'plugin-modal') && actionBtn(doc, 'Save'), 'the settings modal');
    actionBtn(doc, label).click();
    await ticks();
    for (const { a, leaves } of answers) {
      if (leaves) { if (leave === 'Cancel') actionBtn(doc, 'Cancel').click(); else pressEscape(window); }
      releases.shift()(a ? json(a, a === saved ? 200 : 400) : Promise.reject(new TypeError('Failed to fetch')));
      await ticks();
    }
    const name = `${label}, ${leave}, ${sources.length} form(s): ${toast[1]}`;
    assert.equal(modalOpen(doc, 'plugin-modal'), false, name);
    assert.deepEqual([puts, connects], [sent, 0], name);
    const t = lastToast(doc);
    assert.deepEqual([t?.tone, t?.title, t?.detail || ''], toast, name);
    assert.equal(doc.querySelectorAll('#toasts .toast').length, 1, name);
  }
});

test('an edit Connect saved is not asked about; one made while the write is out, or while it waits for a sign-in, is', async () => {
  let gate = Promise.resolve();             // a write is answered once it opens
  let puts = 0;
  let refused = false;
  const { window } = await boot({
    '/api/plugins/jira/config': (u, opts) => ((opts.method || 'GET') === 'PUT' ? (puts += 1, gate.then(() => (refused ? json({ error: 'no such site' }, 400) : json({ ok: true }))))
      : json({ sources: [{ id: 'jira', multiProfile: true, profile: 'work', profiles: [{ id: 'work', label: 'Work' }, { id: 'home', label: 'Home' }],
        schema: [{ key: 'url', type: 'text', label: 'URL' }], values: {} }], channels: [] })),
    '/api/sources/call': () => json({ ok: true, result: { ok: false, pending: true, message: 'Finish the sign-in in your browser' } }),
  });
  const doc = window.document;
  const profileAsks = async (why) => {
    const profile = doc.querySelector('.pl-profile-sel');
    profile.value = 'home';
    profile.dispatchEvent(new window.Event('change', { bubbles: true }));
    await waitFor(() => modalOpen(doc, 'confirm-modal'), why);
    doc.getElementById('confirm-cancel').click();
  };
  const typeUrl = (value) => {
    const input = doc.querySelector('#plugin-modal-body input[data-key="url"]');
    input.value = value;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  const signingIn = () => waitFor(() => /Finish the sign-in/.test(doc.querySelector('.pl-connect-slot').textContent), 'the sign-in line');
  const open = async () => {
    openSettings(doc, 'jira');
    await waitFor(() => modalOpen(doc, 'plugin-modal') && actionBtn(doc, 'Connect'), 'the settings modal');
  };
  const asked = async () => {
    pressEscape(window);
    const prompt = !!discardPrompt(doc);
    if (prompt) discardChanges(doc);
    await waitFor(() => !modalOpen(doc, 'plugin-modal'), 'the modal to close');
    return prompt;
  };
  await open();
  actionBtn(doc, 'Connect').click();
  await signingIn();
  typeUrl('https://late.example');
  assert.equal(await asked(), true, 'nothing is being written: the edit is the person\'s to give up');

  await open();
  typeUrl('https://saved.example');
  actionBtn(doc, 'Connect').click();
  await signingIn();
  assert.equal(await asked(), false, 'Connect saved it: nothing is left to lose');

  await open();
  typeUrl('https://saved.example');
  let release;
  gate = new Promise((r) => { release = r; });
  const before = puts;
  actionBtn(doc, 'Connect').click();
  await waitFor(() => puts > before, 'the write to go out');
  await profileAsks('another profile to ask while the write is out');
  typeUrl('');
  release();
  await signingIn();
  assert.equal(await asked(), true, 'changed while the write was out, back to what it was before: not saved');

  await open();
  typeUrl('https://saved.example');
  gate = new Promise((r) => { release = r; });
  const sent = puts;
  actionBtn(doc, 'Save').click();
  await waitFor(() => puts > sent, 'the write to go out');
  typeUrl('https://during.example');
  release();
  await waitFor(() => /without what you changed meanwhile/.test(doc.querySelector('#plugin-modal-body .pl-settings-err').textContent), 'Save to say what it left out');
  actionBtn(doc, 'Save').click();
  await waitFor(() => !modalOpen(doc, 'plugin-modal'), 'the second Save to close the modal');

  await open();
  typeUrl('https://refused.example');
  refused = true;
  actionBtn(doc, 'Save').click();
  await waitFor(() => { const e = doc.querySelector('#plugin-modal-body .pl-settings-err'); return e && !e.hidden && e.textContent; }, 'the refusal');
  await profileAsks('another profile to ask too');
  assert.equal(await asked(), true, 'refused: still not saved');
});

test('Connect of a closed dialog stops asking; a check that got no answer says to try again', async () => {
  const asked = [];
  let answer = null;
  const { window } = await boot({
    '/api/plugins/two/config': (u, opts) => ((opts.method || 'GET') === 'PUT' ? json({ ok: true })
      : json({ sources: ['a', 'b'].map((id) => ({ id, schema: [{ key: 'url', type: 'text', label: 'URL' }], values: {} })), channels: [] })),
    '/api/sources/call': (u, opts) => { asked.push(JSON.parse(opts.body).sourceId); return new Promise((done, lost) => { answer = { done, lost }; }); },
  });
  const doc = window.document;
  const ticks = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); };
  const connect = async () => {
    openSettings(doc, 'two');
    await waitFor(() => modalOpen(doc, 'plugin-modal') && actionBtn(doc, 'Connect'), 'the settings modal');
    actionBtn(doc, 'Connect').click();
    await waitFor(() => asked.length, 'the first check');
  };
  await connect();
  const slot = doc.querySelector('.pl-connect-slot');
  answer.lost(new TypeError('Failed to fetch'));
  await ticks();
  assert.ok(slot.textContent.includes(UNREACHABLE_READ), slot.textContent);
  pressEscape(window);
  answer.done(json({ ok: true, result: { ok: true } }));
  await ticks();
  asked.length = 0;
  await connect();
  pressEscape(window);
  assert.equal(modalOpen(doc, 'plugin-modal'), false);
  answer.done(json({ ok: true, result: { ok: true } }));
  await ticks();
  assert.deepEqual(asked, ['a'], 'the next source is never asked for a dialog nobody sees');
});

test('a profile being added or removed holds the Settings modal: no way out until the answer, and one request', async () => {
  for (const { opener, answer, refusal } of [
    { opener: '.pl-profile-add', answer: async (doc) => { type(doc, 'confirm-f-id', 'home'); }, refusal: null },
    { opener: '.pl-profile-del', answer: async () => {}, refusal: 'profile is locked by the team policy' },
  ]) {
    const calls = [];
    let release;
    const { window } = await boot({
      '/api/plugins/jira/profiles': (u, opts) => { calls.push(opts.method); return new Promise((r) => { release = r; }); },
      '/api/plugins/jira/config': () => multiProfileConfig(),
    });
    const doc = window.document;
    const ticks = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); };
    openSettings(doc, 'jira');
    await waitFor(() => modalOpen(doc, 'plugin-modal') && doc.querySelector(opener), 'the settings modal');
    const typed = doc.querySelector('#plugin-modal-body input[data-key="sampleUrl"]');
    typed.value = 'https://typed.example';
    typed.dispatchEvent(new window.Event('input', { bubbles: true }));
    doc.querySelector(opener).click();
    await waitFor(() => modalOpen(doc, 'confirm-modal'), 'the question');
    await answer(doc);
    doc.getElementById('confirm-ok').click();
    await waitFor(() => calls.length === 1, 'the request');
    await ticks();
    for (const leave of [() => pressEscape(window), () => doc.getElementById('plugin-modal-close').click(), () => actionBtn(doc, 'Cancel').click(), () => doc.querySelector(opener).click()]) {
      leave();
      await ticks();
      assert.deepEqual([discardPrompt(doc), modalOpen(doc, 'plugin-modal'), modalOpen(doc, 'confirm-modal')], [null, true, false], opener);
    }
    assert.equal(calls.length, 1, opener);
    release(refusal ? json({ error: refusal }, 409) : json({ ok: true, profile: { id: 'home' } }));
    await ticks();
    assert.equal(modalOpen(doc, 'plugin-modal'), true, 'the Settings modal stays, or opens on the new profile');
    if (refusal) assert.equal(doc.querySelector('.pl-settings-err').textContent, refusal);
    actionBtn(doc, 'Cancel').click();
    assert.equal(modalOpen(doc, 'plugin-modal'), false, 'the answer frees the way out');
  }
});

// The prompt's required-field guard listens for `input`; a bare .value write
// would leave Create disabled.
function type(doc, id, value) {
  const inp = doc.getElementById(id);
  inp.value = value;
  inp.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true }));
}

const multiProfileConfig = () => json({
  sources: [{
    id: 'jira', multiProfile: true, profile: 'work', profiles: [{ id: 'work', label: 'Work' }],
    schema: [{ key: 'sampleUrl', type: 'text', label: 'Sample ticket URL' }], values: {},
  }],
  channels: [],
});

test('a rejected profile Add re-asks with the typed id and the error; nothing lands behind the modal', async () => {
  const posts = [];
  const { window } = await boot({
    '/api/plugins/jira/profiles': (u, opts) => {
      const body = JSON.parse(opts.body);
      posts.push(body);
      return body.id === 'Bad Id'
        ? json({ error: 'profile id must be lowercase letters, digits and dashes' }, 400)
        : json({ ok: true, profile: { id: body.id } });
    },
    '/api/plugins/jira/config': () => multiProfileConfig(),
  });
  const doc = window.document;

  openSettings(doc, 'jira');
  await waitFor(() => modalOpen(doc, 'plugin-modal') && doc.querySelector('.pl-profile-add'), 'the settings modal');
  doc.querySelector('.pl-profile-add').click();
  await waitFor(() => modalOpen(doc, 'confirm-modal'), 'the New profile prompt');
  type(doc, 'confirm-f-id', 'Bad Id');
  type(doc, 'confirm-f-label', 'My label');
  doc.getElementById('confirm-ok').click();

  await waitFor(() => posts.length === 1 && modalOpen(doc, 'confirm-modal')
    && doc.getElementById('confirm-f-id'), 'the prompt to re-open');
  assert.match(doc.getElementById('confirm-message').textContent, /profile id must be lowercase letters/);
  assert.equal(doc.getElementById('confirm-message').hidden, false);
  assert.ok(doc.getElementById('confirm-message').classList.contains('err'),
    'the re-ask message is rendered in the error colour, not grey');
  assert.equal(doc.getElementById('confirm-f-id').value, 'Bad Id', 'the typed id survives');
  assert.equal(doc.getElementById('confirm-f-label').value, 'My label', 'the typed label survives');
  assert.ok(modalOpen(doc, 'plugin-modal'), 'the Settings modal is still open underneath');
  assert.equal(doc.getElementById('plugins-msg').textContent, '', 'nothing posted behind the modal');

  type(doc, 'confirm-f-id', 'good-id');
  doc.getElementById('confirm-ok').click();
  await waitFor(() => posts.length === 2 && !modalOpen(doc, 'confirm-modal'), 'the second attempt');
  assert.deepEqual(posts[1], { sourceId: 'jira', id: 'good-id', label: 'My label' });
  assert.equal(doc.getElementById('plugins-msg').textContent, '');
  // The confirm modal is shared: the err tone must be dropped when the prompt
  // closes, so the next ordinary confirm is not painted red.
  assert.equal(doc.getElementById('confirm-message').classList.contains('err'), false,
    'the err tone is cleared when the prompt closes');
  await waitFor(() => modalOpen(doc, 'plugin-modal') && doc.querySelector('.pl-profile-del'),
    'the settings modal to re-open after a successful add');
  doc.querySelector('.pl-profile-del').click();
  await waitFor(() => modalOpen(doc, 'confirm-modal'), 'an ordinary confirm');
  assert.equal(doc.getElementById('confirm-message').classList.contains('err'), false,
    'an ordinary confirm is not toned as an error');
});

test('a rejected profile Remove is reported inside the Settings modal', async () => {
  const { window } = await boot({
    '/api/plugins/jira/profiles/': () => json({ error: 'profile is locked by the team policy' }, 409),
    '/api/plugins/jira/config': () => multiProfileConfig(),
  });
  const doc = window.document;

  openSettings(doc, 'jira');
  await waitFor(() => modalOpen(doc, 'plugin-modal') && doc.querySelector('.pl-profile-del'), 'the settings modal');
  doc.querySelector('.pl-profile-del').click();
  await waitFor(() => modalOpen(doc, 'confirm-modal'), 'the delete confirmation');
  doc.getElementById('confirm-ok').click();

  const err = await waitFor(() => {
    const e = doc.querySelector('#plugin-modal-body .pl-settings-err');
    return e && !e.hidden && e.textContent ? e : null;
  }, 'the in-modal error');
  assert.match(err.textContent, /profile is locked by the team policy/);
  assert.ok(err.classList.contains('hint') && err.classList.contains('err'),
    'the in-modal error line carries hint+err so it picks up the error colour');
  assert.ok(modalOpen(doc, 'plugin-modal'));
  assert.equal(doc.getElementById('plugins-msg').textContent, '', 'nothing posted behind the modal');
});

test('plugin settings read while the person typed in a dialog opened since do not open over it', async () => {
  let release;
  const { window } = await boot({ '/api/plugins/jira/config': () => new Promise((r) => { release = () => r({ ok: true, status: 200,
    json: async () => ({ sources: [{ id: 'jira', schema: [{ key: 'url', type: 'text', label: 'URL' }], values: {} }], channels: [] }) }); }) });
  const doc = window.document;
  openSettings(doc, 'jira');
  await waitFor(() => release, 'the settings read');
  const form = openTypedForm(doc);
  release();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(modalOpen(doc, 'plugin-modal'), false);
  form.close();
  openSettings(doc, 'jira');
  release();
  await waitFor(() => modalOpen(doc, 'plugin-modal'), 'the settings, with nothing in the way');
});
