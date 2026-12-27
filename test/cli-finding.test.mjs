import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FINDING_STATES, SHELL_COMMANDS, findingText, noticeLine, shellNote, shellNoteOf, findingSignature, worstFinding,
} from '../src/shared/cli-finding.mjs';

const OPTS = { label: 'Claude Code', command: 'claude' };
const f = (reason, extra = {}) => ({ engine: 'claude', state: 'cli', reason, ...extra });

test('states and shell commands are fixed lists', () => {
  assert.deepEqual([...FINDING_STATES], ['missing', 'cli', 'signin', 'network', 'shell']);
  assert.deepEqual([...SHELL_COMMANDS], ['git', 'node', 'npm', 'gh']);
  assert.throws(() => SHELL_COMMANDS.push('rm'));
});

test('every reason row: word, tone, restart and commands', () => {
  const rows = [
    [{ engine: 'claude', state: 'missing', reason: 'not-found' }, 'Not found', 'fail', false, 'install'],
    [f('var-no-file', { variable: 'WORCA_CLAUDE_BIN', fix: 'restart' }), "Can't run", 'fail', true, null],
    [f('var-not-on-path', { variable: 'WORCA_CLAUDE_BIN', fix: 'restart' }), "Can't run", 'fail', true, null],
    [f('var-wrong-program', { variable: 'WORCA_CLAUDE_BIN', fix: 'restart' }), "Can't run", 'fail', true, null],
    [f('wrong-program', { fix: 'restart' }), "Can't run", 'fail', true, null],
    [f('not-executable'), "Can't run", 'fail', false, null],
    [f('node-missing', { fix: 'restart' }), "Can't run", 'fail', true, null],
    [f('other', { detail: 'boom' }), "Can't run", 'fail', false, null],
    [{ engine: 'claude', state: 'network', reason: 'address', variable: 'ANTHROPIC_BASE_URL' }, "Can't connect", 'fail', false, null],
    [{ engine: 'claude', state: 'signin', reason: 'signed-out' }, 'Not signed in', 'need', false, 'signin'],
    [{ engine: 'claude', state: 'shell', reason: 'shell-file', file: '~/.zshrc', command: 'git' }, 'git fails', 'need', false, null],
  ];
  for (const [finding, word, tone, restart, commands] of rows) {
    const t = findingText(finding, OPTS);
    assert.equal(t.word, word, finding.reason);
    assert.equal(t.tone, tone, finding.reason);
    assert.equal(t.restart, restart, finding.reason);
    assert.equal(t.commands, commands, finding.reason);
    assert.ok(t.title && t.cause, finding.reason);
  }
});

test('cause and fix are the issue Messages table, word for word', () => {
  const table = [
    [{ engine: 'claude', state: 'missing', reason: 'not-found' }, "`claude` isn't on the `PATH` Worca started with.", 'Install it, start it, then type `/login`.'],
    [f('var-no-file', { variable: 'WORCA_CLAUDE_BIN' }), "`WORCA_CLAUDE_BIN` leads to a file that doesn't exist.", 'Correct the path, then restart Worca.'],
    [f('var-not-on-path', { variable: 'WORCA_CLAUDE_BIN' }), "The command in `WORCA_CLAUDE_BIN` isn't on the `PATH` Worca started with.", 'Correct it, then restart Worca.'],
    [f('var-wrong-program', { variable: 'WORCA_CLAUDE_BIN' }), '`WORCA_CLAUDE_BIN` leads to another program.', 'Correct the path, then restart Worca.'],
    [f('not-executable'), "The `claude` file Worca found can't be run.", 'Check its permissions, or install Claude Code again.'],
    [f('node-missing'), "It needs Node.js, which isn't on the `PATH` Worca started with.", 'Start Worca from a terminal where `node` works.'],
    [f('other', { detail: 'boom' }), 'It stopped with "`boom`".', ''],
    [{ engine: 'claude', state: 'network', reason: 'address', variable: 'ANTHROPIC_BASE_URL' }, "The address in `ANTHROPIC_BASE_URL` didn't answer.", 'Check your VPN. Wrong address: correct it, then restart Worca.'],
    [{ engine: 'claude', state: 'network', reason: 'address', variable: 'ANTHROPIC_BASE_URL', file: '~/.claude/settings.json' }, "The address in `ANTHROPIC_BASE_URL` (set in `~/.claude/settings.json`) didn't answer.", 'Check your VPN. Wrong address: correct it in `~/.claude/settings.json`, then Retry.'],
    [{ engine: 'claude', state: 'signin', reason: 'signed-out' }, '`claude` is installed, but not signed in.', 'Start it, then type `/login`.'],
    [{ engine: 'claude', state: 'shell', reason: 'shell-file', file: '~/.zshrc', command: 'git' }, '`~/.zshrc` replaces `git` with a function that fails.', 'Fix or rename the function.'],
  ];
  for (const [finding, cause, fix] of table) {
    const t = findingText(finding, OPTS);
    assert.equal(t.cause, cause, finding.reason);
    assert.equal(t.fix, fix, finding.reason);
  }
});

test('Not found notice and terminal fix names the CLI', () => {
  const m = { engine: 'copilot', state: 'missing', reason: 'not-found' };
  const t = findingText(m, { label: 'GitHub Copilot', command: 'copilot', surface: 'notice' });
  assert.equal(t.fix, 'Install it, or start Worca from a terminal where copilot works.');
});

test('variable and file are named in backticks, never a value', () => {
  const t = findingText(f('var-no-file', { variable: 'WORCA_CLAUDE_BIN', fix: 'restart' }), OPTS);
  assert.match(t.cause, /`WORCA_CLAUDE_BIN`/);
  const a = findingText({ engine: 'claude', state: 'network', reason: 'address', variable: 'ANTHROPIC_BASE_URL', file: '~/.claude/settings.json' }, OPTS);
  assert.match(a.cause, /`ANTHROPIC_BASE_URL`/);
  assert.match(a.cause + a.fix, /`~\/\.claude\/settings\.json`/);
});

test('Not found: page fix differs from notice and terminal fix; dialog hint', () => {
  const m = { engine: 'claude', state: 'missing', reason: 'not-found' };
  const page = findingText(m, OPTS);
  const notice = findingText(m, { ...OPTS, surface: 'notice' });
  const term = findingText(m, { ...OPTS, surface: 'terminal' });
  assert.equal(notice.fix, 'Install it, or start Worca from a terminal where claude works.');
  assert.equal(term.fix, notice.fix);
  assert.notEqual(page.fix, notice.fix);
  assert.match(page.hint, /Start Worca from a terminal where `claude` works\.$/);
});

test('an unknown reason never throws', () => {
  const t = findingText({ engine: 'claude', state: 'cli', reason: 'from-the-future' }, OPTS);
  assert.equal(t.word, "Can't run");
  assert.equal(t.cause, 'It stopped.');
  assert.equal(t.fix, '');
  assert.equal(findingText(null, OPTS).word, 'Ready');
  assert.equal(findingText(null, OPTS).tone, 'ok');
});

test('noticeLine has no backticks and starts with the title', () => {
  const t = findingText(f('var-no-file', { variable: 'WORCA_CLAUDE_BIN', fix: 'restart' }), OPTS);
  const line = noticeLine(f('var-no-file', { variable: 'WORCA_CLAUDE_BIN', fix: 'restart' }), OPTS);
  assert.ok(!line.includes('`'));
  assert.ok(line.startsWith(t.title + ': '));
  assert.ok(line.includes('WORCA_CLAUDE_BIN'));
});

test('shellNote round-trips through shellNoteOf', () => {
  const s = { engine: 'claude', state: 'shell', reason: 'shell-file', file: '~/.zshrc', command: 'git' };
  const note = shellNote(s);
  assert.match(note, /Fix or rename the function, then Resume\.$/);
  const parsed = shellNoteOf(`Exit 1\n${note}`);
  assert.equal(parsed.before, 'Exit 1');
  assert.equal(`${parsed.cause}\n${parsed.fix}`, note);
  assert.equal(shellNoteOf('plain error'), null);
  assert.equal(shellNoteOf(''), null);
});

test('findingSignature and worstFinding', () => {
  assert.equal(findingSignature(f('var-no-file', { variable: 'WORCA_CLAUDE_BIN' })), 'claude:var-no-file:WORCA_CLAUDE_BIN');
  assert.equal(findingSignature({ engine: 'claude', state: 'missing', reason: 'not-found' }), 'claude:not-found:');
  assert.equal(findingSignature(null), '');
  const rows = [
    { name: 'codex', finding: { engine: 'codex', state: 'missing', reason: 'not-found' } },
    { name: 'copilot', finding: { engine: 'copilot', state: 'cli', reason: 'other' } },
    { name: 'claude', finding: { engine: 'claude', state: 'signin', reason: 'signed-out' } },
    { name: 'goose', finding: null },
  ];
  assert.equal(worstFinding(rows, {}).name, 'copilot');
  assert.equal(worstFinding(rows.slice(0, 1), {}).name, 'codex');
  assert.equal(worstFinding([rows[2], rows[3]], {}), null);
  const two = [rows[1], { name: 'qwen', finding: { engine: 'qwen', state: 'cli', reason: 'other' } }];
  assert.equal(worstFinding(two, { runEngine: 'qwen' }).name, 'qwen');
  assert.equal(worstFinding(two, { chatEngine: 'qwen', runEngine: 'x' }).name, 'qwen');
});
