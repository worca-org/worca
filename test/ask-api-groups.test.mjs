import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { WebSocket } from 'ws';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
let sandboxHome, srv, base, mod;
const prevEnv = {};
const JSONH = { 'Content-Type': 'application/json' };
const call = (method, path, body) => fetch(`${base}${path}`, { method, headers: JSONH, body: body === undefined ? undefined : JSON.stringify(body) });

before(async () => {
  sandboxHome = tmpDir('worca-cc-askgroups-home-');
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_MOCK', 'WORCA_FLAGS']) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome; process.env.USERPROFILE = sandboxHome;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  process.env.WORCA_MOCK = '1';
  process.env.WORCA_FLAGS = '-smartRunNaming';
  mod = await import('../ui/server.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  if (srv) await Promise.race([
    new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }),
    new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); }),
  ]);
  for (const k of Object.keys(prevEnv)) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  await rm(sandboxHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
});

const chat = async (title) => (await (await call('POST', '/api/ask/threads', { title })).json()).thread;

test('smartRunNaming off: POST suggest-name answers 404; on (mock): the fixed name', async () => {
  process.env.WORCA_FLAGS = '-smartRunNaming';
  const a = await chat('Fix the login');
  assert.equal((await call('POST', '/api/ask/groups/suggest-name', { threadIds: [a.id] })).status, 404);
  process.env.WORCA_FLAGS = 'smartRunNaming';
  const r = await call('POST', '/api/ask/groups/suggest-name', { threadIds: [a.id] });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { source: 'model', name: 'Mock group' });
  assert.equal((await call('POST', '/api/ask/groups/suggest-name', { threadIds: ['nope'] })).status, 400);
});

test('create, rename, move, remove; GET lists the group with its count; threads carry groupId', async () => {
  process.env.WORCA_FLAGS = '';
  const [a, b] = [await chat('a'), await chat('b')];
  const made = await call('POST', '/api/ask/groups', { name: 'Release prep', nameSource: 'suggested', threadIds: [a.id] });
  assert.equal(made.status, 201);
  const { group } = await made.json();
  assert.equal(group.nameSource, 'suggested');
  assert.equal((await call('POST', `/api/ask/groups/${group.id}/threads`, { threadIds: [b.id] })).status, 200);
  const renamed = await (await call('PATCH', `/api/ask/groups/${group.id}`, { name: 'Login work', nameSource: 'user' })).json();
  assert.equal(renamed.group.name, 'Login work');
  const list = await (await call('GET', '/api/ask/groups')).json();
  assert.equal(list.groups.find((g) => g.id === group.id).count, 2);
  const page = await (await call('GET', '/api/ask/threads?show=all&limit=50')).json();
  assert.equal(page.threads.find((t) => t.id === a.id).groupId, group.id);
  assert.equal((await call('DELETE', `/api/ask/groups/${group.id}/threads/${a.id}`)).status, 200);
  assert.equal((await call('PATCH', `/api/ask/groups/${group.id}`, { name: '' })).status, 400);
});

test('404 and 400 paths: a missing group, an unknown chat id, a bad id list', async () => {
  process.env.WORCA_FLAGS = '';
  assert.equal((await call('PATCH', '/api/ask/groups/askg_00000000', { name: 'x' })).status, 404);
  assert.equal((await call('POST', '/api/ask/groups', { name: 'x', threadIds: ['ask_00000000'] })).status, 404);
  assert.equal((await call('POST', '/api/ask/groups', { name: 'x', threadIds: [] })).status, 400);
  assert.equal((await call('POST', '/api/ask/groups/askg_00000000/archive', { archived: true })).status, 404);
});

test('deleting the last chat of a group through DELETE /api/ask/threads/:id drops the group', async () => {
  process.env.WORCA_FLAGS = '';
  const a = await chat('only');
  const { group } = await (await call('POST', '/api/ask/groups', { name: 'Solo', threadIds: [a.id] })).json();
  assert.equal((await call('DELETE', `/api/ask/threads/${a.id}`)).status, 200);
  const list = await (await call('GET', '/api/ask/groups')).json();
  assert.ok(!list.groups.some((g) => g.id === group.id));
});

test('Archive group: 409 CHAT_BUSY while a member replies (nothing archived); 200 once idle', async () => {
  process.env.WORCA_FLAGS = '';
  const [a, b] = [await chat('Ship notes'), await chat('b')];
  const { group } = await (await call('POST', '/api/ask/groups', { name: 'G', threadIds: [a.id, b.id] })).json();
  mod._testing.askJobs.set(a.id, { turn: { stop() {} }, status: 'running', graceTimer: null });
  try {
    const r = await call('POST', `/api/ask/groups/${group.id}/archive`, { archived: true });
    assert.equal(r.status, 409);
    const body = await r.json();
    assert.equal(body.code, 'CHAT_BUSY');
    assert.equal(body.threadId, a.id);
    assert.equal(body.error, "Can't archive while “Ship notes” is busy. Wait for it to finish or stop it.");
    const t = await (await call('GET', `/api/ask/threads/${b.id}`)).json();
    assert.equal(t.thread.archivedAt, null, 'no member archived');
  } finally { mod._testing.askJobs.delete(a.id); }
  assert.equal((await call('PATCH', `/api/ask/threads/${b.id}`, { archived: true })).status, 200);
  const ok = await call('POST', `/api/ask/groups/${group.id}/archive`, { archived: true });
  assert.equal(ok.status, 200);
  assert.deepEqual((await ok.json()).threadIds, [a.id]);
  assert.equal((await call('POST', `/api/ask/groups/${group.id}/archive`, { archived: false })).status, 200);
});

test('DELETE deleteChats=false ungroups (chats stay); deleteChats=true deletes the chats', async () => {
  process.env.WORCA_FLAGS = '';
  const a = await chat('a');
  let { group } = await (await call('POST', '/api/ask/groups', { name: 'G', threadIds: [a.id] })).json();
  assert.equal((await call('DELETE', `/api/ask/groups/${group.id}?deleteChats=false`)).status, 200);
  assert.equal((await (await call('GET', `/api/ask/threads/${a.id}`)).json()).thread.groupId, null);
  ({ group } = await (await call('POST', '/api/ask/groups', { name: 'G', threadIds: [a.id] })).json());
  const r = await (await call('DELETE', `/api/ask/groups/${group.id}?deleteChats=true`)).json();
  assert.equal(r.deleted, 1);
  assert.equal((await call('GET', `/api/ask/threads/${a.id}`)).status, 404);
});

test('Add to group answers an Undo token: Undo puts the chat back in its old group once, then 410', async () => {
  process.env.WORCA_FLAGS = '';
  const [a, b] = [await chat('ua'), await chat('ub')];
  const one = (await (await call('POST', '/api/ask/groups', { name: 'One', threadIds: [a.id] })).json()).group;
  const made = await (await call('POST', '/api/ask/groups', { name: 'Two', threadIds: [b.id] })).json();
  assert.match(made.undo, /^undo_/);
  const moved = await (await call('POST', `/api/ask/groups/${made.group.id}/threads`, { threadIds: [a.id] })).json();
  assert.match(moved.undo, /^undo_/);
  assert.equal((await call('POST', '/api/ask/groups/undo', { token: moved.undo })).status, 200);
  const page = await (await call('GET', '/api/ask/threads?show=all&limit=50')).json();
  assert.equal(page.threads.find((t) => t.id === a.id).groupId, one.id);
  assert.equal((await call('POST', '/api/ask/groups/undo', { token: moved.undo })).status, 410);
});

test('deleting a group with its chats broadcasts ask-thread-deleted with the deleted ids; ungrouping sends none', async () => {
  process.env.WORCA_FLAGS = '';
  const msgs = [];
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' } });
  ws.on('message', (d) => { try { msgs.push(JSON.parse(String(d))); } catch {} });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  const deleted = () => msgs.filter((x) => x.type === 'ask-thread-deleted');
  const settle = () => new Promise((r) => setTimeout(r, 60));
  const [a, b] = [await chat('da'), await chat('db')];
  let { group } = await (await call('POST', '/api/ask/groups', { name: 'G', threadIds: [a.id, b.id] })).json();
  assert.equal((await call('DELETE', `/api/ask/groups/${group.id}`)).status, 200);
  await settle();
  assert.deepEqual(deleted(), [], 'ungrouped: every chat stays');
  ({ group } = await (await call('POST', '/api/ask/groups', { name: 'G', threadIds: [a.id, b.id] })).json());
  assert.equal((await call('DELETE', `/api/ask/groups/${group.id}?deleteChats=true`)).status, 200);
  await settle();
  assert.equal(deleted().length, 1);
  assert.deepEqual(Object.keys(deleted()[0]).sort(), ['threadIds', 'type']);
  assert.deepEqual([...deleted()[0].threadIds].sort(), [a.id, b.id].sort());
  ws.close();
});

test('on a shared sign-in another person\'s chat and group answer 404 on every group route, and stay as they were', async (t) => {
  const store = await import('../src/core/ask/store.mjs');
  const [ADA, BOB] = ['ada@example.com', 'bob@example.com'];
  const made = (who) => { const { id } = store.createThread({ title: who, createdBy: who }); return { id, group: store.createChatGroup({ name: who, threadIds: [id], createdBy: who }).id }; };
  const [ada, bob] = [made(ADA), made(BOB)];
  Object.assign(process.env, { WORCA_FLAGS: 'smartRunNaming', WORCA_IDENTITY_HEADER: 'x-test-user', WORCA_IDENTITY_TRUSTED_PROXIES: '127.0.0.1,::1' });
  t.after(() => { delete process.env.WORCA_IDENTITY_HEADER; delete process.env.WORCA_IDENTITY_TRUSTED_PROXIES; });
  const asBob = (method, path, body) => fetch(`${base}/api/ask/groups${path}`, { method, headers: { ...JSONH, 'x-test-user': BOB }, body: body && JSON.stringify(body) });
  for (const [method, path, body] of [
    ['POST', '', { name: 'Mine now', threadIds: [ada.id] }],
    ['POST', `/${bob.group}/threads`, { threadIds: [ada.id] }],
    ['POST', '/suggest-name', { threadIds: [ada.id] }],
    ['PATCH', `/${ada.group}`, { name: 'Mine now' }],
    ['POST', `/${ada.group}/threads`, { threadIds: [bob.id] }],
    ['DELETE', `/${ada.group}/threads/${ada.id}`],
    ['POST', `/${ada.group}/archive`, { archived: true }],
    ['DELETE', `/${ada.group}?deleteChats=true`],
  ]) assert.equal((await asBob(method, path, body)).status, 404, `${method} ${path}`);
  assert.deepEqual((await (await asBob('GET', '')).json()).groups.map((g) => g.id), [bob.group]);
  assert.deepEqual([store.getThread(ada.id).groupId, store.getThread(ada.id).archivedAt, store.getChatGroup(ada.group).name], [ada.group, null, ADA]);
});

test('Archive group: every chat is archived before anything else can run after the busy check, so no chat starts a reply in between', async (t) => {
  process.env.WORCA_FLAGS = '';
  const store = await import('../src/core/ask/store.mjs');
  const ids = [(await chat('a')).id, (await chat('b')).id];
  const { group } = await (await call('POST', '/api/ask/groups', { name: 'G', threadIds: ids })).json();
  const { ctx } = mod._testing;
  const busyReason = ctx.askBusyReason;
  const stillOpen = [];
  t.mock.method(ctx, 'askBusyReason', (id) => {
    queueMicrotask(() => stillOpen.push(...ids.filter((x) => !store.getThread(x).archivedAt)));
    return busyReason(id);
  });
  assert.equal((await call('POST', `/api/ask/groups/${group.id}/archive`, { archived: true })).status, 200);
  assert.equal(ctx.askBusyReason.mock.callCount(), 2);
  assert.deepEqual(stillOpen, []);
});
