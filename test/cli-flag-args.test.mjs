// test/cli-flag-args.test.mjs — the flag parser the CLI's subcommands share (src/cli/args.mjs). Each caller keeps its own
// words and exit code through `onError`; those are pinned in the callers' own tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { flagArgs, splitInline } from '../src/cli/args.mjs';
import { cmdExecEnv } from '../src/cli/exec-env.mjs';

const SPEC = { value: ['--name', '--dir'], bool: ['--yes', '-h'], repeat: ['--param'] };

/** The parse, plus every error it reported, for a caller that goes on after an error. */
function parse(argv, spec = SPEC) {
  const errors = [];
  const args = flagArgs(argv, spec, (e) => errors.push(e));
  return { args, errors };
}

test('value flags take both forms, the last one wins, and positionals keep their order', () => {
  const rows = [
    ['--k v', ['--name', 'x'], { _: [], name: 'x' }],
    ['--k=v', ['--name=x'], { _: [], name: 'x' }],
    ['only the first = splits', ['--name=a=b'], { _: [], name: 'a=b' }],
    ['an empty value after = is a value', ['--name='], { _: [], name: '' }],
    ['last one wins, whatever the form', ['--name', 'a', '--name=b', '--name', 'c'], { _: [], name: 'c' }],
    ['a value that starts with a dash', ['--name', '--yes'], { _: [], name: '--yes' }],
    ['the same after =', ['--name=-1'], { _: [], name: '-1' }],
    ['positionals in order around flags', ['one', '--name', 'x', 'two', '--yes', 'a=b'], { _: ['one', 'two', 'a=b'], name: 'x', yes: true }],
    ['a lone dash is a positional (stdin)', ['-', '--yes'], { _: ['-'], yes: true }],
    ['a repeat flag keeps every occurrence', ['--param', 'a=1', '--param=b=2'], { _: [], param: ['a=1', 'b=2'] }],
    ['nothing at all', [], { _: [] }],
  ];
  for (const [name, argv, want] of rows) assert.deepEqual(parse(argv), { args: want, errors: [] }, name);
});

test('the two errors name the flag without its value; a caller that goes on keeps the rest', () => {
  assert.deepEqual(parse(['--nope', 'one', '--nah=1', '-x']), {
    args: { _: ['one'] },
    errors: [
      { kind: 'unknown', flag: '--nope', word: '--nope' },
      { kind: 'unknown', flag: '--nah', word: '--nah=1' },
      { kind: 'unknown', flag: '-x', word: '-x' },
    ],
  });
  const { args, errors } = parse(['one', '--name']);
  assert.deepEqual(errors, [{ kind: 'missing', flag: '--name', word: '--name' }]);
  assert.deepEqual(args._, ['one']);
  assert.ok('name' in args && args.name === undefined, 'the flag was given: a caller can tell it from one that was not');
  assert.deepEqual(parse(['--param']).errors, [{ kind: 'missing', flag: '--param', word: '--param' }]);
});

test('a switch with a value after = is reported and stays off; only a caller that answers true turns it on', () => {
  for (const word of ['--yes=false', '--yes=no', '--yes=0', '--yes=', '--yes=true']) {
    assert.deepEqual(parse(['one', word, 'two']), {
      args: { _: ['one', 'two'] },
      errors: [{ kind: 'inline', flag: '--yes', word }],
    }, word);
    assert.deepEqual(flagArgs([word], SPEC, () => true), { _: [], yes: true }, word);
  }
  assert.deepEqual(parse(['--yes', '--yes=false']).args, { _: [], yes: true }, 'the switch given on its own still counts');
  assert.throws(() => flagArgs(['--yes=false'], SPEC, ({ word }) => { throw new Error(`no ${word}`); }), /^Error: no --yes=false$/);
});

test('strict: the next flag is never taken as a value, and it still counts itself', () => {
  const strict = { ...SPEC, strict: true };
  assert.deepEqual(parse(['--name', '--yes'], strict), { args: { _: [], name: undefined, yes: true }, errors: [{ kind: 'missing', flag: '--name', word: '--name' }] });
  assert.deepEqual(parse(['--name=--yes', '--dir', '-1', '--param', 'a'], strict), { args: { _: [], name: '--yes', dir: '-1', param: ['a'] }, errors: [] });
});

test('splitInline parts --k=v of the named flags only, and nothing after a bare --', () => {
  assert.deepEqual(splitInline(['up', '--dir=/a=b', '--dirt=x', '--json=1', '--tag=', '--', '--dir=/c'], ['--dir', '--tag']),
    ['up', '--dir', '/a=b', '--dirt=x', '--json=1', '--tag', '', '--', '--dir=/c']);
  assert.deepEqual(splitInline(['--dir', 'x'], ['--dir']), ['--dir', 'x']);
});

test('an onError that throws ends the parse', () => {
  assert.throws(() => flagArgs(['--nope', '--name'], SPEC, ({ kind, flag }) => { throw new Error(`${kind} ${flag}`); }), /^Error: unknown --nope$/);
});

// The words and exit codes of `worca exec-env` are pinned in test/cli-exec-env.test.mjs; these are the forms beside them.
test('worca exec-env takes --k=v and still passes over a single-dash word', async () => {
  const run = async (argv) => {
    const fails = [];
    const code = await cmdExecEnv(argv, { out: () => {}, fail: (m) => fails.push(m) });
    return { code, fails };
  };
  assert.deepEqual(await run(['spec', '--project=x', '--set=f.json', '--clear']), { code: 2, fails: ['--set and --clear exclude each other'] });
  assert.deepEqual(await run(['list', '-x', 'word']), { code: 0, fails: [] });
});
