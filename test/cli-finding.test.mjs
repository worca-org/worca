import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FINDING_STATES, SHELL_COMMANDS, findingText, noticeLine, shellNote, shellNoteOf, findingSignature, worstFinding,
  CLI_COMMANDS, findingTextFor, recoveryText, findingNote, pauseNoteOf, pauseDetailLine, chatLine,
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

const VAR_NO_FILE = f('var-no-file', { variable: 'WORCA_CLAUDE_BIN', fix: 'restart' });
const ADDRESS = { engine: 'claude', state: 'network', reason: 'address', variable: 'ANTHROPIC_BASE_URL' };

test('findingTextFor names the engine and its command', () => {
  const t = findingTextFor({ engine: 'gemini', state: 'cli', reason: 'not-executable' });
  assert.match(t.title, /^Antigravity/);
  assert.match(t.cause, /`agy`/);
  assert.equal(Object.isFrozen(CLI_COMMANDS), true);
  assert.equal(findingTextFor(null).word, 'Ready');
});

test('recoveryText: address while waiting, with and without a file, and every other case', () => {
  const waiting = recoveryText(ADDRESS, { waiting: true });
  assert.equal(waiting.fix, 'Check your VPN. Worca retries by itself when it answers.');
  assert.equal(waiting.hint, 'Wrong address? Pause, correct it, then restart Worca.');
  const file = recoveryText({ ...ADDRESS, file: '~/.claude/settings.json' }, { waiting: true });
  assert.equal(file.hint, 'Wrong address? Correct it in `~/.claude/settings.json`, then Retry.');
  const off = recoveryText(ADDRESS);
  assert.equal(off.fix, findingText(ADDRESS, OPTS).fix);
  assert.equal(off.hint, '');
  assert.equal(recoveryText(VAR_NO_FILE).fix, 'Correct the path, then restart Worca.');
});

test('pauseNoteOf round-trips findingNote for every reason', () => {
  const all = [
    { engine: 'claude', state: 'missing', reason: 'not-found' },
    VAR_NO_FILE,
    f('var-not-on-path', { variable: 'WORCA_CLAUDE_BIN' }),
    f('var-wrong-program', { variable: 'WORCA_CLAUDE_BIN' }),
    f('wrong-program'), f('not-executable'), f('node-missing'), f('other', { detail: 'boom' }),
    ADDRESS, { ...ADDRESS, file: '~/.claude/settings.json' },
    { engine: 'claude', state: 'signin', reason: 'signed-out' },
  ];
  for (const finding of all) {
    const note = pauseNoteOf(findingNote(finding));
    const t = findingTextFor(finding);
    assert.ok(note, finding.reason);
    assert.equal(note.before, t.title);
    assert.equal(note.cause, t.cause);
    assert.equal(note.fix, t.fix);
  }
});

test('pauseNoteOf reads part 2 shell notes and refuses anything Worca did not write', () => {
  const sf = { engine: 'claude', state: 'shell', reason: 'shell-file', file: '~/.zshrc', command: 'git' };
  const parts = pauseNoteOf('x\n' + shellNote(sf));
  assert.equal(parts.before, 'x');
  assert.match(parts.cause, /replaces `git`/);
  assert.equal(pauseNoteOf('claude exited with code 1'), null);
  assert.equal(pauseNoteOf('Error: a\n  at b (c.js:1)\n  at d (e.js:2)'), null);
  assert.equal(pauseNoteOf("Docker can't run\nPermission denied."), null);
  assert.equal(pauseNoteOf("Claude Code can't run\nsomething"), null);
  assert.equal(pauseNoteOf(null), null);
});

test('pauseDetailLine is one plain line for a note and the text itself otherwise', () => {
  const line = pauseDetailLine(findingNote(VAR_NO_FILE));
  assert.equal(line, "Claude Code can't run. WORCA_CLAUDE_BIN leads to a file that doesn't exist. Correct the path, then restart Worca.");
  const sf = { engine: 'claude', state: 'shell', reason: 'shell-file', file: '~/.zshrc', command: 'git' };
  assert.equal(pauseDetailLine('claude exited with code 1\n' + shellNote(sf)),
    'claude exited with code 1. ~/.zshrc replaces git with a function that fails. Fix or rename the function, then Resume.');
  assert.equal(pauseDetailLine('claude exited with code 1'), 'claude exited with code 1');
  assert.equal(pauseDetailLine(undefined), '');
});

test('chatLine is plain: no colon after the title, no backtick', () => {
  const line = chatLine(VAR_NO_FILE);
  assert.equal(line, "Claude Code can't run. WORCA_CLAUDE_BIN leads to a file that doesn't exist. Correct the path, then restart Worca.");
  assert.equal(chatLine({ engine: 'claude', state: 'missing', reason: 'not-found' }),
    "Claude Code wasn't found. claude isn't on the PATH Worca started with. Install it, or start Worca from a terminal where claude works.");
});

import { sideText, sideLine, folderNote } from '../src/shared/cli-finding.mjs';

test('other-side texts, both directions, with install commands', () => {
  const wsl = findingText({ engine: 'claude', state: 'cli', reason: 'other-side', worcaIn: 'wsl' }, OPTS);
  assert.deepEqual([wsl.word, wsl.cause, wsl.fix, wsl.commands], ["Can't run", "It's the Windows version, and Worca runs in WSL.", 'Install Claude Code inside WSL.', 'install']);
  const win = findingText({ engine: 'claude', state: 'cli', reason: 'other-side', worcaIn: 'windows' }, OPTS);
  assert.deepEqual([win.cause, win.fix], ["It's the WSL version, and Worca runs on Windows.", 'Install Claude Code on Windows.']);
  assert.equal(findingText(f('other')).commands, null);
});

test('an other-side finding survives the pause note round trip', () => {
  const note = findingNote({ engine: 'claude', state: 'cli', reason: 'other-side', worcaIn: 'wsl' });
  assert.ok(pauseNoteOf(note));
});

test('sideText: names list for 1, 2, 3, and the number only above 3', () => {
  const t = (projects, worcaIn = 'wsl') => sideText({ worcaIn, projects });
  assert.equal(t(['shop-api']).cause, 'Worca runs in WSL, where shop-api opens slower.');
  assert.equal(t(['shop-api']).fix, 'Move it to a WSL folder, such as `~/src`.');
  assert.equal(t(['a', 'b']).cause, 'Worca runs in WSL, where a and b open slower.');
  assert.equal(t(['a', 'b', 'c']).cause, 'Worca runs in WSL, where a, b and c open slower.');
  assert.equal(t(['a', 'b', 'c', 'd']).cause, 'Worca runs in WSL, where 4 projects open slower.');
  assert.equal(t(['a', 'b', 'c', 'd']).title, 'Projects are on the Windows drive');
});

test('sideText on Windows reads the other way round', () => {
  const t = sideText({ worcaIn: 'windows', projects: ['a', 'b'] });
  assert.deepEqual([t.word, t.title, t.cause, t.fix], ['In WSL', 'Projects are in WSL', 'Worca runs on Windows, where a and b open slower.', 'Move them to a Windows folder, such as `C:\\src`.']);
});

test('sideLine is plain; empty facts give an empty line', () => {
  assert.equal(sideLine({ worcaIn: 'wsl', projects: ['shop-api', 'shop-web'] }), 'Projects are on the Windows drive: Worca runs in WSL, where shop-api and shop-web open slower. Move them to a WSL folder, such as ~/src.');
  assert.equal(sideLine(null), '');
  assert.equal(sideLine({ worcaIn: 'wsl', projects: [] }), '');
});

test('folderNote for both sides, empty for unknown', () => {
  assert.equal(folderNote('windows'), 'This folder is on the Windows drive. Worca runs in WSL, where it opens slower.');
  assert.equal(folderNote('wsl'), 'This folder is in WSL. Worca runs on Windows, where it opens slower.');
  assert.equal(folderNote(undefined), '');
});

test('the Windows and WSL texts contain no link', () => {
  const link = /:\/\/|\]\(|<a|www\.|\.md|docs\//i;
  const texts = [];
  for (const worcaIn of ['wsl', 'windows']) {
    for (const projects of [['a'], ['a', 'b'], ['a', 'b', 'c', 'd']]) {
      const t = sideText({ worcaIn, projects });
      texts.push(...Object.values(t).filter((v) => typeof v === 'string'), sideLine({ worcaIn, projects }));
    }
    texts.push(folderNote(worcaIn === 'wsl' ? 'windows' : 'wsl'));
    const f = { engine: 'claude', state: 'cli', reason: 'other-side', worcaIn };
    const t = findingText(f, { label: 'Claude Code', command: 'claude', surface: 'page' });
    texts.push(...Object.values(t).filter((v) => typeof v === 'string'), noticeLine(f, { label: 'Claude Code', command: 'claude' }));
  }
  assert.ok(texts.length > 10);
  for (const t of texts) assert.doesNotMatch(t, link);
});
