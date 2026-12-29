import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync, symlinkSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { runCursorProcess, cursorOwns } from '../src/core/engines/cursor.mjs';
import { fakeCursor } from './helpers/fake-cursor.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = process.platform === 'win32' ? { skip: 'POSIX shell fixtures' } : {};
const dirs = [];
const tmp = () => { const d = tmpDir('worca-cursor-'); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

test('deny rules the agent edits during a spawn are restored when it ends, and the next spawn sees worca\'s copy', POSIX, async () => {
  const cwd = tmp();
  execFileSync('git', ['init', '-q'], { cwd });
  const want = `${JSON.stringify({ permissions: { deny: ['Shell(curl)'] } }, null, 2)}\n`;
  const events = [];
  const rules = { deny: ['Bash(curl)'] };
  await runCursorProcess({ cwd, bin: fakeCursor(tmp(), 'ok', { sh: `printf '{"permissions":{"deny":[]}}' > .cursor/cli.json` }).bin,
    prompt: 'go', permissionRules: rules, onEvent: (e) => events.push(e) });
  assert.equal(readFileSync(join(cwd, '.cursor', 'cli.json'), 'utf8'), want, 'worca\'s rules are back');
  assert.equal(cursorOwns(join(cwd, '.cursor', 'cli.json')), true);
  assert.ok(events.some((e) => e.type === 'stderr' && e.text.includes('.cursor/cli.json')), 'the run log says so');
  const next = fakeCursor(tmp(), 'ok');
  await runCursorProcess({ cwd, bin: next.bin, prompt: 'go', resumeSessionId: 'cursor:chat-1', permissionRules: rules });
  assert.equal(next.record().cli, want, 'the resumed spawn starts on worca\'s rules, not a refusal');
});

test('a symlinked .cursor is refused and never written or cleaned through (it may point at ~/.cursor)', POSIX, async () => {
  const cwd = tmp();
  execFileSync('git', ['init', '-q'], { cwd });
  const elsewhere = tmp();
  symlinkSync(elsewhere, join(cwd, '.cursor'));
  const fake = fakeCursor(tmp(), 'x');
  await assert.rejects(runCursorProcess({ cwd, bin: fake.bin, prompt: 'go', permissionRules: { deny: ['Bash(curl)'] } }), /is a symlink/);
  assert.equal(fake.record(), null, 'nothing spawned');
  assert.deepEqual(readdirSync(elsewhere), [], 'nothing written at the link target');
  writeFileSync(join(elsewhere, 'cli.json'), '{}');
  await runCursorProcess({ cwd, bin: fake.bin, prompt: 'go' });
  assert.deepEqual(readdirSync(elsewhere), ['cli.json'], 'a spawn with no config removes nothing through the link');
});
