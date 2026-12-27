#!/usr/bin/env node
// Usage: npm test [-- [--concurrency N] [--test-name-pattern P] [test/NAME.test.mjs ...]]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { delimiter, join, relative, resolve } from 'node:path';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FILE_LIMIT_S = 300;
const RUN_LIMIT_MIN = 30;
const LONGEST_TEMP = 60;
const PRIVATE = /^(WORCA_|CLAUDE|ANTHROPIC_|OPENAI_|GIT_|GH_|GITHUB_|AZURE_|AWS_|SSH_|XDG_|NODE_)|(TOKEN|SECRET|PASSWORD|_KEY|_PAT)$/i;
// Why: without the first line a file's last results can get lost; the second ends a file that ignores its time limit.
const IN_EACH_FILE = `data:text/javascript,process.stdout._handle?.setBlocking?.(true);
setTimeout(() => process.kill(process.pid, 'SIGKILL'), ${(FILE_LIMIT_S + 5) * 1000}).unref()`;

const { values: flags, positionals: named } = parseArgs({ allowPositionals: true,
  options: { concurrency: { type: 'string' }, 'test-name-pattern': { type: 'string' } } });
const workers = Number(flags.concurrency || process.env.WORCA_TEST_CONCURRENCY) || Math.max(1, availableParallelism() - 1);
const files = named.length ? named.map((f) => resolve(f))
  : readdirSync(join(ROOT, 'test')).filter((f) => f.endsWith('.test.mjs')).map((f) => join(ROOT, 'test', f));
// Why: the product refuses a test's settings write inside the real ~/.worca-cc, where a run of Worca has its temp folder.
const unfit = tmpdir().length > LONGEST_TEMP || /(^|\/)\.worca-cc\//.test(`${tmpdir()}/`);
const world = mkdtempSync(join(process.platform !== 'win32' && unfit ? '/tmp' : tmpdir(), 'worca-test-'));
const claudeLog = join(world, 'real-claude.log');

const processes = () => {
  try {
    return execFileSync('ps', ['axeww', '-o', 'pid=,ppid=,pgid=,command='], { encoding: 'utf8', maxBuffer: 2 ** 28, stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n').map((line) => { const [pid, parent, group] = line.trim().split(/ +/, 3).map(Number); return { pid, parent, group, line }; });
  } catch { return []; }
};
const before = processes();
const older = new Set(before.map((p) => p.pid));
const group = before.find((p) => p.pid === process.pid)?.group;
const isLeftover = (p) => !older.has(p.pid) && (p.line.includes(world) || (p.parent === 1 && p.group === group));
const stop = new AbortController();
process.on('exit', () => {
  stop.abort();
  for (const p of processes().filter(isLeftover)) try { process.kill(p.pid, 'SIGKILL'); } catch {}
  try { rmSync(world, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch (e) { console.error(e.message); }
});
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) process.on(signal, () => process.exit(code));

for (const name of Object.keys(process.env)) if (PRIVATE.test(name)) delete process.env[name];
for (const dir of ['home', 'tmp']) mkdirSync(join(world, dir));
Object.assign(process.env, { HOME: join(world, 'home'), USERPROFILE: join(world, 'home'), WORCA_HOME: join(world, 'worca-home'),
  TMPDIR: join(world, 'tmp'), TEMP: join(world, 'tmp'), TMP: join(world, 'tmp'), GIT_CONFIG_NOSYSTEM: '1', WORCA_GIT: '1',
  WORCA_NO_REAL_CLAUDE_LOG: claudeLog, NODE_OPTIONS: '--disable-warning=ExperimentalWarning',
  PATH: join(ROOT, 'test', 'helpers', 'no-real-claude') + delimiter + process.env.PATH });

const began = Date.now();
const failures = [];
const complete = new Set();
let total = {};
let ran = 0;
const isFile = ({ name, file }) => resolve(name) === file;
const at = (file) => relative(ROOT, file).replaceAll('\\', '/');
const stream = run({ files, concurrency: workers, timeout: FILE_LIMIT_S * 1000, forceExit: true, signal: stop.signal,
  execArgv: ['--import', IN_EACH_FILE], testNamePatterns: flags['test-name-pattern'] });
stream.on('test:pass', (ev) => { if (!isFile(ev)) ran += 1; });
stream.on('test:fail', (ev) => {
  if (ev.todo || ev.details.error?.failureType === 'subtestsFailed') return;
  failures.push(isFile(ev) ? `${at(ev.file)}  the file itself failed` : `${at(ev.file)}:${ev.line}  ${ev.name}`);
});
stream.on('test:summary', (ev) => { if (ev.file) complete.add(ev.file); else total = ev; });

function finish() {
  for (const file of files) if (!complete.has(file) && !failures.some((f) => f.startsWith(at(file)))) failures.push(`${at(file)}  did not finish: some of its tests may not have run`);
  if (existsSync(claudeLog)) failures.push(`a test started the real claude (use claude: { mock: true }, WORCA_MOCK=1 or WORCA_CLAUDE_BIN):\n${readFileSync(claudeLog, 'utf8')}`);
  if (!ran && !failures.length) failures.push('no test ran');
  if (!total.success && !failures.length) failures.push('Node calls the run failed and names no test');
  console.log(`\n${failures.length ? `Failed:\n- ${failures.join('\n- ')}\n\nFAILED` : 'PASSED'}: ${files.length} files in ${Math.round((Date.now() - began) / 1000)} s`);
  process.exitCode = failures.length ? 1 : 0;
}
stream.compose(spec).on('end', finish).pipe(process.stdout, { end: false });
setTimeout(() => { console.error(`The run passed its ${RUN_LIMIT_MIN} min.`); finish(); process.exit(); }, RUN_LIMIT_MIN * 60_000).unref();
