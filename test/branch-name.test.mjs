// test/branch-name.test.mjs — the branch-name rules (src/shared/branch-name.mjs), and that each module that gives one
// under a name of its own gives this very function: the server's sync and worktree code, the settings, the browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import * as shared from '../src/shared/branch-name.mjs';
import * as gitSync from '../src/core/git-sync.mjs';
import * as worktree from '../src/core/worktree.mjs';
import * as chatSource from '../src/shared/chat-source-branch.mjs';
import * as pattern from '../src/shared/naming/pattern.mjs';
import * as branchSync from '../ui/public/branch-sync.mjs';

const { isSafeBranchName, sanitizeBranchName, branchWithSuffix, MAX_BRANCH_LEN } = shared;

test('isSafeBranchName: git ref rules, a plain alphabet, not a bare commit id', async () => {
  const good = ['main', 'dev', 'release/1.0', 'feat/x', 'feat/x_y-z', 'a.b-c_d', 'a'.repeat(255)];
  const bad = ['', 'plus+branch', 'with space', 'a b', 'é', 'ümlaut', '-x', '/x', 'x/', 'x.', 'x.lock', 'a/b.lock/c', 'a..b', 'a//b', '.hidden', 'a/.b',
    'x'.repeat(256), 'a'.repeat(40), '0123456789abcdef0123456789abcdef01234567', 'x~1', 'x^', 'x:y', 'x?', 'x*', 'x[', 'x\\y', null, undefined, 5];
  await checkRows([...good.map((s) => [s, true]), ...bad.map((s) => [s, false])]
    .map(([s, want]) => ({ name: JSON.stringify(s) ?? 'undefined', run: () => assert.equal(isSafeBranchName(s), want) })));
});

test('sanitizeBranchName: any text becomes a name git takes, at most 80 characters', async () => {
  assert.equal(MAX_BRANCH_LEN, 80);
  await checkRows([
    ['Fix/Café  Bug!', 'fix/caf-bug'],
    ['--a//b__c..', 'a/b__c'],
    ['x'.repeat(120), 'x'.repeat(80)],
    ['feature//x', 'feature/x'],
    [`${'a'.repeat(79)}/x`, 'a'.repeat(79)],                  // a cut on a separator drops it
    ['a/'.repeat(60), `${'a/'.repeat(39)}a`],
    [null, ''],
  ].map(([raw, want]) => ({ name: JSON.stringify(raw), run: () => assert.equal(sanitizeBranchName(raw), want) })));
});

test('branchWithSuffix: the base is cut to make room, the suffix never', async () => {
  await checkRows([
    [['nightly', '20260918'], 'nightly-20260918'],
    [['a'.repeat(75), '20261217-093015'], `${'a'.repeat(64)}-20261217-093015`],
    [[`${'a'.repeat(63)}/${'b'.repeat(20)}`, '20261217'], `${'a'.repeat(63)}/${'b'.repeat(7)}-20261217`],
    [['', 'x'], 'x'],
    [['b', ''], 'b'],
    [['!!!', 'id'], 'id'],
  ].map(([args, want]) => ({ name: JSON.stringify(args), run: () => assert.equal(branchWithSuffix(...args), want) })));
});

test('one rule under every name it has', async () => {
  await checkRows([
    ['git-sync isSafeBranchName', gitSync.isSafeBranchName, isSafeBranchName],
    ['chat-source-branch isFixedBranchName', chatSource.isFixedBranchName, isSafeBranchName],
    ['branch-sync isSyncableBranchName', branchSync.isSyncableBranchName, isSafeBranchName],
    ['worktree sanitizeBranchName', worktree.sanitizeBranchName, sanitizeBranchName],
    ['pattern sanitizeRef', pattern.sanitizeRef, sanitizeBranchName],
    ['worktree branchWithSuffix', worktree.branchWithSuffix, branchWithSuffix],
    ['pattern appendRefSuffix', pattern.appendRefSuffix, branchWithSuffix],
    ['pattern MAX_BRANCH_LEN', pattern.MAX_BRANCH_LEN, MAX_BRANCH_LEN],
  ].map(([name, got, want]) => ({ name, run: () => assert.equal(got, want) })));
});
