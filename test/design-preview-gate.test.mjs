import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { appServer } from './helpers/app-server.mjs';
import { mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import express from 'express';
import { createPreviewGrants } from '../src/core/design/preview-grants.mjs';
import { createPreviewGate } from '../src/core/design/preview-gate.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = { skip: process.platform === 'win32' ? 'symlinks' : false };

const root = realpathSync(tmpDir('worca-gate-'));
const servers = [];
after(async () => {
  await Promise.all(servers.map((s) => new Promise((done) => { s.closeAllConnections?.(); s.close(() => done()); })));
  rmSync(root, { recursive: true, force: true });
});

const work = join(root, 'd_a', 'work');
const CAFE = 'caf' + String.fromCharCode(0xe9) + '.png';
const FIXTURE = {
  [join(work, 'plan.json')]: '{}',
  [join(work, 'x.js')]: 'console.log(1);\n',
  [join(work, 'm.mjs')]: 'export {};\n',
  [join(work, 'assets', 'hero.png')]: 'PNG-hero',
  [join(work, 'assets', 'Hero Image (1).png')]: 'PNG-hero-image',
  [join(work, 'assets', CAFE)]: 'PNG-cafe',
  [join(work, 'assets', 'thing.xyz')]: 'XYZ',
  [join(work, 'assets', 'p.woff2')]: 'wOF2-font-bytes',
  [join(work, 'assets', 'empty.png')]: '',
  [join(work, '.crew.json')]: '[]',
  [join(work, '.asks', 'a.json')]: '{}',
  [join(work, '.kit', 'CONTRACT.md')]: '# kit\n',
  [join(root, 'd_a', 'dist', 'a.html')]: '<p>dist</p>',
  [join(root, 'd_b', 'work', 'only-b.txt')]: 'only b',
  [join(root, 'secret.txt')]: 'SECRET',
};
for (const [file, text] of Object.entries(FIXTURE)) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const DESIGNS = { d_a: { workDir: work, kind: 'web' }, d_b: { workDir: join(root, 'd_b', 'work'), kind: 'web' } };
const LOCAL_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
const hostNameOk = (host) => {
  try { return LOCAL_NAMES.has(new URL(`http://${host}`).hostname); } catch { return false; }
};
const docStub = (calls) => (o) => { calls.push(o); return `<!doctype html><script nonce="${o.nonce}"></script>`; };
const lookup = (designs) => (id) => (Object.hasOwn(designs, id) ? designs[id] : null);

function deps(over = {}) {
  return { grants: createPreviewGrants(), hostNameOk, designFor: lookup(DESIGNS), renderDoc: docStub([]), enabled: () => true, ...over };
}

async function boot({ now, renderDoc, enabled, inlineDefault } = {}) {
  const grants = createPreviewGrants({ now });
  const calls = [];
  let designs = { ...DESIGNS };
  const gate = createPreviewGate(deps({
    grants,
    designFor: (id) => lookup(designs)(id),
    renderDoc: renderDoc ?? docStub(calls),
    ...(enabled ? { enabled } : {}),
    ...(inlineDefault ? { inlineDefault } : {}),
  }));
  const app = express();
  app.use('/design-preview', gate);
  app.use((_q, s) => s.status(599).send('fell through'));
  const server = appServer(app);
  servers.push(server);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  const raw = (path, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const r = { status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') };
        try { assert.notEqual(r.status, 599, `fell through the gate: ${method} ${path}`); resolve(r); } catch (e) { reject(e); }
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
  const t = grants.mint({ designId: 'd_a', owner: null }).token;
  return { t, raw, grants, setDesigns: (next) => { designs = next; }, work, root, calls };
}

test('an expired grant and a deleted design are plain 404s, and the grant goes', async () => {
  let now = 0; const { t, raw, grants, setDesigns } = await boot({ now: () => now });
  now = 43_200_000;
  assert.equal((await raw(`/design-preview/${t}/build/`)).status, 404);
  now = 0; const t2 = grants.mint({ designId: 'd_a', owner: null }).token;
  setDesigns({});
  const r = await raw(`/design-preview/${t2}/run/assets/hero.png`);
  assert.equal(r.status, 404);
  assert.equal(grants.check(t2), null);
});
test('dot segments and other escapes are 404 as raw paths, and the secret never appears', async () => {
  const { t, raw } = await boot();
  for (const rel of ['../secret.txt', '../../secret.txt', '%2e%2e/%2e%2e/secret.txt', '%2E%2E%2F%2E%2E%2Fsecret.txt', '..%2f..%2fsecret.txt', '.%2e/.%2e/secret.txt',
    '..%5c..%5csecret.txt', 'assets/../../../secret.txt', '../dist/a.html', '../../d_b/work/only-b.txt', '.crew.json', '.asks/a.json', '.kit/CONTRACT.md', 'a%00b', '%zz']) {
    const r = await raw(`/design-preview/${t}/build/${rel}`);
    assert.equal(r.status, 404, rel); assert.ok(!r.text.includes('SECRET'), rel);
  }
});
test('a link in the design folder that leads out of it is 404', POSIX, async () => {
  const { t, raw, work, root } = await boot();
  symlinkSync(join(root, 'secret.txt'), join(work, 'leak.txt'));
  mkdirSync(join(root, 'elsewhere')); writeFileSync(join(root, 'elsewhere', 'x.txt'), 'SECRET');
  symlinkSync(join(root, 'elsewhere'), join(work, 'linked'));
  assert.equal((await raw(`/design-preview/${t}/build/leak.txt`)).status, 404);
  assert.equal((await raw(`/design-preview/${t}/build/linked/x.txt`)).status, 404);
});
