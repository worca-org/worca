// test/page-modules.test.mjs — the page names the modules its browser would find late, so that it fetches them ahead. The
// list must be what the browser would find by itself, and it must never stop the page.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as acorn from 'acorn';
import { JSDOM } from 'jsdom';
import { appServer } from './helpers/app-server.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { waitFor } from './helpers/wait.mjs';
import { lateModules } from '../src/core/page-modules.mjs';

useTempHome(after);

// Set up to be reached through a proxy, as a hosted Worca is; the requests come from this machine and need no sign-in.
const REMOTE = { WORCA_ALLOWED_HOSTS: 'worca.example.com', WORCA_INSECURE_NO_IDENTITY_CHECK: '1' };
let srv, base;
before(async () => {
  Object.assign(process.env, REMOTE);
  const { app } = await import('../ui/server.mjs');
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  if (srv) await new Promise((r) => { srv.close(r); srv.closeAllConnections(); });
  for (const name of Object.keys(REMOTE)) delete process.env[name];
});

/** What a browser loads for `entry`, address → the number of imports on the way there: it asks for a module, parses it,
 *  and asks for each module that one imports. */
async function loadedFor(entry) {
  const urls = new Map([[entry, 0]]);
  for (const [url, level] of urls) {
    const res = await fetch(base + url);
    assert.equal(res.status, 200, url);
    assert.match(res.headers.get('content-type') || '', /javascript/, url);
    const { body } = acorn.parse(await res.text(), { ecmaVersion: 'latest', sourceType: 'module' });
    for (const { source } of body) {
      if (!source) continue;
      const { pathname, search } = new URL(source.value, base + url);
      if (!urls.has(pathname + search)) urls.set(pathname + search, level + 1);
    }
  }
  return urls;
}

test('the page of a hosted Worca asks, once its stylesheet is there, for exactly the modules that its script needs and does not import itself', async () => {
  const html = await (await fetch(`${base}/`)).text();
  const [, entry] = /<script src="([^"]+)" type="module">/.exec(html);
  const [ahead] = /<script src="[^"]+" data-modules="[^"]*" async><\/script>/.exec(html);
  assert.ok(html.indexOf('rel="stylesheet"') < html.indexOf(ahead) && html.indexOf(ahead) < html.indexOf('</head>'));

  let sendStyle;
  const slow = http.createServer((req, res) => { sendStyle = () => res.setHeader('content-type', 'text/css').end('p {}'); });
  await new Promise((r) => slow.listen(0, '127.0.0.1', r));
  const dom = new JSDOM(`<head><link rel="stylesheet" href="http://127.0.0.1:${slow.address().port}/style.css">${ahead}</head>`, { url: `${base}/`, runScripts: 'dangerously', resources: 'usable' });
  const { document } = dom.window;
  const asked = () => [...document.querySelectorAll('link[rel="modulepreload"]')].map((l) => new URL(l.href).pathname);
  await new Promise((r) => { document.querySelector('script').addEventListener('load', r, { once: true }); });
  assert.deepEqual(asked(), [], 'the script has run and waits for the stylesheet');
  const styled = new Promise((r) => { dom.window.addEventListener('load', r, { once: true }); });
  await waitFor(() => sendStyle);
  sendStyle();
  await styled;
  const links = asked();
  dom.window.close();
  await new Promise((r) => { slow.close(r); slow.closeAllConnections(); });

  const loaded = await loadedFor(entry);
  assert.ok(loaded.size > 500, 'the walk reached the whole app');
  assert.deepEqual(links.sort(), [...loaded].filter(([, level]) => level > 1).map(([url]) => url).sort());
});

/** A small tree: `files` by path below its folder. The page's script imports first.mjs and near.mjs, so the browser finds these
 *  two by itself. `list()` is what the page of /app.js would name. */
function tree(files) {
  const dir = tmpDir('worca-page-modules-');
  const write = (rel, text, time = new Date()) => {
    const file = path.join(dir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    utimesSync(file, time, time);
  };
  write('ui/public/app.js', "import './near.mjs';\nimport './first.mjs';\n");
  write('ui/public/near.mjs', '');
  for (const [rel, text] of Object.entries(files)) write(rel, text);
  const roots = { '/src/shared/': path.join(dir, 'src/shared'), '/': path.join(dir, 'ui/public') };
  return { write, remove: (rel) => rmSync(path.join(dir, rel)), list: () => lateModules('/app.js', roots) };
}

test('every static form counts, on every level and over both folders; import(), packages, other hosts and queries do not', () => {
  const t = tree({
    'ui/public/first.mjs': "import { a } from './a.mjs';\nimport './chat/side.mjs';\nimport {\n  b,\n} from \"./b.mjs\";\nimport x from 'pkg';\nimport y from '//other.host/y.mjs';\nimport './q.mjs?v=2';\n"
      + "import './near.mjs';\n// import './comment.mjs';\nconst later = () => import('./lazy.mjs');\n",   // near.mjs: the shortest way to it counts
    'ui/public/a.mjs': "export * from '../../src/shared/s.mjs';\nimport './..%2f..%2fout.mjs';\n",
    'out.mjs': '',   // no address of the page leads out of its folders
    'ui/public/b.mjs': "import './app.js';\nimport './first.mjs';\n",   // back to the start: no endless walk
    'ui/public/chat/side.mjs': "import { s } from '../../../src/shared/s.mjs';\nexport { a } from '../a.mjs';\n",
    'ui/public/lazy.mjs': "import './only-lazy.mjs';\n",
    'ui/public/only-lazy.mjs': '',
    'ui/public/comment.mjs': '',
    'ui/public/pkg': '',
    'ui/public/y.mjs': '',
    'ui/public/q.mjs': '',
    'src/shared/s.mjs': "import './deep/d e.mjs';\nexport const s = 1;\n",
    'src/shared/deep/d e.mjs': '',
  });
  assert.deepEqual(t.list(), ['/a.mjs', '/chat/side.mjs', '/b.mjs', '/src/shared/s.mjs', '/src/shared/deep/d%20e.mjs']);
});

test('a missing file, a folder, a syntax error and a bad address cost only their own link', () => {
  const t = tree({
    'ui/public/first.mjs': "import './gone.mjs';\nimport './folder.mjs';\nimport './%zz.mjs';\nimport './broken.mjs';\nimport './a.mjs';\n",
    'ui/public/folder.mjs/x.mjs': '',
    'ui/public/broken.mjs': "import './b.mjs';\nconst = ;\n",
    'ui/public/a.mjs': '',
    'ui/public/b.mjs': '',
  });
  assert.deepEqual(t.list(), ['/broken.mjs', '/a.mjs', '/b.mjs']);
  t.remove('ui/public/app.js');
  assert.deepEqual(t.list(), []);
});

test('a changed, a new and a removed file are in the next list, without a restart', () => {
  const t = tree({ 'ui/public/first.mjs': "import './a.mjs';\n", 'ui/public/a.mjs': '' });
  assert.deepEqual(t.list(), ['/a.mjs']);
  t.write('ui/public/a.mjs', "import './new.mjs';\n");
  assert.deepEqual(t.list(), ['/a.mjs']);
  t.write('ui/public/new.mjs', '');
  assert.deepEqual(t.list(), ['/a.mjs', '/new.mjs']);
  const later = new Date(Date.now() + 5000);
  t.write('ui/public/two.mjs', '');
  t.write('ui/public/a.mjs', "import './two.mjs';\n", later);   // the same size, another time
  assert.deepEqual(t.list(), ['/a.mjs', '/two.mjs']);
  t.write('ui/public/a.mjs', '', later);   // the same time, another size
  assert.deepEqual(t.list(), ['/a.mjs']);
  t.remove('ui/public/a.mjs');
  assert.deepEqual(t.list(), []);
});
