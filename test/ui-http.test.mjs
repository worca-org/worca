// test/ui-http.test.mjs — the browser's one way to ask the server for JSON: what goes out, what a caller gets back for
// an answer, a refusal, a dropped connection and an abort, and the words people read for each. Then the page's own helpers on
// top of it, each with the shape its callers read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { jsonFetch, jsonResult, safeJson, refusalText } from '../ui/public/http.mjs';
import { actionError, httpError, UNREACHABLE_DETAIL, UNREACHABLE_READ } from '../ui/public/action-errors.mjs';
import { mountHouseBrief } from '../ui/public/house-brief-view.mjs';
import { makePanel } from './helpers/ask-panel-harness.mjs';
import { lastToast } from './helpers/feedback.mjs';
import { loadPreview } from '../ui/public/artifacts/stage.mjs';
import { jsonFetcher } from '../ui/public/requirements-attach/entries.mjs';
import { fetchJson } from '../ui/public/settings-network-proxy.mjs';
import { createChangesKind } from '../ui/public/tool-changes.mjs';

/** A fetch that answers `status` with what `json` gives (a value, or a function that may throw), and keeps each call. */
function answering(status, json) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, json: async () => (typeof json === 'function' ? json() : json) };
  };
  return { fetch, calls };
}
const failing = (err) => ({ fetch: async () => { throw err; } });
const aborted = () => Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
const emptyBody = () => JSON.parse('');

test('an answer: jsonFetch gives the body, jsonResult the body beside its status', async () => {
  const { fetch, calls } = answering(201, { id: 7 });
  assert.deepEqual(await jsonFetch('POST', '/api/x', { a: 1 }, { fetch }), { id: 7 });
  assert.deepEqual(await jsonResult('POST', '/api/x', { a: 1 }, { fetch }), { ok: true, status: 201, data: { id: 7 } });
  assert.deepEqual(calls[0], { url: '/api/x', init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"a":1}' } });
  assert.deepEqual(calls[1], calls[0], 'both ask in the same way');
});

test('a refusal: jsonFetch throws the server\'s words with its status, code and body; jsonResult hands the body on', async () => {
  const body = { error: 'Another move is running', code: 'MOVE_BUSY', status: { mode: 'moving' } };
  const { fetch } = answering(409, body);
  await assert.rejects(jsonFetch('POST', '/api/x', {}, { fetch }), (e) => {
    assert.deepEqual([e.message, e.status, e.code, e.data], ['Another move is running', 409, 'MOVE_BUSY', body]);
    return true;
  });
  assert.deepEqual(await jsonResult('POST', '/api/x', {}, { fetch }), { ok: false, status: 409, data: body });
});

test('an empty, a broken and a null answer all read as {}', async () => {
  for (const json of [emptyBody, () => JSON.parse('<html>'), null]) {
    assert.deepEqual(await jsonFetch('GET', '/x', null, answering(200, json)), {});
    assert.deepEqual(await jsonResult('GET', '/x', null, answering(502, json)), { ok: false, status: 502, data: {} });
    await assert.rejects(jsonFetch('GET', '/x', null, answering(502, json)), { message: 'The server answered 502.', status: 502 });
    assert.deepEqual(await safeJson({ json: async () => (typeof json === 'function' ? json() : json) }), {});
  }
  assert.deepEqual(await safeJson({ json: async () => ({ a: 1 }) }), { a: 1 });
});

test('a dropped connection says once that the server could not be reached', async () => {
  const cause = new TypeError('Failed to fetch');
  await assert.rejects(jsonFetch('GET', '/x', null, failing(cause)), { message: UNREACHABLE_READ, status: 0 });
  await assert.rejects(jsonFetch('POST', '/x', null, failing(cause)), (e) => {
    assert.deepEqual([e.message, e.status, e.cause], [UNREACHABLE_DETAIL, 0, cause]);
    assert.deepEqual(actionError('stop the run', e), { tone: 'err', title: 'Could not stop the run', detail: UNREACHABLE_DETAIL });
    assert.equal(actionError('undo the archive', e, { next: 'Restore them by hand.' }).detail,
      "Worca's server could not be reached. Restore them by hand.");
    return true;
  });
  // No words in the result itself: each caller puts refusalText where its own readers look.
  assert.deepEqual(await jsonResult('GET', '/x', null, failing(cause)), { ok: false, status: 0, data: {} });
});

test('an abort passes through jsonFetch as it is; jsonResult marks it when asked', async () => {
  const stop = aborted();
  await assert.rejects(jsonFetch('GET', '/x', null, failing(stop)), (e) => e === stop);
  assert.deepEqual(await jsonResult('GET', '/x', null, { ...failing(stop), aborted: true }), { ok: false, status: 0, data: {}, aborted: true });
  assert.deepEqual(await jsonResult('GET', '/x', null, failing(stop)), { ok: false, status: 0, data: {} });
  assert.deepEqual(await jsonResult('GET', '/x', null, { ...failing(new TypeError('Load failed')), aborted: true }), { ok: false, status: 0, data: {} },
    'only an abort is marked');
  // Cut off while the body was coming in: an abort too, never an empty answer.
  const cut = answering(200, () => { throw stop; });
  await assert.rejects(jsonFetch('GET', '/x', null, cut), (e) => e === stop);
  assert.equal((await jsonResult('GET', '/x', null, { ...cut, aborted: true })).aborted, true);
});

test('no body: no body and no content type go out; the caller\'s headers and signal always do', async () => {
  const { signal } = new AbortController();
  const { fetch, calls } = answering(200, {});
  await jsonFetch('GET', '/x', undefined, { fetch });
  await jsonFetch('DELETE', '/x', null, { fetch, signal });
  await jsonFetch('GET', '/x', null, { fetch, headers: { 'x-key': 'k' } });
  await jsonFetch('PUT', '/x', { on: false }, { fetch, headers: { 'x-key': 'k' } });
  assert.deepEqual(calls.map((c) => c.init), [
    { method: 'GET' },
    { method: 'DELETE', signal },
    { method: 'GET', headers: { 'x-key': 'k' } },
    { method: 'PUT', headers: { 'Content-Type': 'application/json', 'x-key': 'k' }, body: '{"on":false}' },
  ]);
});

test('with no fetch of its own the call uses the page\'s fetch of that moment', async () => {
  const before = globalThis.fetch;
  try {
    globalThis.fetch = answering(200, { from: 'the page' }).fetch;
    assert.deepEqual(await jsonFetch('GET', '/x'), { from: 'the page' });
    globalThis.fetch = answering(200, { from: 'a later one' }).fetch;
    assert.deepEqual((await jsonResult('GET', '/x')).data, { from: 'a later one' });
  } finally { globalThis.fetch = before; }
});

test('refusalText: the server\'s words, else its number, else that it could not be reached', () => {
  assert.equal(refusalText(409, { error: 'Busy' }), 'Busy');
  assert.equal(refusalText(500, {}), 'The server answered 500.');
  assert.equal(refusalText(500, null), 'The server answered 500.');
  assert.equal(refusalText(0, {}), UNREACHABLE_DETAIL);
  assert.equal(refusalText(0, {}, 'PUT'), UNREACHABLE_DETAIL);
  assert.equal(refusalText(0, {}, 'GET'), UNREACHABLE_READ, 'nothing to check after a read');
  assert.equal(httpError({ status: 500 }, null).message, refusalText(500), 'an error and a result word a refusal the same way');
});

test('House brief: an answer that holds no brief keeps the pins on screen, so the next Pin cannot save over the stored ones', async () => {
  const { window } = new JSDOM('<div id="host"></div>');
  const host = window.document.getElementById('host');
  const sent = [];
  const view = { summary: '', brief: '# House brief', words: 3, budget: 2000, sources: [{ kind: 'memory', label: 'Memory', files: 1, readAt: '2026-10-18T12:02:00.000Z' }], pinned: ['Keep 4px corners.'] };
  let answer = view;
  mountHouseBrief(host, { projectKey: 'p', fetchFn: async (url, init) => {
    if (init.method === 'PUT') sent.push(JSON.parse(init.body).pinned);
    return { ok: true, status: 200, json: async () => answer };
  } });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const pins = () => [...host.querySelectorAll('.hb-pin-text')].map((n) => n.textContent);
  await settle();
  assert.deepEqual(pins(), ['Keep 4px corners.']);
  const pin = async (line) => { host.querySelector('.hb-pin-input').value = line; host.querySelector('.hb-pin-add').click(); await settle(); };
  answer = {};
  await pin('Use tokens.');
  assert.deepEqual(pins(), ['Keep 4px corners.']);
  assert.match(host.querySelector('.card-alert').textContent, /Pinned lines not saved/);
  await pin('Use tokens.');
  assert.deepEqual(sent, [['Keep 4px corners.', 'Use tokens.'], ['Keep 4px corners.', 'Use tokens.']]);
});

test('attached requirements: a refusal is its number alone, with the server\'s answer beside it', async () => {
  const { fetch, calls } = answering(409, { error: 'the feature moved', code: 'MOVED' });
  await assert.rejects(jsonFetcher(fetch)('/api/requirements/search', { method: 'POST', body: { q: 'a' } }),
    (e) => e.message === 'HTTP 409' && e.status === 409 && e.data.code === 'MOVED');
  assert.deepEqual([calls[0].init.method, calls[0].init.body], ['POST', '{"q":"a"}']);
});

test('the network card and the setup assistant: a key goes out as a header, a refusal comes back, a dropped connection throws', async (t) => {
  const page = globalThis.fetch;
  t.after(() => { globalThis.fetch = page; });
  const refused = answering(401, { error: 'the key was refused' });
  globalThis.fetch = refused.fetch;
  assert.deepEqual(await fetchJson('/api/providers/openai/models', { headers: { 'X-Key': 'k' } }), { ok: false, status: 401, data: { error: 'the key was refused' } });
  assert.deepEqual(refused.calls, [{ url: '/api/providers/openai/models', init: { method: 'GET', headers: { 'X-Key': 'k' } } }]);
  globalThis.fetch = failing(new TypeError('Failed to fetch')).fetch;
  await assert.rejects(fetchJson('/api/settings'), { message: UNREACHABLE_READ });
  await assert.rejects(fetchJson('/api/settings', { method: 'POST', body: {} }), { message: UNREACHABLE_DETAIL });
  await assert.rejects(fetchJson('/api/proxy/test', { method: 'POST', body: {}, asks: true }), { message: UNREACHABLE_READ }, 'a test stores nothing');
});

test('Changes: a folder that is gone closes the tab, any other refusal shows the server\'s words; a tab that left shows and closes nothing', async () => {
  const doc = new JSDOM('<div id="host"></div>').window.document;
  const host = doc.getElementById('host');
  const tab = { id: 't', scope: { type: 'project', id: 'p' }, state: {} };
  const draw = async (body, { leaves = false } = {}) => {
    let mounted = true;
    const closed = [];
    const api = { tab: () => tab, isMounted: () => mounted, scopeFor: (x) => x.scope, setTabState: () => {}, close: (id) => closed.push(id) };
    const { fetch } = answering(404, () => { mounted = !leaves; return body; });
    await createChangesKind({ doc, fetch }).mount(tab, host, api);
    await new Promise((r) => setTimeout(r, 0));
    return [closed, host.querySelector('.tool-error')?.textContent ?? null];
  };
  const gone = { error: 'gone', code: 'SCOPE_GONE' };
  assert.deepEqual(await draw(gone), [['t'], null]);
  assert.deepEqual(await draw({ error: 'git could not read the folder' }), [[], 'git could not read the folder']);
  assert.deepEqual(await draw(gone, { leaves: true }), [[], null]);
});

test('Chats: a group change says the server\'s words, or that the server could not be reached', async () => {
  const at = new Date(2026, 9, 25, 12, 0, 0);
  const chat = { id: 'ask_00000003', title: 'Ship notes', createdAt: at.toISOString(), updatedAt: at.toISOString(), totals: {}, scope: null, groupId: 'askg_00000001' };
  let next = null;   // what archiving the group answers; null: the connection drops
  const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const { doc, panel, tick, flush } = makePanel({ innerWidth: 1600, now: () => at.getTime(), fetchHandler: (url, init = {}) => {
    if (url.endsWith('/archive')) { if (!next) throw new TypeError('Failed to fetch'); return reply(...next); }
    if (url === '/api/ask/groups') return reply(200, { groups: [{ id: 'askg_00000001', name: 'Release prep', count: 1 }] });
    if (url.startsWith('/api/ask/threads?')) return reply(200, { threads: [chat], cursor: null, total: 1, counts: { all: 1, needs: 0, archived: 0 } });
    return reply(200, {});
  } });
  const settle = async () => { for (let i = 0; i < 4; i += 1) await tick(); flush(); };
  panel.open({ threadId: null });
  await settle();
  const archive = async (answer) => {
    next = answer;
    doc.querySelector('.runs-item[data-row-key="cgroup:askg_00000001"] .runs-more').click();
    [...doc.querySelectorAll('.wfv-menu [role="menuitem"]')].find((b) => b.textContent.includes('Archive group')).click();
    await settle();
    const { tone, title, detail } = lastToast(doc);
    return [tone, title, detail];
  };
  assert.deepEqual(await archive([409, { error: 'a chat of this group is answering' }]), ['err', 'Could not archive the group', 'a chat of this group is answering']);
  assert.deepEqual(await archive([502, {}]), ['err', 'Could not archive the group', 'The server answered 502.']);
  assert.deepEqual(await archive(null), ['err', 'Could not archive the group', UNREACHABLE_DETAIL]);
});

test('File preview: a refusal with a broken body still says why, and an answer that comes after the person moved on paints nothing', async () => {
  const stage = new JSDOM('<div id="stage"></div>').window.document.getElementById('stage');
  let here = true;
  const load = (status, json) => loadPreview({ artifact: { relPath: 'notes.txt', kind: 'txt' }, stage, urls: { text: () => '/text', raw: () => '/raw', download: () => '/download' },
    fetch: answering(status, json).fetch, live: () => here, size: 4 });
  assert.equal((await load(415, emptyBody)).state, 'info');
  assert.deepEqual([(await load(200, () => { here = false; return { text: 'late' }; })).state, stage.textContent], ['stale', '']);
  here = true;
  assert.equal((await load(200, { text: 'on time' })).state, 'shown');
});
