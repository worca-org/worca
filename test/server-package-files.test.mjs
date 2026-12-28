import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { useTempHome } from './helpers/temp-home.mjs';
import { startLiveApp } from './helpers/live-app.mjs';
import { staticImports } from '../src/core/static-imports.mjs';
import { importClosure } from '../tools/import-graph.mjs';

useTempHome(after);

const root = new URL('../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');
const covered = (path, entries) => entries.some((e) => e === path || (e.endsWith('/**') && path.startsWith(e.slice(0, -2))) || (e.endsWith('/') && path.startsWith(e)));

const ENTRIES = ['ui/server.mjs', 'src/cli/worca-cc.mjs', 'src/core/ask/mcp-stdio.mjs', 'src/core/mcp/launch.mjs'];

test('every module that the server, the command line and the MCP child programs load is in the published package', () => {
  const { files } = JSON.parse(read('package.json'));
  const loaded = new Set(ENTRIES.flatMap((entry) => [entry, ...importClosure(entry).modules]));
  assert.ok([...loaded].some((m) => m.startsWith('ui/server/')) && [...loaded].some((m) => m.startsWith('ui/routes/')), 'the walk reaches the server\'s own modules and the routes');
  assert.deepEqual([...loaded].filter((m) => !covered(m, files)), []);
});

const found = (text, ...patterns) => patterns.flatMap((re) => Array.from(text.matchAll(re), (m) => m[1]));
const LOADS = {
  'text/html': (text) => found(text, /<script\b[^>]*\ssrc="([^"]+)"/g, /<link\b[^>]*\shref="([^"]+)"/g, /"(\/[^"]+\.m?js)"/g),
  'text/css': (text) => found(text, /@import\s+(?:url\()?["']([^"']+)/g, /url\(["']?([^"')]+)["']?\)/g),
  'text/javascript': (text) => [...staticImports(text), ...found(text, /\bimport\(\s*'([^']+)'\s*\)/g)],
};
const TYPES = { js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png', woff2: 'font/woff2' };

test('the page and every script, style and module it loads are served, and are in the published package', async () => {
  const { ask } = await startLiveApp(after);
  const { files } = JSON.parse(read('package.json'));
  const wrong = [];
  const seen = new Set(['/']);
  for (const path of seen) {
    const r = await ask('GET', path);
    const type = r.type.split(';')[0];
    if (r.status !== 200 || type !== (path === '/' ? 'text/html' : TYPES[path.split('.').pop()])) { wrong.push(`${path}: ${r.status} ${type}`); continue; }
    if (path !== '/' && !path.startsWith('/vendor/') && !covered(path.startsWith('/src/') ? path.slice(1) : `ui/public${path}`, files)) wrong.push(`${path}: not in the package`);
    for (const spec of LOADS[type]?.(r.text) || []) {
      if (!/^(data:|https?:|#|\/vendor\/)/.test(spec) || (spec.startsWith('/vendor/') && !path.startsWith('/vendor/'))) seen.add(new URL(spec, `http://page${path}`).pathname);
    }
  }
  assert.deepEqual(wrong, []);
  assert.ok(seen.size > 300, `only ${seen.size} files followed`);
});
