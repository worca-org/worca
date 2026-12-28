import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { main } from '../tools/comments.mjs';
import { clean, review } from '../tools/comments/clean.mjs';
import { whyNotTheSame } from '../tools/comments/proof.mjs';
import { scan } from '../tools/comments/scan.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { checkRows } from './helpers/rows.mjs';

const lines = (...parts) => parts.map((part) => `${part}\n`).join('');

function becomes(file, cases) {
  return checkRows(cases.map(([name, source, expected]) => ({
    name,
    run: () => {
      assert.equal(clean(source, file), expected);
      assert.equal(clean(expected, file), expected, 'a second run changes nothing');
    },
  })));
}

function isRefused(file, cases) {
  return checkRows(cases.map(([name, source, message]) => ({ name, run: () => assert.throws(() => clean(source, file), message) })));
}

function verdictOn(text, { file = 'x.mjs', code = 'a();' } = {}) {
  const [first] = review(`${text}\n${code}\n`, file);
  return first.refusal;
}

test('JavaScript loses its comments and keeps its layout', () => becomes('x.mjs', [
  ['a comment with a line of its own', lines('a();', '// x', 'b();'), lines('a();', 'b();')],
  ['a blank line above it stays', lines('a();', '', '// x', 'b();'), lines('a();', '', 'b();')],
  ['blank lines on both sides become one', lines('a();', '', '// x', '', 'b();'), lines('a();', '', 'b();')],
  ['no blank line opens or ends a block', lines('if (a) {', '  // x', '', '  b();', '', '  // y', '}'), lines('if (a) {', '  b();', '}')],
  ['at the end of a line', lines('a(); // x', 'b();'), lines('a();', 'b();')],
  ['continued below the end of a line', lines('a(); // x', '     // y', 'b();'), lines('a();', 'b();')],
  ['between the arguments of a call', lines('f(/* n */ 1, /* m */2 /* z */, 3);'), lines('f(1, 2, 3);')],
  ['between two words', lines('return/**/x'), lines('return x')],
  ['between two operators', lines('a = b +/**/+c;'), lines('a = b + +c;')],
  ['between a slash and a regular expression', lines('a = b //**/ 2', '/**/ /re/g;'), lines('a = b', '/re/g;')],
  ['between a number and a dot', lines('1/**/.toString();'), lines('1 .toString();')],
  ['a return that ends inside a comment', lines('function f() { return /*', '*/ 1 }'), lines('function f() { return', ' 1 }')],
  ['a statement that ends inside a comment', lines('let a = 1 /*', '*/ let b = 2'), lines('let a = 1', ' let b = 2')],
  ['a statement that goes on below a comment', lines('a = b // x', '// y', '(c)'), lines('a = b', '(c)')],
  ['a catch that only explains itself', lines('try { a() } catch { /* why */ }'), lines('try { a() } catch {}')],
  ['the same over several lines', lines('try { a() } catch {', '  // why', '}'), lines('try { a() } catch {}')],
  ['a function that only explains itself', lines('x.catch(() => { /* gone */ });'), lines('x.catch(() => {});')],
  ['below a shebang', lines('#!/usr/bin/env node', '// x', '', 'import "a";'), lines('#!/usr/bin/env node', '', 'import "a";')],
  ['strings, templates and regular expressions',
    lines('s = "// no" + `/* no */ ${ a /* yes */ } // no` + /[/*]\\/\\//;'),
    lines('s = "// no" + `/* no */ ${ a } // no` + /[/*]\\/\\//;')],
  ['Windows line breaks', 'a(); // x\r\n// y\r\nb();\r\n', 'a();\r\nb();\r\n'],
  ['a line separator ends a line comment', 'a // x\u2028b\n', 'a\u2028b\n'],
  ['a byte order mark', '\uFEFF// x\na();\n', '\uFEFFa();\n'],
  ['at the top of the file', lines('// x', '', 'import "a";'), lines('import "a";')],
  ['at the end of the file', lines('a();', '// x'), lines('a();')],
  ['at the end without a line break', 'a();\n// x', 'a();'],
  ['nothing but a comment', lines('// x'), ''],
  ['before the code of its line', lines('  /* x */ a();'), lines('  a();')],
  ['over two lines, before code', lines('a();', '  /* x', ' y */ b();'), lines('a();', '  b();')],
  ['between a block and its else', lines('if (a) {', '  b();', '}', '// c', 'else {', '  d();', '}'), lines('if (a) {', '  b();', '} else {', '  d();', '}')],
  ['a heading leaves a blank line', lines('a();', '// ── b ──', 'b();'), lines('a();', '', 'b();')],
  ['a heading at the top of a block leaves none', lines('f(() => {', '  // --- b ---', '  b();', '});'), lines('f(() => {', '  b();', '});')],
  ['a doc block', lines('/**', ' * Adds.', ' * @returns {number}', ' */', 'export const add = 1;'), lines('export const add = 1;')],
  ['a classic script', lines('with (a) b(); // x'), lines('with (a) b();')],
]));

test('comments that may stay keep their text and place', () => becomes('x.mjs', [
  ['a Why line', lines('a();', '// Why: b() closes the file.', 'b();'), lines('a();', '// Why: b() closes the file.', 'b();')],
  ['a Why line below an old comment', lines('// old', '// Why: b() closes the file.', 'b();'), lines('// Why: b() closes the file.', 'b();')],
  ['a Why comment at the end of a line', lines('a(); /* x */ // Why: b() closes the file.', 'b(); // y'), lines('a(); // Why: b() closes the file.', 'b();')],
  ['a Why comment above an old one in another column', lines('a(); // Why: b() closes the file.', '// x', 'b();'), lines('a(); // Why: b() closes the file.', 'b();')],
  ['a mark for the bundler', lines('const a = /*#__PURE__*/ f(); // x'), lines('const a = /*#__PURE__*/ f();')],
]));

test('CSS loses its comments and keeps its values', () => becomes('x.css', [
  ['at the end of a rule', lines('.a { color: red; /* x */ }'), lines('.a { color: red; }')],
  ['at the top of the file', lines('/* h */', '.a {}'), lines('.a {}')],
  ['a heading leaves a blank line', lines('.a {}', '/* ---- h ---- */', '.b {}'), lines('.a {}', '', '.b {}')],
  ['between two values', lines('.a { margin: 0 /* x */ auto; }'), lines('.a { margin: 0 auto; }')],
  ['between two declarations without a space', lines('.a{b:c;/* x */d:e}'), lines('.a{b:c;d:e}')],
  ['an address and a string with comment marks',
    lines('.a { background: url(http://x/*.png); content: "/* no */"; } /* y */'),
    lines('.a { background: url(http://x/*.png); content: "/* no */"; }')],
  ['a quoted address', lines(`.a { background: url( "a/*b" ) /* z */ no-repeat; }`), lines(`.a { background: url( "a/*b" ) no-repeat; }`)],
  ['an escaped quote', lines(`.a { content: "\\"/* no */"; } /* y */`), lines(`.a { content: "\\"/* no */"; }`)],
  ['an escaped comment mark', lines('.a\\/\\*b { color: red } /* q */ .c {}'), lines('.a\\/\\*b { color: red } .c {}')],
  ['a rule that only explains itself', lines('.a {/* x */}'), lines('.a {}')],
  ['a Why comment', lines('/* x */', '/* Why: Safari draws this twice. */', '.a {}'), lines('/* Why: Safari draws this twice. */', '.a {}')],
]));

test('HTML loses its comments, in its scripts and styles too', () => becomes('x.html', [
  ['on a line of its own', lines('<div>', '  <!-- x -->', '  <p>a</p>', '</div>'), lines('<div>', '  <p>a</p>', '</div>')],
  ['between two words', lines('<p>a <!-- x --> b</p>'), lines('<p>a b</p>')],
  ['inside a word', lines('<p>a<!-- x -->b</p>'), lines('<p>ab</p>')],
  ['in text that keeps its spaces', lines('<pre>a <!-- x --> b', '<!-- y -->', '</pre>'), lines('<pre>a  b', '', '</pre>')],
  ['a mark that the page builder reads', lines('<!--worca:head-->', '<b>x</b><!-- q -->'), lines('<!--worca:head-->', '<b>x</b>')],
  ['an attribute with comment marks', lines('<b title="<!-- no -->">x</b><!-- q -->'), lines('<b title="<!-- no -->">x</b>')],
  ['a text field with comment marks', lines('<textarea><!-- no --></textarea><!-- q -->'), lines('<textarea><!-- no --></textarea>')],
  ['a style',
    lines('<style>', '  /* x */', '  .a { b: "<!-- -->" } /* y */', '</style>'),
    lines('<style>', '  .a { b: "<!-- -->" }', '</style>')],
  ['a script', lines('<script>', '  // z', '  a("<!-- k -->"); // e', '</script>'), lines('<script>', '  a("<!-- k -->");', '</script>')],
  ['a script that holds data', lines('<script type="application/json">{"a": "// no"}</script><!-- q -->'), lines('<script type="application/json">{"a": "// no"}</script>')],
]));

test('a file that cannot be cleaned safely is refused', async () => {
  await isRefused('x.css', [
    ['a comment that alone parts two values', lines('.a { margin: 0/**/auto; }'), /line 1 would change/],
    ['a comment that alone parts two selectors', lines('.b {}', '.a/**/.b {}'), /line 2 would change/],
    ['a comment without an end', lines('.a { color: red } /* open'), /cannot read the stylesheet/],
  ]);
  await isRefused('x.mjs', [['code that does not parse', lines('const = 1; // x'), /Unexpected token/]]);
  await isRefused('x.html', [['a script that does not parse', lines('<script>const = 1; // x</script>'), /Unexpected token/]]);
});

test('the proof sees each way in which a file could be damaged', async () => {
  const damage = (language, before, after) => whyNotTheSame(scan(before, language), scan(after, language));
  const cases = [
    ['a line break behind return', 'js', 'return a', 'return\na', /line 1 would change at "a"/],
    ['a lost line break', 'js', 'a\n++b', 'a ++\nb', /line 2 would change/],
    ['another name', 'js', 'a();\nb();', 'a();\nc();', /line 2 would change at "b"/],
    ['a lost last statement', 'js', 'a();\nb()', 'a();', /line 2 would change at "b"/],
    ['an added statement', 'js', 'a();', 'a();\nb()', /added at the end/],
    ['a comment that should stay', 'js', '// Why: a.\nf()', '// Why: b.\nf()', /a comment that stays/],
    ['joined CSS values', 'css', '.a { margin: 0 auto }', '.a { margin: 0auto }', /line 1 would change at "0"/],
    ['joined CSS selectors', 'css', '.a .b {}', '.a.b {}', /line 1 would change at ".a"/],
    ['joined words of a page', 'html', '<p>a b</p>', '<p>ab</p>', /line 1 would change/],
    ['a changed attribute', 'html', '<p class="a">b</p>', '<p class="c">b</p>', /line 1 would change/],
  ];
  await checkRows(cases.map(([name, language, before, after, problem]) => ({
    name,
    run: () => {
      assert.match(damage(language, before, after) ?? 'nothing seen', problem);
      assert.equal(damage(language, before, before), null);
    },
  })));
  const scanned = scan('a()', 'js');
  assert.equal(whyNotTheSame(scanned, { ...scanned, trees: [{ type: 'Program', body: [] }] }), 'the syntax tree would change');
});

test('only short Why and Usage comments, licences and marks that a program reads are allowed', async () => {
  const long = `// Why: ${'word '.repeat(40)}`;
  const command = { code: 'process.argv.slice(2);' };
  const allowed = [
    ['one Why line', '// Why: the timer must not keep the process alive.'],
    ['two Why lines', '// Why: a half-written file would lose the notes,\n// so the rename comes last.'],
    ['a Why block', '/* Why: Safari draws this twice. */'],
    ['200 characters', long.trimEnd()],
    ['names that look like codes', '// Why: SHA-256 of the UTF-8 text, as S3 and IPv4 hosts want it, F5 included.'],
    ['Usage in a command', '// Usage: node tools/x.mjs FILE', command],
    ['Usage below a shebang', '#!/usr/bin/env node\n// Usage: x FILE'],
    ['a shebang', '#!/usr/bin/env node'],
    ['a licence', '/*! @license MIT */'],
    ['a licence line', '// SPDX-License-Identifier: MIT'],
  ];
  const refused = [
    ['a plain comment', '// closes the file', /only "Why: " and "Usage: "/],
    ['another spelling', '// why: the file is open', /only "Why: " and "Usage: "/],
    ['a label without words', '// Why:', /only "Why: " and "Usage: "/],
    ['a doc block', '/** Why: the file is open. */', /only "Why: " and "Usage: "/],
    ['a lint switch that nothing reads', '// eslint-disable-next-line no-console', /only "Why: " and "Usage: "/],
    ['three lines', '// Why: a\n// b\n// c', /longer than 2 lines/],
    ['201 characters', `${long}ab`, /longer than 200 characters/],
    ['a plan step', '// Why: step 4 needs it.', /cites/],
    ['a finding code', '// Why: see D16 for the reason.', /cites/],
    ['a section', '// Why: §5 asks for it.', /cites/],
    ['an issue', '// Why: #1064 broke it.', /cites/],
    ['a date', '// Why: broken since 2026-10-02.', /cites/],
    ['a line of a file', '// Why: app.js:40 closes it.', /cites/],
    ['Usage in a module', '// Usage: node tools/x.mjs', /not started from the command line/],
    ['three lines of Usage', '// Usage: a\n// b\n// c', /longer than 2 lines/, command],
  ];
  await checkRows([
    ...allowed.map(([name, text, place]) => ({ name, run: () => assert.equal(verdictOn(text, place), null) })),
    ...refused.map(([name, text, reason, place]) => ({ name, run: () => assert.match(verdictOn(text, place) ?? 'allowed', reason) })),
  ]);
  assert.equal(verdictOn('<!--worca:head-->', { file: 'x.html', code: '<p></p>' }), null);
  assert.match(verdictOn('<!-- worcas -->', { file: 'x.html', code: '<p></p>' }), /only "Why: "/);
});

test('one review tells the line, the words and the label of each comment', () => {
  const source = lines('a();', '', '/*', ' * one', ' * two', ' */', 'b(); // Usage: b');
  assert.deepEqual(review(source, 'x.mjs').map(({ line, text, label }) => ({ line, text, label })), [
    { line: 3, text: 'one two', label: null },
    { line: 7, text: 'Usage: b', label: 'Usage' },
  ]);
});

function put(folder, files) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, file)), { recursive: true });
    writeFileSync(join(folder, file), text);
  }
}

function repository() {
  const folder = templateRepo('comments', {
    branch: 'dev',
    user: true,
    files: { 'src/a.mjs': lines('// one', 'a();'), 'src/b.css': lines('/* two */', '.b {}'), 'docs/c.mjs': lines('// three', 'c();') },
  });
  execFileSync('git', ['update-ref', 'refs/remotes/origin/dev', 'HEAD'], { cwd: folder });
  return folder;
}

function run(folder, ...argv) {
  const printed = [];
  const say = (text) => printed.push(text);
  const code = main(argv, { folder, print: say, warn: say });
  return { code, text: printed.join('\n') };
}

const read = (folder, file) => readFileSync(join(folder, file), 'utf8');

test('the check names file, line, words and the command that repairs it, and changes nothing', () => {
  const folder = repository();
  const { code, text } = run(folder);
  assert.equal(code, 1);
  assert.match(text, /^src\/a\.mjs:1: "one" \(only "Why: "/m);
  assert.match(text, /^src\/b\.css:1: "two"/m);
  assert.doesNotMatch(text, /three/);
  assert.match(text, /^ {2}node tools\/comments\.mjs --fix src\/a\.mjs src\/b\.css$/m);
  assert.equal(read(folder, 'src/a.mjs'), lines('// one', 'a();'));
});

test('--fix --all cleans the tree, and the check is content after it', () => {
  const folder = repository();
  const fixed = run(folder, '--fix', '--all');
  assert.deepEqual(fixed, { code: 0, text: 'Deleted 2 comments in 2 files.' });
  assert.equal(read(folder, 'src/a.mjs'), lines('a();'));
  assert.equal(read(folder, 'src/b.css'), lines('.b {}'));
  assert.equal(read(folder, 'docs/c.mjs'), lines('// three', 'c();'));
  assert.deepEqual(run(folder), { code: 0, text: '2 files: no comment to delete, 0 may stay.' });
});

test('--changed takes committed, uncommitted and new files, and leaves the rest', () => {
  const folder = repository();
  put(folder, { 'src/new.mjs': lines('// four', 'd();'), 'src/b.css': lines('/* five */', '.b {}', '.c {}') });
  const found = JSON.parse(run(folder, '--changed', '--json').text);
  assert.deepEqual(found.refused.map(({ file, line, text }) => [file, line, text]).sort(), [['src/b.css', 1, 'five'], ['src/new.mjs', 1, 'four']]);
  execFileSync('git', ['add', 'src/new.mjs'], { cwd: folder });
  execFileSync('git', ['commit', '-qm', 'new'], { cwd: folder });
  assert.equal(run(folder, '--fix', '--changed').text, 'Deleted 2 comments in 2 files.');
  assert.equal(read(folder, 'src/a.mjs'), lines('// one', 'a();'));
});

test('a file that is deleted but not committed yet is passed over', () => {
  const folder = repository();
  rmSync(join(folder, 'src/a.mjs'));
  assert.equal(run(folder, '--fix', '--all').text, 'Deleted 1 comment in 1 file.');
});

test('named files are read from the folder in which the command runs', () => {
  const folder = repository();
  assert.equal(run(join(folder, 'src'), '--fix', 'a.mjs').text, 'Deleted 1 comment in 1 file.');
  assert.equal(read(folder, 'src/a.mjs'), lines('a();'));
  assert.equal(read(folder, 'src/b.css'), lines('/* two */', '.b {}'));
});

test('--fix says which Why comment it had to delete', () => {
  const folder = repository();
  put(folder, { 'src/a.mjs': lines('// Why: #1064 broke it.', 'a();') });
  assert.match(run(folder, '--fix', 'src/a.mjs').text, /write it again.*\nsrc\/a\.mjs:1: "Why: #1064 broke it\." \(cites/);
});

test('a file that cannot be cleaned stays as it is, the others are cleaned, and the command fails', () => {
  const folder = repository();
  const glued = lines('/* two */', '.b { margin: 0/**/auto; }');
  const latin = Buffer.from([0x2f, 0x2f, 0x20, 0xe9, 0x0a]);
  put(folder, { 'src/b.css': glued, 'src/latin.mjs': latin });
  const { code, text } = run(folder, '--fix', '--changed');
  assert.equal(code, 1);
  assert.match(text, /nothing was changed there:\nsrc\/b\.css: line 2 would change.*\nsrc\/latin\.mjs: /);
  assert.equal(read(folder, 'src/b.css'), glued);
  assert.deepEqual(readFileSync(join(folder, 'src/latin.mjs')), latin);
  assert.equal(run(folder, '--fix', 'src/a.mjs').code, 0);
});

test('a wrong call explains itself and touches nothing', async () => {
  const folder = repository();
  const calls = [
    [['--fix'], /--fix needs files, --changed or --all/],
    [['--fix', '--all', 'src/a.mjs'], /name files, or give one of/],
    [['--all', '--changed'], /name files, or give one of/],
    [['--fxi'], /Unknown option/],
    [['src/none.mjs'], /src\/none\.mjs/],
  ];
  await checkRows(calls.map(([argv, message]) => ({
    name: argv.join(' '),
    run: () => {
      const { code, text } = run(folder, ...argv);
      assert.equal(code, 2);
      assert.match(text, message);
      assert.match(text, /usage: node tools\/comments\.mjs/);
    },
  })));
  assert.equal(read(folder, 'src/a.mjs'), lines('// one', 'a();'));
});
