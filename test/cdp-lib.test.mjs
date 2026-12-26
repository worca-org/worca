import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { userInfo } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpDir } from './helpers/tmp.mjs';
import { arg, connectCdp, launchChrome, proofChecks } from '../tools/lib/cdp.mjs';

const LIB = new URL('../tools/lib/cdp.mjs', import.meta.url).href;
const WS = pathToFileURL(fileURLToPath(new URL('../node_modules/ws/wrapper.mjs', import.meta.url))).href;
const scratch = tmpDir('cdp-lib-');
process.env.TMPDIR = scratch;
const put = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); return file; };

let n = 0;
function runProof(body, options) {
  return runFile(put(join(scratch, `proof-${n += 1}.mjs`), `import { connectCdp, createProof, launchChrome, startProofServer } from ${JSON.stringify(LIB)};\n${body}\n`), options);
}
function runFile(file, { args = [], env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file, ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => resolve({ code, out, err, last: out.trim().split('\n').at(-1) }));
  });
}

test('arg: a value in the next word or after =, a bare flag, a flag that is not there', () => {
  const argv = ['--root', 'a dir', '--out=b=c', '--report-only', '--states', '--label'];
  assert.equal(arg('--root', null, argv), 'a dir');
  assert.equal(arg('--out', null, argv), 'b=c');
  assert.equal(arg('--report-only', null, argv), true);
  assert.equal(arg('--states', null, argv), true, 'the next flag is not its value');
  assert.equal(arg('--label', null, argv), true, 'the last word of the line');
  assert.equal(arg('--boards', null, argv), null);
  assert.equal(arg('--boards', 'here', argv), 'here');
  assert.equal(arg('--re', null, argv), null, 'a flag is matched whole');
  assert.equal(arg('--root', null, ['--root', 'first', '--root', 'second']), 'first');
});

test('proofChecks: a proof reads its own floor from tools/proofs.json; a proof that is not listed is told so', () => {
  const list = JSON.parse(readFileSync(new URL('../tools/proofs.json', import.meta.url), 'utf8'));
  const one = list.find((p) => p.name === 'schedules');
  assert.equal(proofChecks(new URL('../tools/verify-schedules-cdp.mjs', import.meta.url).href), one.checks);
  assert.throws(() => proofChecks(new URL('../tools/verify-nothing-cdp.mjs', import.meta.url).href), /tools\/verify-nothing-cdp\.mjs is not in tools\/proofs\.json/);
});

const TWO_OK = `const proof = createProof({ checks: 2 });
proof.check('one', true); proof.check('two', 1);`;

test('createProof: every check passed and the floor is met: exit 0, and the last line has the count', async () => {
  const r = await runProof(`${TWO_OK}\nproof.log('a note');\nawait proof.shutdown();`);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /^ok {3}one\nok {3}two\nPASS 2 checks \(\d+\.\ds\)\n$/);
  assert.match(r.err, /^\[\d+\.\ds\] a note$/m);
});

test('createProof: a failed check gives exit 1, its detail, and its name in the last line; check answers whether it passed', async () => {
  const r = await runProof(`${TWO_OK}
if (proof.check('three', false, { got: 1 })) throw new Error('check said yes');
proof.check('four', '', 'in words');
await proof.shutdown(0);`);
  assert.equal(r.code, 1, 'a failed check wins over a proof that asks for exit 0');
  assert.match(r.out, /^FAIL three — \{"got":1\}$/m);
  assert.match(r.out, /^FAIL four — in words$/m);
  assert.match(r.last, /^FAIL 2 of 4 checks \(\d+\.\ds\): three; four$/);
});

test('createProof: fewer passed checks than the floor fails a run without flags, and only that', async () => {
  const body = `const proof = createProof({ checks: 3 });\nproof.check('one', true); proof.check('two', true);\nawait proof.shutdown();`;
  const plain = await runProof(body);
  assert.equal(plain.code, 1);
  assert.match(plain.last, /^FAIL 2 checks passed, tools\/proofs\.json expects at least 3 \(/);
  const flagged = await runProof(body, { args: ['--only=a6'] });
  assert.equal(flagged.code, 0, 'a run with flags may cover a part');
  assert.match(flagged.last, /^PASS 2 checks \(/);
});

test('createProof: --report-only prints the failed checks and exits 0, but a proof that broke still exits 1', async () => {
  const failed = await runProof(`${TWO_OK}\nproof.check('three', false);\nawait proof.shutdown();`, { args: ['--report-only'] });
  assert.equal(failed.code, 0, failed.out);
  assert.match(failed.last, /^FAIL 1 of 3 checks .*: three$/);
  const broken = await runProof(`${TWO_OK}\nthrow new Error('no page');`, { args: ['--report-only'] });
  assert.equal(broken.code, 1);
  const off = await runProof(`${TWO_OK}\nproof.check('three', false);\nawait proof.shutdown();`, { args: ['--report-only=false'] });
  assert.equal(off.code, 1, 'a switch with a value after = is not that switch');
});

test('createProof: a throw ends the proof with exit 1 and cleans up; the last line names the error', async () => {
  const mark = join(scratch, 'order.txt');
  const r = await runProof(`import { appendFileSync, existsSync } from 'node:fs';
const proof = createProof();
const dir = await proof.tempDir('cdp-lib-kept-');
const say = (w) => appendFileSync(${JSON.stringify(mark)}, w + ' ' + existsSync(dir) + '\\n');
proof.atEnd(() => say('first made'));
proof.atEnd(() => { throw new Error('a cleanup that fails'); });
proof.atEnd(() => say('last made'));
proof.check('one', true);
console.log('dir ' + dir);
throw new Error('the page never came\\nmore');`);
  assert.equal(r.code, 1);
  assert.match(r.err, /Error: the page never came/, 'the stack is printed');
  assert.match(r.last, /^FAIL the proof did not finish: the page never came \(1 checks passed, 0 failed, \d+\.\ds\)$/);
  assert.equal(readFileSync(mark, 'utf8'), 'last made true\nfirst made true\n', 'the last thing made goes first, the folder last');
  assert.equal(existsSync(r.out.match(/^dir (.+)$/m)[1]), false, 'the temp folder is gone');
});

test('createProof: a proof that ends itself with exit 1 before any check failed does not read as passed', async () => {
  const r = await runProof(`${TWO_OK}\nawait proof.shutdown(1);`);
  assert.equal(r.code, 1);
  assert.match(r.last, /^FAIL the proof ended early \(2 checks passed, 0 failed, /);
});

test('createProof: a proof past its cap ends with the exit code it asked for, 2 unless it says', async () => {
  const body = (o) => `const proof = createProof(${o});\nproof.check('one', true);\nawait new Promise((r) => setTimeout(r, 60000));`;
  const [two, one] = await Promise.all([runProof(body('{ capMs: 50 }')), runProof(body('{ capMs: 50, capCode: 1 }'))]);
  assert.equal(two.code, 2);
  assert.match(two.last, /^FAIL the proof did not finish within 0\.05 s \(1 checks passed, 0 failed, /);
  assert.equal(one.code, 1);
});

test('createProof: a signal ends the proof with its cleanup', { skip: process.platform === 'win32' }, async () => {
  const r = await runProof(`const proof = createProof();
proof.atEnd(() => console.log('cleaned'));
process.kill(process.pid, 'SIGTERM');
await new Promise((r) => setTimeout(r, 60000));`);
  assert.equal(r.code, 1);
  assert.match(r.out, /^cleaned\nFAIL the proof was stopped by SIGTERM \(/m);
});

const tree = join(scratch, 'tree');
put(join(tree, 'src/core/db.mjs'), `export const log = [];
export function closeDb() { log.push('closed with ' + process.env.WORCA_HOME); console.log('database closed'); }\n`);
put(join(tree, 'ui', 'server.mjs'), `import http from 'node:http';
import { log } from '../src/core/db.mjs';
export const seen = { ...process.env };
export const { seeded } = globalThis;
export { log };
export const server = http.createServer((q, s) => { if (q.url !== '/held') s.end('the fixture'); });\n`);

async function serve(options, body = '', env = {}) {
  const r = await runProof(`const proof = createProof();
const home = await proof.tempDir('cdp-lib-home-');
const out = { home };
const s = await startProofServer({ root: ${JSON.stringify(tree)}, home, ${options} });
${body}
console.log('OUT ' + JSON.stringify(out));
await proof.shutdown();`, { env });
  const line = r.out.split('\n').find((l) => l.startsWith('OUT '));
  return { ...r, value: line ? JSON.parse(line.slice(4)) : null };
}

test('startProofServer: the home, the mock mode and the proof\'s own variables are set before the server is imported', async () => {
  const r = await serve(`env: { WORCA_FLAGS: 'design', WORCA_HOST: undefined }`,
    `const { HOME, USERPROFILE, WORCA_HOME, WORCA_SETTINGS_FILE, WORCA_MOCK, WORCA_FLAGS, WORCA_HOST } = s.mod.seen;
Object.assign(out, { seen: { HOME, USERPROFILE, WORCA_HOME, WORCA_SETTINGS_FILE, WORCA_MOCK, WORCA_FLAGS, WORCA_HOST: WORCA_HOST ?? 'unset' },
  text: await (await fetch(s.base)).text(), port: s.server.address().port, host: s.server.address().address, base: s.base,
  same: (await s.load('ui/server.mjs')) === s.mod });`, { PORT: '1', VERIFY_PORT: '', WORCA_HOST: 'inherited' });
  assert.equal(r.code, 0, r.out + r.err);
  const { home, seen, text, port, host, base, same } = r.value;
  assert.deepEqual(seen, { HOME: home, USERPROFILE: home, WORCA_HOME: home, WORCA_SETTINGS_FILE: join(home, '.worca-cc', 'settings.json'), WORCA_MOCK: '1', WORCA_FLAGS: 'design', WORCA_HOST: 'unset' });
  assert.equal(text, 'the fixture');
  assert.equal(host, '127.0.0.1');
  assert.notEqual(port, 1, 'never the inherited PORT, which is the host app\'s');
  assert.equal(base, `http://127.0.0.1:${port}`);
  assert.equal(same, true, 'load gives the instances the server uses');
});

test('startProofServer: seed runs in the proof\'s home, before the server is imported', async () => {
  const r = await serve(`env: { WORCA_HOME: '/elsewhere' }, seed: async (load) => {
    out.seedHome = process.env.HOME; out.seedWorca = process.env.WORCA_HOME; globalThis.seeded = typeof (await load('src/core/db.mjs')).closeDb; }`,
  `out.serverWorca = s.mod.seen.WORCA_HOME; out.seeded = s.mod.seeded;`);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(r.value.seedHome, r.value.home);
  assert.deepEqual([r.value.seedWorca, r.value.serverWorca], ['/elsewhere', '/elsewhere'], 'the proof may put WORCA_HOME somewhere else');
  assert.equal(r.value.seeded, 'function', 'the server found what seed left');
});

test('startProofServer: switchHome closes the database under the old home and moves WORCA_HOME only', async () => {
  const r = await serve('', `await s.switchHome('/second');
Object.assign(out, { log: [...s.mod.log], WORCA_HOME: process.env.WORCA_HOME, HOME: process.env.HOME });`);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(r.value.log, [`closed with ${r.value.home}`]);
  assert.equal(r.value.WORCA_HOME, '/second');
  assert.equal(r.value.HOME, r.value.home);
});

test('startProofServer: it listens on VERIFY_PORT and says so when the port is taken', async () => {
  const taken = createServer();
  await new Promise((r) => taken.listen(0, '127.0.0.1', r));
  const { port } = taken.address();
  try {
    const r = await serve('', '', { VERIFY_PORT: String(port) });
    assert.equal(r.code, 1);
    assert.match(r.last, new RegExp(`^FAIL the proof did not finish: cannot listen on VERIFY_PORT ${port}: `));
  } finally { await new Promise((r) => taken.close(r)); }
});

test('startProofServer: without a home it refuses, so no proof writes into the real one', async () => {
  const r = await runProof(`createProof();\nawait startProofServer({ root: ${JSON.stringify(tree)} });`);
  assert.equal(r.code, 1);
  assert.match(r.last, /needs a home folder/);
});

const FAKE = put(join(scratch, 'fake-chrome.mjs'), `#!${process.execPath}
import http from 'node:http';
import { writeFileSync } from 'node:fs';
import { WebSocketServer } from ${JSON.stringify(WS)};
const args = process.argv.slice(2);
const of = (k) => args.find((a) => a.startsWith(k + '=')).slice(k.length + 1);
if (process.env.FAKE_LOG) writeFileSync(process.env.FAKE_LOG, JSON.stringify({ args, pid: process.pid, HOME: process.env.HOME }));
if (process.env.FAKE_EXIT) { console.error('cannot start: ' + process.env.FAKE_EXIT); process.exit(7); }
if (process.env.FAKE_CHATTER) await new Promise((r) => process.stderr.write('x'.repeat(Number(process.env.FAKE_CHATTER)), r));
if (process.env.FAKE_STOPS_PROOF) { process.kill(process.ppid, 'SIGTERM'); await new Promise((r) => setTimeout(r, 30_000)); }
const tabs = ['first'];
const port = () => server.address().port;
const target = (id) => ({ type: 'page', id, webSocketDebuggerUrl: 'ws://127.0.0.1:' + port() + '/' + encodeURIComponent(id) });
const server = http.createServer((q, s) => {
  if (q.url === '/json/list') return s.end(JSON.stringify([{ type: 'service_worker' }, ...tabs.map(target)]));
  if (q.method === 'PUT' && q.url.startsWith('/json/new?')) { const id = decodeURIComponent(q.url.slice(10)); tabs.push(id); return s.end(JSON.stringify(target(id))); }
  s.statusCode = 404; s.end();
});
new WebSocketServer({ server }).on('connection', (ws, q) => ws.on('message', (raw) => {
  const m = JSON.parse(raw);
  if (m.method === 'Never') return;
  if (m.method === 'Bad') return ws.send(JSON.stringify({ id: m.id, error: { code: -32000, message: 'no such thing' } }));
  if (m.method === 'Fire') ws.send(JSON.stringify({ method: 'Page.loadEventFired', params: m.params }));
  ws.send(JSON.stringify({ id: m.id, result: { tab: decodeURIComponent(q.url.slice(1)), params: m.params } }));
}));
server.listen(Number(of('--remote-debugging-port')), '127.0.0.1', () => {
  if (of('--remote-debugging-port') === '0') writeFileSync(of('--user-data-dir') + '/DevToolsActivePort', port() + '\\n/devtools/browser/x');
});
`);
chmodSync(FAKE, 0o755);
const posix = { skip: process.platform === 'win32' };
const chromeLog = join(scratch, 'chrome.json');
const FAKE_ENV = { ...process.env, CHROME_BIN: FAKE, FAKE_LOG: chromeLog, CDP_PORT: '', CHROME_NO_SANDBOX: '' };
const launch = async (t, o) => { const c = await launchChrome(o); t.after(() => c.close()); return c; };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('launchChrome: a free port, a profile of its own, the proof\'s flags and no others, and the real HOME', posix, async (t) => {
  const chrome = await launch(t, { args: ['--headless=new', '--window-size=500,400'], env: { ...FAKE_ENV, HOME: scratch } });
  const seen = JSON.parse(readFileSync(chromeLog, 'utf8'));
  const own = process.getuid?.() === 0 ? ['--no-sandbox', '--disable-dev-shm-usage'] : [];
  const profile = seen.args[1].slice('--user-data-dir='.length);
  assert.deepEqual(seen.args, ['--remote-debugging-port=0', `--user-data-dir=${profile}`, ...own, '--headless=new', '--window-size=500,400', 'about:blank']);
  assert.ok(existsSync(join(profile, 'DevToolsActivePort')));
  assert.equal(seen.HOME, userInfo().homedir, 'macOS shows a keychain dialog to a Chrome whose HOME is a temp folder');
  assert.ok(chrome.port > 0);
  await chrome.close();
  assert.equal(alive(seen.pid), false, 'close waits until the browser is gone');
});

test('launchChrome: CHROME_NO_SANDBOX=1 drops the sandbox and CDP_PORT pins the port', posix, async (t) => {
  const free = createServer();
  await new Promise((r) => free.listen(0, '127.0.0.1', r));
  const { port } = free.address();
  await new Promise((r) => free.close(r));
  const chrome = await launch(t, { env: { ...FAKE_ENV, CHROME_NO_SANDBOX: '1', CDP_PORT: String(port) } });
  const { args } = JSON.parse(readFileSync(chromeLog, 'utf8'));
  assert.equal(args[0], `--remote-debugging-port=${port}`);
  assert.deepEqual(args.slice(2, 4), ['--no-sandbox', '--disable-dev-shm-usage']);
  assert.equal(chrome.port, port);
});

test('connectCdp: calls, errors, a time limit, events and a second tab', posix, async (t) => {
  const chrome = await launch(t, { env: FAKE_ENV });
  const cdp = await connectCdp(chrome, { timeoutMs: 5000 });
  assert.deepEqual(await cdp.send('Any.call', { a: 1 }), { tab: 'first', params: { a: 1 } });
  await assert.rejects(cdp.send('Bad'), /^Error: Bad: no such thing$/);
  await assert.rejects(cdp.send('Never', {}, 40), /Never: no answer in 40 ms/);
  const got = [];
  const off = cdp.on('Page.loadEventFired', (p) => got.push(p));
  await cdp.send('Fire', { n: 1 });
  off();
  await cdp.send('Fire', { n: 2 });
  assert.deepEqual(got, [{ n: 1 }]);
  const tab = await cdp.newTab('http://x/?a=1#b');
  assert.deepEqual(await tab.send('Any.call'), { tab: 'http://x/?a=1#b', params: {} });
  assert.equal((await cdp.send('Any.call')).tab, 'first', 'the first tab keeps its own connection');
  const waiting = assert.rejects(cdp.send('Never', {}, 0), /Never: the connection to Chrome closed/);
  await chrome.close();
  await waiting;
  await assert.rejects(cdp.send('Any.call'), /Any\.call: the connection to Chrome closed/);
});

test('a proof that ends leaves nothing behind: not Chrome, not the server, not the database, and says nothing about it', posix, async () => {
  const r = await serve('', `proof.atEnd(() => console.log('cleaned'));
s.server.once('close', () => console.log('server closed'));
s.server.once('request', async () => {
  const cdp = await connectCdp(await launchChrome());
  cdp.send('Never', {}, 0);   // still waiting when Chrome is ended
  proof.shutdown(); proof.shutdown();
});
fetch(s.base + '/held').catch(() => {});
await new Promise(() => {});`, FAKE_ENV);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /^cleaned\nserver closed\ndatabase closed\nPASS 0 checks \(.*\)\n$/);
  assert.equal(r.err, '');
  assert.equal(alive(JSON.parse(readFileSync(chromeLog, 'utf8')).pid), false);
});

test('a proof stopped while it still waits for Chrome to answer ends that Chrome too', posix, async (t) => {
  const r = await runProof(`createProof();\nawait launchChrome();`, { env: { ...FAKE_ENV, FAKE_STOPS_PROOF: '1' } });
  const { pid } = JSON.parse(readFileSync(chromeLog, 'utf8'));
  t.after(() => { if (alive(pid)) process.kill(pid, 'SIGKILL'); });
  assert.match(r.last, /^FAIL the proof was stopped by SIGTERM \(/);
  assert.equal(alive(pid), false);
});

test('launchChrome: a Chrome that writes far more to stderr than a pipe holds still starts', posix, async (t) => {
  const chrome = await launch(t, { env: { ...FAKE_ENV, FAKE_CHATTER: '400000' } });
  assert.ok(chrome.port > 0);
});

test('launchChrome: a Chrome that is missing or ends at once fails now, with its own words', posix, async () => {
  await assert.rejects(launchChrome({ env: { ...FAKE_ENV, CHROME_BIN: join(scratch, 'nowhere') } }), /no Chrome at .*nowhere: set CHROME_BIN/);
  const t0 = Date.now();
  await assert.rejects(launchChrome({ env: { ...FAKE_ENV, FAKE_EXIT: 'a locked profile' } }), (e) => {
    assert.match(e.message, /Chrome ended before it answered \(exit code 7\)/);
    assert.match(e.message, /cannot start: a locked profile/);
    return true;
  });
  assert.ok(Date.now() - t0 < 20_000, 'it does not wait for the 60 s limit');
});

const PERSON = join(scratch, 'person');
async function atItsFirstGitCall(name) {
  const git = join(scratch, `git-for-${name}`, 'git');
  put(git, `#!/bin/sh\nprintf '{"HOME":"%s","CODEX_HOME":"%s"}' "$HOME" "$CODEX_HOME" > "$0.json"\nexit 1\n`);
  chmodSync(git, 0o755);
  await runFile(fileURLToPath(new URL(`../tools/verify-${name}-cdp.mjs`, import.meta.url)),
    { env: { PATH: `${dirname(git)}${delimiter}${process.env.PATH}`, HOME: PERSON, CODEX_HOME: join(PERSON, 'codex'), CHROME_BIN: join(scratch, 'nowhere') } });
  return JSON.parse(readFileSync(`${git}.json`, 'utf8'));
}

test('a proof makes its repo after it left the person\'s home: git there could ask for a signing key or run personal hooks', posix, async () => {
  const proofs = ['memory', 'option-mark', 'run-monitor', 'run-page', 'runs-list', 'schedule-dialog', 'schedules', 'schedules-line', 'scripts'];
  const seen = await Promise.all(proofs.map(atItsFirstGitCall));
  assert.deepEqual(proofs.filter((_, i) => seen[i].HOME === PERSON), []);
});

test('the requirements proof offers the models of its own home, not those of the CODEX_HOME in the shell', posix, async () => {
  const { HOME, CODEX_HOME } = await atItsFirstGitCall('requirements');
  assert.deepEqual([HOME === PERSON, CODEX_HOME], [false, '']);
});
