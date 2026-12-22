// test/no-line-refs-in-comments.test.mjs — a comment in product code never points at a line of a file.
// Line numbers move with every edit, so a `name.mjs:123` reference is wrong soon after it is written and sends the
// reader (or an agent) to the wrong code. Name the function, selector, route or file instead. The files come from
// `git ls-files`, so the check follows the tree. Strings are not comments; a bare `:123` is outside this check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIRS = ['src', 'ui', 'tools', 'plugins', 'extension'];
const SCANNED = /\.(mjs|js|cjs|css|html)$/;
const REF = /[\w-]+\.(mjs|js|cjs|css|html):\d{2,}/g;
const HAS_REF = new RegExp(REF.source);

const PARSE = {
  ecmaVersion: 'latest', allowHashBang: true, allowReturnOutsideFunction: true,
  allowAwaitOutsideFunction: true, allowImportExportEverywhere: true,
};

// Each comment of a JS source as { text, start }; a module first, then a classic script.
function jsComments(src, base = 0) {
  let error;
  for (const sourceType of ['module', 'script']) {
    const out = [];
    try {
      acorn.parse(src, { ...PARSE, sourceType, onComment: (_block, text, start) => out.push({ text, start: base + start }) });
      return out;
    } catch (e) { error = e; }
  }
  throw error;
}

function cssComments(src, base = 0) {
  return [...src.matchAll(/\/\*[\s\S]*?\*\//g)].map((m) => ({ text: m[0], start: base + m.index }));
}

// An inline script is JS when it has no type, or a module or JavaScript one; any other type holds data.
const JS_SCRIPT = /\btype\s*=\s*["']?(?!module\b|text\/javascript\b)[\w/+-]/i;

function htmlComments(src) {
  const out = [...src.matchAll(/<!--[\s\S]*?-->/g)].map((m) => ({ text: m[0], start: m.index }));
  for (const m of src.matchAll(/(<script\b[^>]*>)([\s\S]*?)<\/script>/gi)) {
    if (!JS_SCRIPT.test(m[1])) out.push(...jsComments(m[2], m.index + m[1].length));
  }
  for (const m of src.matchAll(/(<style\b[^>]*>)([\s\S]*?)<\/style>/gi)) out.push(...cssComments(m[2], m.index + m[1].length));
  return out;
}

const commentsOf = (src, ext) => (ext === '.css' ? cssComments(src) : ext === '.html' ? htmlComments(src) : jsComments(src));
const lineAt = (src, index) => src.slice(0, index).split('\n').length;

// `line: reference` for each line reference inside a comment of src.
function lineRefs(src, ext) {
  if (!HAS_REF.test(src)) return [];
  const hits = [];
  for (const c of commentsOf(src, ext)) {
    for (const m of c.text.matchAll(REF)) hits.push(`${lineAt(src, c.start + m.index)}: ${m[0]}`);
  }
  return hits;
}

test('the scan finds line references in JS, CSS and HTML comments, and none in strings', () => {
  assert.deepEqual(lineRefs('// see run.mjs:12\nconst a = "run.mjs:12";\n/* and x-y.js:345 */\n', '.mjs'),
    ['1: run.mjs:12', '3: x-y.js:345']);
  assert.deepEqual(lineRefs('const t = `a.css:10`; // a.css:9\n', '.js'), [], 'one digit is no line reference');
  assert.deepEqual(lineRefs('return 1; // app.js:40\n', '.cjs'), ['1: app.js:40'], 'a classic script parses too');
  assert.deepEqual(lineRefs('.a { content: "b.css:10"; }\n/* from style.css:2261 */\n', '.css'), ['2: style.css:2261']);
  assert.deepEqual(lineRefs([
    '<!-- shell.html:40 -->',
    '<p>page.html:41</p>',
    '<script type="module">// app.js:42\nconst s = "app.js:43";</script>',
    '<script type="application/json">{"a": "app.js:44"}</script>',
    '<style>/* x.css:45 */ .b { content: "x.css:46"; }</style>',
  ].join('\n'), '.html'), ['1: shell.html:40', '3: app.js:42', '6: x.css:45']);
});

test('no comment in src, ui, tools, plugins or extension points at a line of a file', () => {
  const files = execFileSync('git', ['ls-files', '-z', '--', ...DIRS], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 })
    .split('\0').filter((f) => SCANNED.test(f));
  assert.ok(files.length > 1000, `git ls-files listed only ${files.length} files`);
  const hits = [];
  for (const file of files) {
    let src;
    try { src = readFileSync(join(ROOT, file), 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') continue; // deleted in the working tree, not yet in the index
      throw e;
    }
    try {
      for (const hit of lineRefs(src, extname(file))) hits.push(`${file}:${hit}`);
    } catch (e) {
      hits.push(`${file}: does not parse (${e.message})`);
    }
  }
  assert.deepEqual(hits, [], `name the function, selector or route instead of a line number:\n${hits.join('\n')}`);
});
