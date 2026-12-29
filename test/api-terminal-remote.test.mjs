import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { rm, realpath } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { _resetForTests } from '../src/core/db.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { TEAM, AUD, CERTS_URL, makeAccessKey, signAccessJwt, certsFetch } from './helpers/access-jwt.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { waitFor } from './helpers/wait.mjs';

const PUBLIC = 'worca-01.example.com';
const OTHER = 'worca-02.example.com';
const accessKey = makeAccessKey();
const fakeCerts = certsFetch({ keys: [accessKey] });
const realFetch = globalThis.fetch;
const ENV_KEYS = ['WORCA_HOME', 'HOME', 'USERPROFILE', 'WORCA_MOCK', 'WORCA_ALLOWED_HOSTS', 'WORCA_CF_ACCESS_TEAM_DOMAIN',
  'WORCA_CF_ACCESS_AUD', 'WORCA_TERMINAL_REMOTE', 'WORCA_TERMINAL_PTY', 'SHELL', 'WORCA_AGENT_USER', 'WORCA_AGENT_HOME'];
const prev = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
let homeDir, repo, wt, srv, port, key, chatId;

const signedIn = (origin = `https://${PUBLIC}`) => ({ host: PUBLIC, origin, 'cf-access-jwt-assertion': signAccessJwt(accessKey) });
function remote(method, path, body, origin) {
  const data = body === undefined ? null : JSON.stringify(body);
  return new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port, path, method, headers: {
      ...signedIn(origin),
      ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) } }, (resp) => {
      let text = '';
      resp.setEncoding('utf8');
      resp.on('data', (c) => { text += c; });
      resp.on('end', () => res({ status: resp.statusCode, body: text ? JSON.parse(text) : null }));
    });
    r.on('error', rej);
    if (data) r.write(data);
    r.end();
  });
}
async function local(method, path, body) {
  const r = await realFetch(`http://127.0.0.1:${port}${path}`, { method,
    headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}
const openPath = () => `/api/runs/run-live/terminal?projectKey=${key}`;

before(async () => {
  homeDir = tmpDir('worca-cc-apiterm-remote-');
  Object.assign(process.env, { WORCA_HOME: homeDir, HOME: homeDir, USERPROFILE: homeDir, WORCA_MOCK: '1', WORCA_ALLOWED_HOSTS: `${PUBLIC},${OTHER}`,
    WORCA_CF_ACCESS_TEAM_DOMAIN: TEAM, WORCA_CF_ACCESS_AUD: AUD, WORCA_TERMINAL_PTY: '0', SHELL: '/bin/sh' });
  delete process.env.WORCA_TERMINAL_REMOTE;
  _resetForTests();
  globalThis.fetch = (url, opts) => (String(url) === CERTS_URL ? fakeCerts(url) : realFetch(url, opts));
  repo = await realpath(tmpDir('worca-cc-apiterm-remote-repo-'));
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 't@t']);
  git(repo, ['config', 'user.name', 't']);
  git(repo, ['commit', '-q', '--allow-empty', '-m', 'init']);
  const { addProject } = await import('../src/core/projects.mjs');
  const { projectKey } = await import('../src/core/store.mjs');
  await addProject({ name: basename(repo), path: repo });
  key = projectKey(repo);
  wt = await realpath(tmpDir('worca-cc-apiterm-remote-wt-'));
  seedPipelineRow({ id: 'run-live', projectKey: key, status: 'paused', branch: { feature: 'worca/f', worktreeDir: wt } });
  const askStore = await import('../src/core/ask/store.mjs');
  chatId = askStore.createThread({ title: 'hosted chat' }).id;
  askStore.updateThread(chatId, { context: { pinned: true, projectKey: key } });
  const mod = await import('../ui/server.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
});

after(async () => {
  delete process.env.WORCA_AGENT_USER; delete process.env.WORCA_AGENT_HOME;
  if (port) {
    const open = await local('GET', '/api/terminal').catch(() => ({ body: { sessions: [] } }));
    for (const s of open.body?.sessions || []) await local('DELETE', `/api/terminal/sessions/${s.id}`).catch(() => {});
  }
  if (srv) await new Promise((r) => srv.close(r));
  globalThis.fetch = realFetch;
  _resetForTests();
  for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await Promise.all([homeDir, repo, wt].filter(Boolean).map((d) => rm(d, { recursive: true, force: true, maxRetries: 3 })));
});

test('hosted without WORCA_TERMINAL_REMOTE: open refused, nothing listed', async () => {
  const g = await remote('GET', '/api/terminal');
  assert.equal(g.body.enabled, false);
  assert.deepEqual(g.body.sessions, []);
  const r = await remote('POST', openPath(), {});
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'TERMINAL_DISABLED');
  assert.equal((await remote('GET', '/api/terminal/audit?runId=run-live')).body.code, 'TERMINAL_DISABLED');
  const p = await remote('POST', `/api/projects/${key}/terminal`, {});
  assert.equal(p.status, 403, 'nor in the project\'s own folder');
  assert.equal(p.body.code, 'TERMINAL_DISABLED');
  const c = await remote('POST', `/api/ask/threads/${chatId}/terminal`, {});
  assert.equal(c.status, 403, 'nor in a chat\'s folder (the tool panel\'s chat terminal)');
  assert.equal(c.body.code, 'TERMINAL_DISABLED');
});

test('a page of another allowed host can neither open a terminal nor use one over its socket', async () => {
  process.env.WORCA_TERMINAL_REMOTE = '1';
  const socket = async (origin) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: signedIn(origin) });
    const frames = [];
    ws.on('message', (m) => frames.push(JSON.parse(String(m))));
    await once(ws, 'message');
    const send = async (...messages) => { for (const m of messages) ws.send(JSON.stringify(m)); ws.ping(); await once(ws, 'pong'); };
    return { ws, send, frames, screen: () => frames.filter((f) => f.type === 'term-data').map((f) => f.data).join('') };
  };
  const open = [];
  try {
    const r = await remote('POST', openPath(), {}, `https://${OTHER}`);
    assert.deepEqual([r.status, r.body.code], [403, 'TERMINAL_CROSS_ORIGIN']);
    const sessionId = (await remote('POST', openPath(), {})).body.session.id;
    const [own, other] = [await socket(), await socket(`https://${OTHER}`)];
    open.push(own.ws, other.ws);
    const attach = { type: 'term-attach', sessionId };
    const type = (word) => ({ type: 'term-input', sessionId, data: `echo typed-by-${word}\n` });
    await own.send(attach);
    await other.send(attach, type('other'));
    await own.send(type('own'));
    await waitFor(() => own.screen().includes('typed-by-own'));
    assert.ok(!own.screen().includes('typed-by-other'));
    assert.deepEqual(other.frames.filter((f) => f.type.startsWith('term-')), []);
    assert.equal((await remote('DELETE', `/api/terminal/sessions/${sessionId}`)).status, 200);
  } finally { for (const ws of open) ws.close(); delete process.env.WORCA_TERMINAL_REMOTE; }
});

test('a possible agent (in-container caller under isolation) cannot open, stop or close; a person can', async () => {
  process.env.WORCA_TERMINAL_REMOTE = '1';
  process.env.WORCA_AGENT_USER = 'worca-agent';
  process.env.WORCA_AGENT_HOME = join(homeDir, 'agent');
  try {
    const r = await local('POST', openPath(), {});
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'AGENT_CALLER_BLOCKED');
    const person = await remote('POST', openPath(), {});
    assert.equal(person.status, 201);
    const id = person.body.session.id;
    for (const [method, path] of [['POST', `/api/terminal/sessions/${id}/stop`], ['DELETE', `/api/terminal/sessions/${id}`]]) {
      const r = await local(method, path, method === 'POST' ? {} : undefined);
      assert.equal(r.status, 403, `${method} ${path}: an agent cannot stop or close a person's terminal`);
      assert.equal(r.body.code, 'AGENT_CALLER_BLOCKED');
    }
    assert.equal((await remote('POST', `/api/terminal/sessions/${id}/stop`, {})).status, 200, 'the person can stop it');
    assert.equal((await remote('DELETE', `/api/terminal/sessions/${id}`)).status, 200, 'and close it');
  } finally {
    delete process.env.WORCA_TERMINAL_REMOTE; delete process.env.WORCA_AGENT_USER; delete process.env.WORCA_AGENT_HOME;
  }
});

