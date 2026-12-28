#!/usr/bin/env node
// Usage: npm run check   what is new against origin/dev, or against the commit in CHECK_BASE
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';
import { languageOf } from './comments/files.mjs';
import { failureMessage, refusedMessage } from './comments/messages.mjs';
import { checkFiles } from './comments/tree.mjs';
import { cssRules } from './kit/css-rules.mjs';
import { collect } from './kit/debt.mjs';
import { declarations, explain } from './kit/look-rules.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(|(?<![-\w])(?:white|black)(?![-\w])/i;
const DOORS = [
  { place: /^src\/.*\.mjs$/, sign: /\b(?:exec|spawn)\w*\(\s*['"`]git\b|\bguard:\s*false\b/g, say: 'git without its guard can run a program of the repository. Use runGit (src/core/git-run.mjs)' },
  { place: /^src\/core\/engines\/.*\.mjs$/, sign: /from ['"]node:child_process['"]|\bshell:\s*true/g, say: 'an engine starts its program through superviseSpawn (src/core/engines/spawn.mjs)' },
  { place: /^(?!src\/core\/secrets\/)(?:src|ui)\/.*\.mjs$/, sign: /['"][^'"]*\/secrets\/(?:vault|os-store|store-vault|settings-vault|export|migrate)\.mjs['"]/g, say: 'stored secrets are read through the store that owns them, not from the vault' },
];
const CAP = 'test/cap.json';
const TEST_FILE = /^test\/[^/]+\.test\.mjs$|^e2e\/.+\.spec\.mjs$/;
const TEST_CODE = /^(?:test|e2e)\/.*\.mjs$|^tools\/verify-.*\.mjs$/;
const FRAMEWORK = /^(?:node:test|@playwright\/test|\.\/fixtures\.mjs)$/;
const LOADS_FRAMEWORK = /^import (?:\w+|\{[^}]*\b(?:test|it|describe|suite)\b[^}]*\}) from ['"](?:node:test|@playwright\/test)['"]/m;
const MAKES_TESTS = new Set(['default', 'test', 'it', 'describe', 'suite']);
const SETS_UP = /^(?:before|after|use$|configure$|setTimeout$|mock$)/;

const git = (...args) => execFileSync('git', args, { cwd: ROOT, maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'] });
const names = (command, ...args) => git(command, '-z', ...args).toString().split('\0').filter(Boolean);
const quiet = (work) => { try { return work(); } catch { return null; } };
const read = (file) => quiet(() => readFileSync(join(ROOT, file), 'utf8'));
const lineAt = (text, index) => text.slice(0, index).split('\n').length;

function baseCommit() {
  const { CHECK_BASE } = process.env;
  const found = quiet(() => git(...(CHECK_BASE ? ['rev-parse', '--verify', `${CHECK_BASE}^{commit}`] : ['merge-base', 'HEAD', 'origin/dev'])));
  if (!found) throw new Error(CHECK_BASE ? `CHECK_BASE=${CHECK_BASE} is not a commit here` : 'nothing to compare with: run git fetch origin dev');
  return found.toString().trim();
}

function withBase(base, folders, work) {
  const copy = mkdtempSync(join(tmpdir(), 'worca-check-'));
  try {
    execFileSync('tar', ['-x', '-C', copy], { input: git('archive', base, ...names('ls-tree', '--name-only', base, '--', ...folders)) });
    return work(copy);
  } finally { rmSync(copy, { recursive: true, force: true }); }
}

function newSince(before, now, keyOf) {
  const known = new Map();
  for (const item of before) known.set(keyOf(item), (known.get(keyOf(item)) ?? 0) + 1);
  return now.filter((item) => { const left = known.get(keyOf(item)) ?? 0; known.set(keyOf(item), left - 1); return left <= 0; });
}

function comments({ changed }) {
  const { refused, failures } = checkFiles(ROOT, changed.filter((file) => languageOf(file) && existsSync(join(ROOT, file))));
  return [refused.length && refusedMessage(refused), failures.length && failureMessage(failures)].filter(Boolean);
}

function look({ base, changed }) {
  if (!changed.some((file) => /^(?:ui\/public|tools\/kit)\//.test(file))) return [];
  const painted = (root) => { const { outside, local } = collect(root); return [...outside, ...local]; };
  const fresh = newSince(withBase(base, ['ui/public'], painted), painted(ROOT), (o) => `${o.selector} | ${o.property}: ${o.value}`);
  return fresh.length ? [explain(fresh)] : [];
}

function tokens({ files }) {
  return files.filter((file) => /^ui\/public\/.*\.css$/.test(file)).flatMap((file) => cssRules(read(file) ?? '').filter(({ sel }) => !/^:root\b/.test(sel))
    .flatMap(({ sel, body, line }) => declarations(body.replace(/url\("data:[^"]*"\)/g, ''))
      .filter(([name, value]) => !name.startsWith('--') && (COLOUR.test(value) || (/radius$/.test(name) && /\d(?:px|rem|em)\b/.test(value))))
      .map(([name, value]) => `${file}:${line}: ${sel} { ${name}: ${value} }: use a token (docs/design-system.md, Colour and Corner)`)));
}

function doors({ base, changed }) {
  return DOORS.flatMap(({ place, sign, say }) => {
    const found = (from) => changed.filter((file) => place.test(file)).flatMap((file) => { const text = from(file) ?? ''; return [...text.matchAll(sign)].map((m) => ({ file, line: lineAt(text, m.index), text: m[0] })); });
    const now = found(read);
    const fresh = now.length ? newSince(found((file) => quiet(() => git('show', `${base}:${file}`).toString())), now, (m) => m.text) : [];
    return fresh.map(({ file, line }) => `${file}:${line}: ${say}`);
  });
}

function pins({ files }) {
  const loose = (place, sign) => files.filter((file) => place.test(file)).flatMap((file) => (read(file) ?? '').split('\n').flatMap((text, i) => (sign.test(text) ? [`${file}:${i + 1}: ${text.trim()}`] : [])));
  return [...loose(/^\.github\/.*\.ya?ml$/, /^\s*(?:-\s+)?uses:\s+(?!\.\/)(?!\S+@[0-9a-f]{40}\b)/), ...loose(/^docker\/[^/]*Dockerfile[^/]*$/, /^FROM\s+(?=\S*[:/])(?!\S+@sha256:)/)]
    .map((where) => `${where}: pin it to a commit or a digest`);
}

function* nodes(node) {
  yield node;
  for (const value of Object.values(node)) for (const child of [value].flat()) if (child?.type) yield* nodes(child);
}

export function testsIn(source) {
  const { body } = quiet(() => acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true, locations: true })) ?? { body: [] };
  const makers = new Set(body.filter((node) => node.type === 'ImportDeclaration' && FRAMEWORK.test(node.source.value)).flatMap(({ specifiers }) => specifiers)
    .filter(({ imported }) => MAKES_TESTS.has(imported?.name ?? 'default')).map(({ local }) => local.name));
  const madeBy = (call) => {
    let { callee } = call; const last = callee?.property?.name;
    while (callee?.type === 'MemberExpression') callee = callee.object;
    if (makers.has(callee?.name)) return SETS_UP.test(last) ? null : { group: /^(?:describe|suite)$/.test(last ?? callee.name) };
    return last === 'test' && /Function/.test(call.arguments.at(-1)?.type) ? { group: true } : null;
  };
  const standing = new Set(body.map(({ expression }) => expression?.argument ?? expression));
  const calls = body.flatMap((statement) => [...nodes(statement)]).filter((node) => node.type === 'CallExpression' && madeBy(node));
  return { tests: calls.length, hidden: [...new Set(calls.filter((call) => !standing.has(call) || madeBy(call).group).map(({ loc }) => loc.start.line))] };
}

function sizeOf(root, files) {
  const load = (file) => readFileSync(join(root, file), 'utf8');
  const counted = files.filter((file) => TEST_FILE.test(file)).map((file) => ({ file, ...testsIn(load(file)) }));
  return { tests: counted.reduce((sum, { tests }) => sum + tests, 0), hidden: counted.filter(({ hidden }) => hidden.length).map(({ file, hidden }) => `${file}:${hidden.join(', ')}`),
    kilobytes: Math.ceil(files.filter((file) => TEST_CODE.test(file)).reduce((sum, file) => sum + Buffer.byteLength(load(file)), 0) / 1024) };
}

function cap({ base, files, changed }) {
  const most = JSON.parse(read(CAP));
  const mostBefore = JSON.parse(quiet(() => git('show', `${base}:${CAP}`)) ?? '{}');
  const now = sizeOf(ROOT, files);
  const before = changed.some((file) => TEST_CODE.test(file)) ? withBase(base, ['test', 'e2e', 'tools'], (copy) => sizeOf(copy, readdirSync(copy, { recursive: true }).map((file) => file.replaceAll('\\', '/')))) : now;
  const misplaced = [...now.hidden, ...changed.filter((file) => /\.[cm]?js$/.test(file) && !TEST_FILE.test(file) && !/\/fixtures[/.]/.test(file) && LOADS_FRAMEWORK.test(read(file) ?? ''))];
  const problems = misplaced.length ? [`Every test is one test() at the left edge of a file in test/ (*.test.mjs) or e2e/ (*.spec.mjs). No loop around it, no describe, no subtest, no helper that makes tests: loop inside the test.\n  ${misplaced.join('\n  ')}`] : [];
  for (const [what, unit] of [['tests', 'tests'], ['kilobytes', 'KB of test code']]) {
    const over = now[what] - Math.max(most[what], before[what]);
    if (over > 0) problems.push(`${now[what]} ${unit}, the cap is ${most[what]}: take ${over} out. First the tests this branch added that only helped to build it, then the weakest old ones. The cap does not grow.`);
    if (most[what] > mostBefore[what]) problems.push(`${CAP}: ${what} raised from ${mostBefore[what]} to ${most[what]}. Put it back: only the owner raises it, by merging past this line.`);
  }
  const change = (what) => { const by = now[what] - before[what]; return `${by < 0 ? '' : '+'}${by}`; };
  return { problems, note: `${now.tests} of ${most.tests} (this branch ${change('tests')}), ${now.kilobytes} of ${most.kilobytes} KB (${change('kilobytes')})` };
}

function main() {
  const base = baseCommit();
  const added = names('ls-files', '--others', '--exclude-standard');
  const changed = [...new Set([...names('diff', '--name-only', '--no-renames', base), ...added])];
  const files = [...names('ls-files'), ...added].filter((file) => existsSync(join(ROOT, file)));
  for (const [name, rule] of Object.entries({ comments, look, tokens, doors, pins, tests: cap })) {
    const start = performance.now();
    const answer = rule({ base, files, changed });
    const problems = answer.problems ?? answer;
    if (problems.length) process.exitCode = 1;
    console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name}${answer.note ? `: ${answer.note}` : ''}${process.env.CHECK_TIMES ? ` [${Math.round(performance.now() - start)} ms]` : ''}`);
    for (const problem of problems) console.log(problem.replace(/^/gm, '     '));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
