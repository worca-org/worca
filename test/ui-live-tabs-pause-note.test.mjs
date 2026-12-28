import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage } from './helpers/fake-host.mjs';
import { createLiveTabs } from '../ui/public/run-page/live-tabs.mjs';
import { findingNote, shellNote } from '../src/shared/cli-finding.mjs';

const page = usePage({ beforeEach, afterEach });
const rdStateCopy = (r, step) => {
  page.body('<div id="screen"></div>');
  const { deps } = page.deps({ runDetailState: { screen: page.document.getElementById('screen') }, rdOpenRun: () => null, hdAwayOthers: () => [] });
  return createLiveTabs({ deps }).rdStateCopy(r, step);
};

const CLI = { engine: 'claude', state: 'cli', reason: 'var-no-file', variable: 'WORCA_CLAUDE_BIN', fix: 'restart' };
const SHELL = { engine: 'claude', state: 'shell', reason: 'shell-file', file: '~/.zshrc', command: 'git' };
const paused = (pauseReason, pauseDetail) => ({ status: 'paused', pauseReason, pauseDetail });

test('an error pause with a shell note says one fix, the line only', () => {
  const line = rdStateCopy(paused('error', `claude exited with code 1\n${shellNote(SHELL)}`), 'Build');
  assert.equal(line, 'Paused after an error: claude exited with code 1. The worktree and progress are kept.');
  assert.doesNotMatch(line, /Fix the cause/);
});

test('a recoverable pause with a CLI note does not promise it clears', () => {
  const line = rdStateCopy(paused('recoverable', findingNote(CLI)), 'Build');
  assert.equal(line, "Paused: Claude Code can't run. The worktree and progress are kept.");
  assert.doesNotMatch(line, /Once it clears/);
});

test('a plain detail keeps today\'s text', () => {
  assert.equal(rdStateCopy(paused('error', 'claude exited with code 1'), 'Build'),
    'Paused after an error: claude exited with code 1. Fix the cause, then Resume. The worktree and progress are kept.');
});
