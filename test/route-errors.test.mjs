// test/route-errors.test.mjs — a route error leaves the server as one scrubbed JSON answer, written by the global
// error handler (ui/routes/http.mjs errorResponse). A thrown error's status counts only when the error says it is
// meant for the caller (`expose`), so an upstream 401 carried on an error never becomes the route's own answer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { StatementSync } from 'node:sqlite';
import { appServer } from './helpers/app-server.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

let homeDir, srv, base, prevHome;

// The project store's one read (src/core/project-registry.mjs readRows), or the read `armedSql` names, fails while armed;
// every other statement runs.
const realAll = StatementSync.prototype.all;
let armed = null;
let armedSql = /FROM projects ORDER BY/;
StatementSync.prototype.all = function all(...args) {
  if (armed && armedSql.test(this.sourceSQL)) { const err = armed; armed = null; throw err; }
  return realAll.apply(this, args);
};

before(async () => {
  homeDir = tmpDir('worca-cc-route-errors-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  const { app } = await import('../ui/server.mjs');
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  StatementSync.prototype.all = realAll;
  if (srv) await new Promise((r) => srv.close(r));
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  delete process.env.WORCA_MOCK;
  await rm(homeDir, { recursive: true, force: true });
});

const get = async (path, err, sql = /FROM projects ORDER BY/) => {
  armed = err ?? null;
  armedSql = sql;
  try {
    const r = await fetch(base + path);
    return { status: r.status, body: await r.json() };
  } finally { armed = null; }
};
// mcpjson's project lookup reads the store before its own try, so an error there reaches the global handler.
const NO_CATCH = '/api/mcp/projects/demo-0123abcd/mcpjson';

test('a store error on a route answers one scrubbed JSON 500, and the server keeps serving', async () => {
  await checkRows([
    { name: 'a plain route: the credential in the message is hidden', run: async () => {
      const r = await get('/api/projects', new Error('boom https://u:tok@host'));
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { error: 'boom https://***@host' });
      const again = await get('/api/projects');
      assert.equal(again.status, 200, 'the next request is served');
      assert.ok(Array.isArray(again.body.projects));
    } },
    { name: 'a sync route answers the same scrubbed 500', run: async () => {
      const r = await get('/api/sync/projects', new Error('boom https://u:tok@host'));
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { error: 'boom https://***@host' });
      assert.equal((await get('/api/sync/projects')).status, 200);
    } },
    { name: 'a route with no catch of its own answers the same', run: async () => {
      const r = await get(NO_CATCH, new Error('boom https://u:tok@host'));
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { error: 'boom https://***@host' });
    } },
    { name: 'a route whose catch keeps its own 4xx answers its 500 through the same rule', run: async () => {
      const r = await get('/api/stats', new Error('boom https://u:tok@host'), /FROM pipelines/);
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { error: 'boom https://***@host' });
      const fs = await get('/api/stats', Object.assign(new Error("EACCES: permission denied, open '/srv/secret/x'"), { syscall: 'open', code: 'EACCES' }), /FROM pipelines/);
      assert.deepEqual([fs.status, fs.body], [500, { error: 'the data could not be read or saved (EACCES)', code: 'EACCES' }]);
      assert.equal((await get('/api/stats?range=nope')).status, 400, 'its own 4xx stays');
    } },
  ]);
});

// Every 5xx a route sends by hand must carry the same scrub as the global handler: through sendError, sendMapped or
// errorResponse, as fixed words, or with the error's own text inside scrubGitText or scrubGitTail. An error's text sent any other way
// can carry a token from a git URL or a provider message. A status that is computed (a map with a `|| 500`, a ternary)
// counts, and so does a `{ status: 500, … }` a helper hands to the route.
test('no route answers a 5xx with an error\'s own text unscrubbed', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const root = new URL('..', import.meta.url).pathname;
  const files = ['ui/server.mjs', 'src/core/workspace-map/start.mjs', ...['ui/routes', 'ui/server'].flatMap((dir) => readdirSync(join(root, dir), { recursive: true })
    .filter((f) => f.endsWith('.mjs')).map((f) => join(dir, f)))];
  // What these send is not a caught error's text, or no 5xx: a line here needs its reason.
  const FINE = new Map([
    ['ui/server/run-files.mjs OFFICE_PDF_STATUS[e.code] || 422', 'an OfficePreviewError holds fixed words'],
    ['ui/server/presets.mjs PRESET_STATUS[err && err.code] || 500', 'its 500 is a fixed sentence'],
    ['ui/routes/scripts/scripts.mjs ctx.agentErrorStatus(code)', 'only the store\'s own coded messages, else fixed words'],
  ]);
  /** The text between the bracket at `open` and its match, quoted brackets skipped. */
  const inside = (src, open, [o, c] = ['(', ')']) => {
    let depth = 0;
    let quote = null;
    for (let i = open; i < src.length; i += 1) {
      const ch = src[i];
      if (quote) { if (ch === '\\') i += 1; else if (ch === quote) quote = null; continue; }
      if (ch === "'" || ch === '"' || ch === '`') quote = ch;
      else if (ch === o) depth += 1;
      else if (ch === c && --depth === 0) return src.slice(open + 1, i);
    }
    return src.slice(open + 1);
  };
  const scrubbedOut = (text) => ['scrubGitText', 'scrubGitTail', 'errorResponse'].reduce((t, name) => {
    for (let at = t.indexOf(`${name}(`); at !== -1; at = t.indexOf(`${name}(`)) {
      const inner = inside(t, at + name.length);
      t = t.slice(0, at) + t.slice(at + name.length + inner.length + 2).replace(/^\.body\b(?:\.error\b)?/, '');
    }
    return t;
  }, text);
  const flat = (text) => text.replace(/\s+/g, ' ').trim();
  /** What `name` was last set to before `at` (a status or a body built a line earlier). */
  const setTo = (src, at, name) => [...src.slice(0, at).matchAll(new RegExp(`\\b(?:const|let)\\s+${name}\\s*=\\s*([^;]*);`, 'g'))].at(-1)?.[1];
  const ERROR_TEXT = /errText\(|\.message\b|String\(|\.stderr\b|\.error\b|\berror:\s*(?:message|msg)\b|\w+ErrorBody\(/;
  const offenders = [];
  const used = new Set();
  let seen = 0;
  const check = (f, src, index, status, sent) => {
    if (!/\b5\d\d\b|Status\(|_STATUS\[/.test(status)) return;
    seen += 1;
    const key = `${f} ${flat(status)}`;
    if (!ERROR_TEXT.test(scrubbedOut(sent.replace(status, '')))) return;
    if (FINE.has(key)) used.add(key);
    else offenders.push(`${f}:${src.slice(0, index).split('\n').length}: ${flat(status)} ${flat(sent).slice(0, 90)}`);
  };
  for (const f of files) {
    const src = readFileSync(join(root, f), 'utf8').replace(/^[ \t]*(?:\/\/|\*|\/\*).*$/gm, '');
    for (const m of src.matchAll(/\.status\(/g)) {
      const open = m.index + m[0].length - 1;
      const raw = inside(src, open);
      const rest = src.slice(open + raw.length + 2);
      const call = /^(?:\s*\.(?:set|type)\([^()]*\))*\s*\.(?:json|send)\(/.exec(rest);
      if (!call) continue;
      const status = /^\w+$/.test(raw) && !/^\d+$/.test(raw) ? setTo(src, m.index, raw) ?? raw : raw;
      const arg = inside(rest, call[0].length - 1);
      check(f, src, m.index, status, /^\s*\w+\s*$/.test(arg) ? setTo(src, m.index, arg.trim()) ?? arg : arg);
    }
    for (const m of src.matchAll(/\bstatus:\s*([^,{}\n]*\b5\d\d\b[^,{}\n]*)/g)) {
      check(f, src, m.index, m[1], inside(src, src.lastIndexOf('{', m.index), ['{', '}']));
    }
  }
  assert.ok(seen > 60, `the scan found the 5xx answers (${seen})`);
  assert.deepEqual(offenders, []);
  assert.deepEqual([...FINE.keys()].filter((k) => !used.has(k)), [], 'an exception nothing needs any more');
});

test('sendMapped: the route\'s own status and fields, with the text scrubbed as everywhere else', async () => {
  const { sendMapped } = await import('../ui/routes/http.mjs');
  const answer = (err, status, extra, headersSent = false) => {
    const out = [];
    sendMapped({ headersSent, status(s) { out.push(s); return this; }, json(b) { out.push(b); return this; } }, err, status, extra);
    return out;
  };
  const leak = new Error('push https://me:pw@git.example/r failed');
  const fsFail = Object.assign(new Error("EACCES: permission denied, open '/srv/x'"), { syscall: 'open', code: 'EACCES', path: '/srv/x' });
  const down = Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:443'), { syscall: 'connect', code: 'ECONNREFUSED' });
  assert.deepEqual(answer(new Error('no such agent'), 404), [404, { error: 'no such agent' }]);
  assert.deepEqual(answer(leak, 409, { code: 'DIRTY' }), [409, { error: 'push https://***@git.example/r failed', code: 'DIRTY' }]);
  assert.deepEqual(answer(leak, 502, { code: 'FETCH_FAILED' }), [502, { error: 'push https://***@git.example/r failed', code: 'FETCH_FAILED' }]);
  const npm = new Error(`Command failed: npm ci\n${'npm warn deprecated left-pad@1.0.0: old\n'.repeat(100)}npm error code E404\nnpm error 404 https://me:pw@npm.example/x - Not found`);
  const [, { error: said }] = answer(npm, 500);
  assert.match(said, /^Command failed: npm ci\n[\s\S]*\nnpm error code E404\nnpm error 404 https:\/\/\*\*\*@npm\.example\/x - Not found$/, 'a program that prints a lot still says why it failed');
  assert.deepEqual(answer(leak, 500, { code: 'ERROR' }), [500, { error: 'push https://***@git.example/r failed', code: 'ERROR' }]);
  assert.deepEqual(answer(fsFail, 500), [500, { error: 'the data could not be read or saved (EACCES)', code: 'EACCES' }], 'a file error never names its path');
  assert.deepEqual(answer(fsFail, 503), [503, { error: 'the data could not be read or saved (EACCES)', code: 'EACCES' }]);
  assert.deepEqual(answer(down, 502), [502, { error: 'connect ECONNREFUSED 10.0.0.1:443' }], 'a service that cannot be reached is no file error');
  assert.deepEqual(answer(leak, 500, {}, true), [], 'nothing once the headers are out');
});

test('an error\'s status counts only when the error is exposed', async () => {
  await checkRows([
    { name: 'a 401 carried on an upstream error, not exposed, answers 500', run: async () => {
      const r = await get(NO_CATCH, Object.assign(new Error('upstream said 401'), { status: 401 }));
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { error: 'upstream said 401' });
    } },
    { name: 'an exposed error keeps its status and code, even with a syscall', run: async () => {
      const err = Object.assign(new Error('the store is locked'), { status: 403, expose: true, code: 'LOCKED', syscall: 'open' });
      const r = await get(NO_CATCH, err);
      assert.equal(r.status, 403);
      assert.deepEqual(r.body, { error: 'the store is locked', code: 'LOCKED' });
    } },
    { name: 'a file system error that is not exposed answers its code only, never the path', run: async () => {
      const err = Object.assign(new Error(`EACCES: permission denied, open '${homeDir}/x.json'`), { code: 'EACCES', syscall: 'open', errno: -13 });
      const r = await get(NO_CATCH, err);
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { error: 'the data could not be read or saved (EACCES)', code: 'EACCES' });
    } },
    { name: 'a malformed URL still answers 400', run: async () => {
      const r = await get('/api/runs/%ZZ');
      assert.equal(r.status, 400);
      assert.match(r.body.error, /%ZZ/);
    } },
  ]);
});

test('errorResponse: the status, the code and the extra fields an error may add', async () => {
  const { errorResponse } = await import('../ui/routes/http.mjs');
  const exposed = (status, more = {}) => Object.assign(new Error('nope'), { status, expose: true, ...more });
  const rows = [
    ['a plain error', new Error('plain'), 500, { error: 'plain' }],
    ['an empty message reads as the error name', new Error(''), 500, { error: 'Error' }],
    ['a thrown null', null, 500, { error: 'internal error' }],
    ['a thrown string', 'just text', 500, { error: 'just text' }],
    ['an exposed 409 with a code', exposed(409, { code: 'REFERENCED' }), 409, { error: 'nope', code: 'REFERENCED' }],
    ['an exposed 503 keeps its 5xx', exposed(503), 503, { error: 'nope' }],
    ['a status below 400 is not an error status', exposed(302), 500, { error: 'nope' }],
    ['a status past 599 is not a status', exposed(600), 500, { error: 'nope' }],
    ['a non-integer status is not a status', exposed('404'), 500, { error: 'nope' }],
    ['expose must be true, not truthy', Object.assign(new Error('nope'), { status: 404, expose: 1 }), 500, { error: 'nope' }],
    ['a code on an error that is not exposed is not sent', Object.assign(new Error('nope'), { code: 'SECRET' }), 500, { error: 'nope' }],
    ['an empty code is not sent', exposed(400, { code: '' }), 400, { error: 'nope' }],
    ['extra fields join the body', exposed(409, { extra: { references: [{ id: 'a' }] } }), 409, { error: 'nope', references: [{ id: 'a' }] }],
    ['extra that is not a plain object is ignored', exposed(409, { extra: ['x'] }), 409, { error: 'nope' }],
    ['extra never replaces the message or the code', exposed(409, { code: 'REAL', extra: { error: 'other', code: 'FAKE', n: 1 } }), 409, { error: 'nope', code: 'REAL', n: 1 }],
    ['nor does it name a code the error has not got', exposed(409, { extra: { code: 'FAKE', n: 1 } }), 409, { error: 'nope', n: 1 }],
    ['a thrown value with no text form still answers', Object.create(null), 500, { error: 'unknown error' }],
    ['extra on an error that is not exposed is not sent', Object.assign(new Error('nope'), { extra: { n: 1 } }), 500, { error: 'nope' }],
    ['a body on the error is never sent', exposed(400, { body: { leak: true } }), 400, { error: 'nope' }],
    ['the message is scrubbed for every status', exposed(404, { message: 'see https://me:pw@git.example/r' }), 404, { error: 'see https://***@git.example/r' }],
  ];
  for (const [name, err, status, body] of rows) assert.deepEqual(errorResponse(err), { status, body }, name);
});

test('sendError sends the answer, and nothing once the headers are out', async () => {
  const { sendError } = await import('../ui/routes/http.mjs');
  const sent = [];
  const res = (headersSent) => ({ headersSent, status(s) { sent.push(['status', s]); return this; }, json(b) { sent.push(['json', b]); return this; } });
  sendError(res(false), Object.assign(new Error('gone'), { status: 404, expose: true }));
  assert.deepEqual(sent, [['status', 404], ['json', { error: 'gone' }]]);
  sent.length = 0;
  sendError(res(true), new Error('late'));
  assert.deepEqual(sent, []);
});

test('a route that throws after it answered: express gets the error, and nothing is sent twice', async () => {
  const { app } = await import('../ui/server.mjs');
  const handler = app.router.stack.map((l) => l.handle).filter((h) => h.length === 4).at(-1);
  const late = new Error('late');
  const passed = [];
  const res = { headersSent: true, status() { throw new Error('a second answer'); }, json() { throw new Error('a second answer'); } };
  handler(late, {}, res, (err) => passed.push(err));
  assert.deepEqual(passed, [late]);
});

test('the route error classes answer their own status, code and fields', async () => {
  const { errorResponse } = await import('../ui/routes/http.mjs');
  const { ReferencedError } = await import('../src/core/plugin-workflows.mjs');
  const { RunGroupError } = await import('../src/core/run-groups.mjs');
  const { McpStoreError } = await import('../src/core/mcp/store.mjs');
  const refs = [{ id: 'gr_x', referencedBy: ['pipeline p-1'] }];
  const referenced = Object.assign(new ReferencedError('still referenced', refs), { code: 'REFERENCED' });
  assert.deepEqual(errorResponse(referenced), { status: 409, body: { error: 'still referenced', code: 'REFERENCED', references: refs } });
  assert.deepEqual(errorResponse(new ReferencedError('in use', undefined)), { status: 409, body: { error: 'in use', references: [] } });
  assert.deepEqual(errorResponse(new RunGroupError('SEQUENCE', 'a run sequence', 409)), { status: 409, body: { error: 'a run sequence', code: 'SEQUENCE' } });
  assert.deepEqual(errorResponse(new RunGroupError('NOT_FOUND', 'no such group', 404)), { status: 404, body: { error: 'no such group', code: 'NOT_FOUND' } });
  assert.deepEqual(errorResponse(new McpStoreError(503, 'the store is busy', 'LOCK_TIMEOUT')), { status: 503, body: { error: 'the store is busy', code: 'LOCK_TIMEOUT' } });
  assert.deepEqual(errorResponse(new McpStoreError(400, 'bad set')), { status: 400, body: { error: 'bad set' } });
});
