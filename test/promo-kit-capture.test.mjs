import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { rmSync, readFileSync, existsSync } from 'node:fs';
import { userInfo, homedir } from 'node:os';
import { join } from 'node:path';
import { open, Plate, startApp, leakGuard, freePort, spawnArgv, defaultDeny } from '../assets/promo-kit/capture/lib.mjs';
import { pool, onlyFromArgv, capturePlates } from '../assets/promo-kit/capture/lib.mjs';
import { decodePNG, encodePNG } from '../assets/promo-kit/tools/analyze.mjs';
import { findChrome } from '../assets/promo-kit/tools/find-tools.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const CHROME = findChrome();
const noChrome = CHROME ? false : 'no Chrome-family browser on this host (set WORCA_CHROME)';

test('decodePNG keeps the alpha channel; encodePNG round-trips RGB', () => {
  const rgb = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30]);
  const back = decodePNG(encodePNG(2, 2, rgb));
  assert.equal(back.width, 2); assert.equal(back.height, 2);
  assert.deepEqual([...back.rgb], [...rgb]);
  assert.equal(back.alpha, null, 'RGB PNG has no alpha');
});

test('leakGuard throws on the user name or home path, quietly passes demo text', () => {
  const name = userInfo().username;
  const deny = defaultDeny().includes(name) ? undefined : [name, homedir()];
  assert.throws(() => leakGuard(`Signed in as ${name}`, deny), /leak guard/);
  assert.ok(!['root', 'node', 'runner', 'app'].some((u) => defaultDeny().includes(u)));
  assert.throws(() => leakGuard(`opened ${homedir()}/projects/app`), /leak guard/);
  assert.throws(() => leakGuard('owner: Pat', ['pat']), /leak guard/);
  assert.doesNotThrow(() => leakGuard('Acme dashboard · 24 runs · Sam Lee', ['pat']));
  assert.doesNotThrow(() => leakGuard('compatible pattern', ['pat']), 'whole words only');
  assert.throws(() => leakGuard(`hi ${name}`, [name]), (e) => !e.message.includes(name));
});

test('spawnArgv: argv arrays everywhere; a Windows .cmd shim (npm) goes through cmd.exe with quoted args', () => {
  assert.deepEqual(spawnArgv('npm', ['run', 'dev'], { platform: 'linux', env: {} }), { file: 'npm', args: ['run', 'dev'], verbatim: false });
  const env = { Path: 'C:\\Program Files\\nodejs', PATHEXT: '.COM;.EXE;.BAT;.CMD', ComSpec: 'C:\\Windows\\system32\\cmd.exe' };
  const exists = (p) => p === 'C:\\Program Files\\nodejs\\npm.CMD' || p === 'C:\\Program Files\\nodejs\\node.EXE';
  const npm = spawnArgv('npm', ['run', 'dev', '--', '--port', '4567', '--title', 'My App'], { platform: 'win32', env, exists });
  assert.equal(npm.file, 'C:\\Windows\\system32\\cmd.exe');
  assert.equal(npm.verbatim, true);
  assert.deepEqual(npm.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.equal(npm.args[3], '""C:\\Program Files\\nodejs\\npm.CMD" run dev -- --port 4567 --title "My App""');
  assert.deepEqual(spawnArgv('node', ['server.js'], { platform: 'win32', env, exists }),
    { file: 'C:\\Program Files\\nodejs\\node.EXE', args: ['server.js'], verbatim: false });
});

test('startApp runs the app on its own port with a temp HOME, and stop() frees the port', async () => {
  const port = await freePort();
  const script = "const h=require('http');h.createServer((q,s)=>{s.end(JSON.stringify({home:process.env.HOME,up:process.env.USERPROFILE}))}).listen(+process.env.PORT,'127.0.0.1')";
  const app = await startApp({ cmd: process.execPath, args: ['-e', script], port, readyUrl: `http://127.0.0.1:${port}/`, timeoutMs: 20000 });
  try {
    assert.equal(app.url, `http://127.0.0.1:${port}/`);
    const body = await (await fetch(app.url)).json();
    assert.notEqual(body.home, homedir(), 'HOME is sandboxed');
    assert.equal(body.home, body.up, 'USERPROFILE matches HOME');
    assert.ok(body.home.includes('promo-app-home-'), body.home);
  } finally { await app.stop(); }
  await new Promise((res, rej) => { const s = createServer(); s.once('error', rej); s.listen(port, '127.0.0.1', () => s.close(res)); });
  assert.equal(existsSync(app.home), false, 'temp HOME removed');
});

test('startApp.stop() kills the whole tree: a grandchild server (like npm → node) lets go of the port', async () => {
  const port = await freePort();
  const server = "require('http').createServer((q,s)=>s.end('ok')).listen(+process.env.PORT,'127.0.0.1')";
  const parent = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(server)}], { stdio: 'inherit' })`;
  const app = await startApp({ cmd: process.execPath, args: ['-e', parent], port, timeoutMs: 20000 });
  assert.equal(await (await fetch(app.url)).text(), 'ok');
  await app.stop();
  await new Promise((res, rej) => { const s = createServer(); s.once('error', rej); s.listen(port, '127.0.0.1', () => s.close(res)); });
});

test('startApp keeps a HOME the caller provides and fails fast when the app exits early', async () => {
  await assert.rejects(startApp({ cmd: process.execPath, args: ['-e', 'console.error("boom"); process.exit(3)'], timeoutMs: 20000 }),
    /exited.*3[\s\S]*boom/);
  const home = tmpDir('promo-own-home-');
  const port = await freePort();
  const app = await startApp({ cmd: process.execPath, args: ['-e', "require('http').createServer((q,s)=>s.end(process.env.HOME)).listen(+process.env.PORT,'127.0.0.1')"],
    env: { HOME: home }, port, timeoutMs: 20000 });
  try { assert.equal(await (await fetch(app.url)).text(), home); } finally { await app.stop(); rmSync(home, { recursive: true, force: true }); }
});

test('Plate.begin(...).shot() writes a transparent PNG of one component and merges the manifest', { skip: noChrome }, async () => {
  const server = createServer((q, s) => {
    s.setHeader('content-type', 'text/html');
    s.end(`<!doctype html><html><body style="margin:0;background:#888">
      <header style="height:60px;background:#222;color:#fff">App chrome</header>
      <div class="card" style="position:absolute;left:200px;top:150px;width:300px;height:160px;background:#fff;border-radius:12px">
        <b class="title">Demo card</b><button class="go">Go</button></div></body></html>`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const promo = tmpDir('promo-kit-plates-');
  const { page, close } = await open({ url: `http://127.0.0.1:${server.address().port}/`, dsf: 2, width: 900, height: 600, promoDir: promo });
  try {
    const p = await Plate.begin(page, 'hook-card', { target: '.card', pad: 20, dsf: 2, desc: 'Demo card', anchors: { go: '.go' } });
    const file = await p.shot('default');
    assert.equal(file, 'plates/hook-card/default.png');
    const img = decodePNG(readFileSync(join(promo, file)));
    assert.equal(img.width, (300 + 40) * 2);
    assert.equal(img.height, (160 + 40) * 2);
    assert.ok(img.alpha, 'PNG has an alpha channel');
    assert.equal(img.alpha[0], 0, 'corner is transparent');
    const c = (img.height >> 1) * img.width + (img.width >> 1);
    assert.equal(img.alpha[c], 255, 'centre is opaque');
    assert.deepEqual([...img.rgb.subarray(c * 3, c * 3 + 3)], [255, 255, 255], 'centre is the white card');
    p.save();
    const m = JSON.parse(readFileSync(join(promo, 'plates', 'manifest.json'), 'utf8'));
    assert.equal(m.version, 1);
    assert.deepEqual(m.plates['hook-card'].states.default, { file: 'plates/hook-card/default.png', w: 340, h: 200 });
    assert.ok(m.plates['hook-card'].anchors.go.w > 0);
    const q = await Plate.begin(page, 'hook-title', { target: '.title', pad: 8 });
    await q.shot('default'); q.save();
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(promo, 'plates', 'manifest.json'), 'utf8')).plates).sort(), ['hook-card', 'hook-title']);
    await assert.rejects(Plate.begin(page, '../escape', { target: '.card' }), /plate name/);
  } finally { await close(); server.close(); rmSync(promo, { recursive: true, force: true }); }
});

test('pool runs at most `limit` at once and keeps item order', async () => {
  let live = 0; let peak = 0;
  const out = await pool([1, 2, 3, 4, 5, 6, 7], 3, async (n) => { live += 1; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 5)); live -= 1; return n * 2; });
  assert.deepEqual(out, [2, 4, 6, 8, 10, 12, 14]);
  assert.equal(peak, 3);
  assert.deepEqual(await pool([1, 2], Number.NaN, async (n) => n), [1, 2], 'a bad limit still runs every item');
});

test('onlyFromArgv reads --only a,b and --only=a; every name is kept', () => {
  assert.deepEqual(onlyFromArgv(['node', 'c.mjs', '--only', 'hook-inbox,close-cta']), ['hook-inbox', 'close-cta']);
  assert.deepEqual(onlyFromArgv(['node', 'c.mjs', '--only=a']), ['a']);
  assert.equal(onlyFromArgv(['node', 'c.mjs']), null);
  assert.deepEqual(onlyFromArgv(['node', 'c.mjs', '--only', 'Hook Inbox,../x']), ['Hook Inbox', '../x'], 'kept, so capturePlates reports them as unknown instead of capturing every plate');
  for (const argv of [['--only'], ['--only='], ['--only', ''], ['--only', ' , '], ['--only', '--json']]) {
    assert.throws(() => onlyFromArgv(['node', 'c.mjs', ...argv]), { message: '--only needs at least one plate name' }, argv.join(' '));
  }
});

test('capturePlates: plates in parallel, each in its own context; --only re-captures just those', { skip: noChrome }, async () => {
  const server = createServer((q, s) => {
    s.setHeader('content-type', 'text/html');
    s.end(`<!doctype html><html><body style="margin:0;background:#888">
      <div id="a" style="position:absolute;left:40px;top:40px;width:120px;height:40px;background:#fff">A</div>
      <div id="b" style="position:absolute;left:240px;top:40px;width:120px;height:40px;background:#fff">B</div></body></html>`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const promoDir = tmpDir('promo-cap-');
  const pages = new Set();
  const order = []; let live = 0; let peak = 0;
  const spec = (name, sel, extra = {}) => ({ name, dsf: 1, ...extra, run: async ({ page }) => {
    pages.add(page); live += 1; peak = Math.max(peak, live); order.push(name);
    try { const p = await Plate.begin(page, name, { target: sel, pad: 4, dsf: 1, promoDir }); await p.shot('default'); p.save(); } finally { live -= 1; }
  } });
  try {
    const logs = [];
    const r = await capturePlates([spec('pm', '#a', { mutates: true }), spec('pa', '#a'), spec('pb', '#b'), spec('pd', '#b'), { name: 'pc', run: async () => { throw new Error('boom'); } }],
      { url, promoDir, concurrency: 2, chrome: CHROME, log: (l) => logs.push(l) });
    assert.deepEqual(r.done.sort(), ['pa', 'pb', 'pd', 'pm']);
    assert.equal(peak, 2, 'two plates at once (concurrency 2)');
    assert.equal(order.at(-1), 'pm', 'a plate that changes app data runs alone, after the others');
    assert.deepEqual(r.failed, [{ name: 'pc', error: 'boom' }]);
    assert.equal(pages.size, 4, 'each plate gets its own page');
    assert.ok(logs.some((l) => /plate pc: FAILED: boom/.test(l)), logs.join('\n'));
    const img = decodePNG(readFileSync(join(promoDir, 'plates', 'pb', 'default.png')));
    assert.equal(img.width, 128); assert.equal(img.height, 48);
    const again = await capturePlates([spec('pa', '#a'), spec('pb', '#b')], { url, promoDir, only: ['pb'], chrome: CHROME, log: () => {} });
    assert.deepEqual(again.done, ['pb']);
    assert.deepEqual(again.skipped, ['pa']);
    assert.deepEqual(again.unknown, []);
    const typo = await capturePlates([spec('pa', '#a')], { url, promoDir, only: ['pz'], chrome: CHROME, log: () => {} });
    assert.deepEqual([typo.done, typo.unknown], [[], ['pz']], 'a name no plate has is reported, not silently skipped');
    await assert.rejects(capturePlates([spec('pa', '#a'), spec('pa', '#b')], { url, promoDir, chrome: CHROME }), /share a name/);
    const m = JSON.parse(readFileSync(join(promoDir, 'plates', 'manifest.json'), 'utf8'));
    assert.deepEqual(Object.keys(m.plates).sort(), ['pa', 'pb', 'pd', 'pm']);
    const cap = JSON.parse(readFileSync(join(promoDir, 'plates', 'capture.json'), 'utf8'));
    assert.deepEqual(Object.keys(cap.plates).sort(), ['pa', 'pb', 'pc', 'pd', 'pm']);
    assert.equal(cap.plates.pc.ok, false);
  } finally { server.close(); rmSync(promoDir, { recursive: true, force: true }); }
});

test('capturePlates: data a seeding page kept in the browser (localStorage, IndexedDB) reaches every plate', { skip: noChrome }, async () => {
  const server = createServer((q, s) => { s.setHeader('content-type', 'text/html'); s.end('<!doctype html><html><body><div id="a">A</div></body></html>'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const promoDir = tmpDir('promo-cap-seed-');
  const seed = await open({ url, chrome: CHROME, promoDir });
  try {
    await seed.page.evaluate(() => new Promise((res, rej) => {
      localStorage.setItem('boards', '2');
      const r = indexedDB.open('app', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => { const tx = r.result.transaction('kv', 'readwrite'); tx.objectStore('kv').put('seeded', 'k'); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); };
      r.onerror = () => rej(r.error);
    }));
    const storageState = await seed.ctx.storageState({ indexedDB: true });
    await seed.close();
    const seen = {};
    const read = (name) => ({ name, dsf: 1, run: async ({ page }) => {
      seen[name] = await page.evaluate(() => new Promise((res) => {
        const r = indexedDB.open('app', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('kv');
        r.onsuccess = () => { const g = r.result.transaction('kv').objectStore('kv').get('k'); g.onsuccess = () => res([localStorage.getItem('boards'), g.result ?? null]); };
      }));
    } });
    const r = await capturePlates([read('p1'), read('p2')], { url, promoDir, storageState, chrome: CHROME, log: () => {} });
    assert.deepEqual(r.done.sort(), ['p1', 'p2']);
    assert.deepEqual(seen, { p1: ['2', 'seeded'], p2: ['2', 'seeded'] });
    const bare = await capturePlates([read('p3')], { url, promoDir, chrome: CHROME, log: () => {} });
    assert.deepEqual([bare.done, seen.p3], [['p3'], [null, null]], 'without it a plate starts empty');
  } finally { await seed.close(); server.close(); rmSync(promoDir, { recursive: true, force: true }); }
});
