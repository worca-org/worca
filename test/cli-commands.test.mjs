// test/cli-commands.test.mjs — the CLI's dispatch table (src/cli/commands.mjs): every subcommand has a row, each row says
// how `main` gets the process ready for it, and a row's `load` gives the function that runs it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { checkRows } from './helpers/rows.mjs';
import { COMMANDS, SUBCOMMANDS, CLI_PRIME_COMMANDS, HELP } from '../src/cli/commands.mjs';

useTempHome(after);

const names = [...COMMANDS.keys()];
/** The commands whose row says `value` for this trait, sorted. */
const having = (trait, value) => names.filter((n) => COMMANDS.get(n)[trait] === value).sort();

test('every subcommand has a row, and a row is a subcommand, help or the bare run', () => {
  assert.equal(SUBCOMMANDS.length, 33);
  assert.equal(new Set(SUBCOMMANDS).size, SUBCOMMANDS.length, 'a name is listed once');
  assert.deepEqual([...names].sort(), ['', 'help', ...SUBCOMMANDS].sort());
});

test('what main gets ready for a command: the exceptions are these, every other command has the usual start', () => {
  assert.deepEqual(having('primesVault', true), ['', 'container', 'models', 'proxy', 'resume']);
  assert.deepEqual([...CLI_PRIME_COMMANDS].sort(), having('primesVault', true));
  assert.deepEqual(having('egress', false), ['proxy', 'setup', 'ui']);
  assert.deepEqual(having('git', false), ['help', 'ui']);
  assert.deepEqual(having('flush', true), ['script', 'sessions']);
  assert.deepEqual(having('standalone', true), ['egress']);
  for (const [name, row] of COMMANDS) {
    assert.deepEqual(Object.keys(row).sort(), ['egress', 'flush', 'git', 'load', 'primesVault', 'standalone'], name || 'the bare run');
    for (const [trait, v] of Object.entries(row)) if (trait !== 'load') assert.equal(typeof v, 'boolean', `${name}.${trait}`);
  }
});

// Loading a command also proves that none of them imports worca-cc.mjs: that module runs `main`, which ends the process.
test('a row loads the function that runs its command; the rest are the ones main hands in', async () => {
  assert.deepEqual(having('load', null), ['add', 'doctor', 'flags', 'list', 'readiness', 'remove', 'resume', 'ui']);
  const loaded = {};
  for (const [name, { load }] of COMMANDS) if (load) loaded[name] = await load();
  for (const [name, run] of Object.entries(loaded)) assert.equal(typeof run, 'function', name || 'the bare run');
  // Two names for one function would send a command to its neighbour.
  assert.equal(new Set(Object.values(loaded)).size, Object.keys(loaded).length);
});

test('a loaded command is the one its name says', async (t) => {
  const written = [];
  const first = (text) => text.slice(0, text.indexOf('\n'));
  // The test runner reports over the same stdout, in Buffers: only text is the command's.
  const real = process.stdout.write.bind(process.stdout);
  const say = async (name) => {
    written.length = 0;
    const m = t.mock.method(process.stdout, 'write', (s, ...rest) => (typeof s === 'string' ? written.push(s) > 0 : real(s, ...rest)));
    const io = { out: (s) => written.push(`${s}\n`), c: (_k, s) => s, fail: (msg) => { throw new Error(msg); } };
    try { assert.equal(await (await COMMANDS.get(name).load())(['help'], io), 0, name); } finally { m.mock.restore(); }
    return written.join('');
  };
  assert.equal(await say('help'), HELP);
  // Not here: `config` has no help, `broker help` starts one, `egress` answers for its own process.
  const NO_HELP = ['', 'help', 'config', 'broker', 'egress'];
  for (const name of names.filter((n) => COMMANDS.get(n).load && !NO_HELP.includes(n))) {
    assert.match(first(await say(name)), new RegExp(`\\bworca ${name}(?![\\w-])`), name);
  }
});

// The rows above are data; this is what `main` does with them, seen from outside: with a mode nobody knows, a command
// that starts the policy proxy says so on stderr; a fake git writes down each call; and the settings file, which others
// may read here, becomes owner-only in every command but `egress`, which reads no settings.
test('main gets the process ready as the row says', { skip: process.platform === 'win32' && 'a fake git and file modes: POSIX only' }, async () => {
  const cli = fileURLToPath(new URL('../src/cli/worca-cc.mjs', import.meta.url));
  const bin = tmpDir('worca-cli-traits-bin-');
  writeFileSync(join(bin, 'git'), '#!/bin/sh\necho "$*" >> "$GIT_CALLS"\n[ "$1" = "--version" ] && { echo "git version 2.99.0"; exit 0; }\nexit 128\n');
  chmodSync(join(bin, 'git'), 0o755);
  const seen = async (argv) => {
    const home = tmpDir('worca-cli-traits-home-');
    const settings = join(home, '.worca-cc', 'settings.json');
    mkdirSync(join(home, '.worca-cc'));
    writeFileSync(settings, '{}');
    chmodSync(settings, 0o644);
    const calls = join(home, 'git-calls');
    const env = { ...process.env, HOME: home, USERPROFILE: home, WORCA_HOME: home, PATH: `${bin}${delimiter}${process.env.PATH}`, GIT_CALLS: calls,
      WORCA_TEST_ALLOW_HOME_FALLBACK: '1', WORCA_EGRESS_MODE: 'nope' };
    delete env.WORCA_GIT;
    const r = await new Promise((res) => {
      const child = execFile(process.execPath, [cli, ...argv], { env, timeout: 60_000 }, (e, stdout, stderr) => res({ code: e ? e.code : 0, stdout, stderr }));
      child.stdin.end();
    });
    return { code: r.code, egress: r.stderr.includes('worca: outbound network policy: '), git: existsSync(calls) && readFileSync(calls, 'utf8').startsWith('--version\n'),
      settings: (statSync(settings).mode & 0o777) === 0o600, said: (r.stdout + r.stderr) };
  };
  const rows = [   // [argv, exit code, the policy proxy, git, the settings, a word of its answer]
    [['script', 'help'], 0, true, true, true, 'worca script'],
    [['help'], 0, true, false, true, HELP],
    [['setup', 'help'], 0, false, true, true, 'worca setup'],
    [['proxy', 'help'], 0, false, true, true, 'worca proxy'],
    [['ui', 'nope'], 2, false, false, true, 'unknown ui command "nope"'],
    [['--ui', 'nope'], 2, true, false, true, 'unknown ui command "nope"'],
    [['nope', '--ui'], 2, true, false, true, 'unknown ui command "nope"'],
    [['script', 'help', '--ui'], 0, true, false, true, 'worca script'],
    [['egress', 'nope'], 2, false, false, false, 'usage: worca egress'],
    [['reusme'], 2, true, true, true, 'did you mean "resume"?'],
  ];
  await checkRows(rows.map(([argv, code, egress, git, settings, word]) => ({ name: `worca ${argv.join(' ')}`, run: async () => {
    const got = await seen(argv);
    assert.deepEqual([got.code, got.egress, got.git, got.settings], [code, egress, git, settings], got.said.slice(0, 400));
    assert.ok(got.said.includes(word), got.said.slice(0, 400));
  } })));
});
