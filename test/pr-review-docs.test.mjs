import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { validateFixConfig } from '../src/core/pr-conflict.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('docs: the fix-conflicts command is documented', () => {
  assert.ok(read('docs/pr-review.md').includes('/worca fix conflicts'));
  assert.ok(read('docs/git-automations.md').includes('fixConflicts'));
});

test('docs: the feature page exists and is in the docs index', () => {
  assert.ok(existsSync(new URL('../docs/pr-review.md', import.meta.url)));
  assert.ok(read('docs/README.md').includes('](pr-review.md)'));
});

test("docs: no person's name or home path in the feature page", () => {
  const page = read('docs/pr-review.md');
  assert.doesNotMatch(page, /\/Users\/|\/home\//);
  assert.doesNotMatch(page, /@[A-Za-z0-9-]+/);
});

test('docs: the read scope is documented: the set to run a review with, in the feature page, the plugin README, the guardrails page and the proof', () => {
  const page = read('docs/pr-review.md');
  assert.ok(page.includes('--guardrails confined'));
  assert.ok(page.includes('confineReads'));
  assert.ok(page.includes('guardrailsId'));
  assert.ok(read('plugins/pr-review/README.md').includes('--guardrails confined'));
  const guardrails = read('docs/guardrails.md');
  assert.ok(guardrails.includes('confineReads') && guardrails.includes('**Confined**'));
  assert.ok(read('docs/cli.md').includes('confined'));
  const proof = read('docs/pr-review-proof.md');
  assert.ok(proof.includes('tools/read-scope-probe.mjs') && proof.includes('Point 8.3'));
  assert.doesNotMatch(proof, /\/Users\/|\/home\//);
});

test('docs: the settings-free mode is documented with its limits', () => {
  const page = read('docs/pr-review.md');
  assert.ok(page.includes('--no-checkout-settings'));
  assert.ok(page.includes('noCheckoutSettings'));
  assert.ok(page.includes('pr-review-proof.md'));
  assert.ok(read('docs/cli.md').includes('--no-checkout-settings'));
  assert.ok(page.includes('checkout'));
});

test('docs: request changes and the verdict fields are documented', () => {
  const page = read('docs/pr-review.md');
  for (const s of ['request_changes', 'score', 'Waiting for author', 'names a workflow']) assert.ok(page.includes(s), s);
  const auto = read('docs/git-automations.md');
  assert.ok(!auto.includes('never requests changes'));
  assert.ok(auto.includes('request_changes') || auto.includes('requests changes only'));
});

test('docs: worca pr post is documented with its options and exit codes', () => {
  const cli = read('docs/cli.md');
  for (const s of ['worca pr post', '--verdict', '--dry-run']) assert.ok(cli.includes(s), s);
  const exitCodes = cli.slice(cli.indexOf('## Exit codes'));
  assert.ok(exitCodes.includes('worca pr post'));
  const page = read('docs/pr-review.md');
  assert.ok(page.includes('worca pr post') && page.includes('--dry-run'));
});

test('docs: no page names the former flag or calls PR review a Labs feature', () => {
  for (const f of readdirSync(new URL('../docs/', import.meta.url)).filter((n) => n.endsWith('.md'))) {
    const text = read(`docs/${f}`);
    assert.doesNotMatch(text, /\bprReview\b/, f);
    for (const l of text.split('\n')) if (/Labs/.test(l)) assert.doesNotMatch(l, /PR review|pr post/i, `${f}: ${l}`);
  }
});

test('docs: the plugin, its gate and the criteria files are documented', () => {
  const page = read('docs/pr-review.md');
  for (const s of ['wfp_pr-review_default', 'prReviewGate', '.worca/pr-review', 'gate.json', 'areas.json', 'tripwires.json']) {
    assert.ok(page.includes(s), s);
  }
  assert.ok(read('docs/plugins.md').includes('pr-review'));
});

test('docs: answers to the review are documented', () => {
  const page = read('docs/pr-review.md');
  for (const s of ['wfp_pr-review_reply', 'replyWorkflowId', 'reply.md', 'closeThreads']) assert.ok(page.includes(s), s);
  const auto = read('docs/git-automations.md');
  for (const s of ['pull_request_review_comment', 'replyWorkflowId']) assert.ok(auto.includes(s), s);
  assert.ok(read('plugins/pr-review/README.md').includes('prReviewReply'));
});

test('docs: CI review is documented', () => {
  const page = read('docs/pr-review.md');
  for (const s of ['Reviewing in CI (GitHub Actions)', 'PR_REVIEW_IMAGE', 'PR_REVIEW_PLUGIN_REF', 'PR_REVIEW_ANTHROPIC_API_KEY', 'spend limit', 'neutral', 'pull_request_target']) assert.ok(page.includes(s), s);
  assert.ok(read('CONTRIBUTING.md').includes('| `pr-review.yml` |'));
  assert.ok(read('docs/git-automations.md').includes('pr-review.md#reviewing-in-ci-github-actions'));
  assert.doesNotMatch(read('plugins/pr-review/README.md'), /@[A-Za-z0-9-]+/);
});

test('docs: browser evidence is documented', () => {
  const page = read('docs/pr-review.md');
  for (const s of ['Browser evidence (CI)', 'evidence.json', 'PR_REVIEW_CHECKS_OUT', 'PR_REVIEW_BASE_URL', 'CHROME_BIN', 'pr-review-evidence', 'untrusted', 'PR_REVIEW_CRITERIA_DIR']) {
    assert.ok(page.includes(s), s);
  }
  const readme = read('plugins/pr-review/README.md');
  assert.ok(readme.includes('ci/evidence/') && readme.includes('#browser-evidence-ci'));
});

test('docs: the reviewers and the challenge are documented', () => {
  const page = read('docs/pr-review.md');
  for (const s of ['prReviewSecurity', 'prReviewCore', 'prReviewTests', 'prReviewDesign', 'prReviewChallenge',
    'promptHints', 'extraInputs', "never run the PR's code", 'dropped']) {
    assert.ok(page.includes(s), s);
  }
  assert.ok(read('plugins/pr-review/README.md').includes('prReviewChallenge'));
});

test('docs: assemble, the score and the template are documented', () => {
  const page = read('docs/pr-review.md');
  for (const s of ['prReviewAssemble', 'score.json', 'comment.md', 'requestChanges', 'minSeverity', '{{areas}}', 'Use as template', 'pr-issues-cycle', 'pr-review:issue']) {
    assert.ok(page.includes(s), s);
  }
  assert.doesNotMatch(page, /is not part of the plugin yet/);
  assert.ok(read('plugins/pr-review/README.md').includes('prReviewAssemble'));
});

test('docs: the measurement harness is documented', () => {
  const page = read('docs/pr-review.md');
  for (const s of ['Measuring before release', 'measure.mjs', '--dry-run', 'bar.json', 'judgements.json', 'real-prs.json', 'maxCostPerReviewUsd', '--from']) {
    assert.ok(page.includes(s), s);
  }
  const readme = read('plugins/pr-review/README.md');
  assert.ok(readme.includes('measure/') && readme.includes('#measuring-before-release'));
});

test('docs: CI start, comments-only and the plugin repository are documented', () => {
  const page = read('docs/pr-review.md');
  for (const s of ['PR_REVIEW_START', 'PR_REVIEW_COMMENT_ONLY', '`label`', '`all`', '--repo', 'default branch']) assert.ok(page.includes(s), s);
  const events = page.slice(page.indexOf('### Events'), page.indexOf('### Settings'));
  assert.match(events, /opened/);
  assert.match(events, /`all`/);
  const ends = page.slice(page.indexOf('### How the run ends'), page.indexOf('### Making the check required'));
  assert.ok(ends.split('\n').some((l) => l.startsWith('|') && l.includes('PR_REVIEW_COMMENT_ONLY')));
});

const between = (page, from, to) => page.slice(page.indexOf(from), page.indexOf(to, page.indexOf(from)));

test("docs: posting as the project's own app is documented", () => {
  const page = read('docs/pr-review.md');
  const guide = between(page, '### Post as your own app', '### Replies');
  for (const needle of ['Webhook', 'Pull requests', 'Checks', 'read and write', 'Only on this account', 'PR_REVIEW_APP_ID', 'PR_REVIEW_APP_PRIVATE_KEY', 'Client ID', 'Review not posted: the reviewer app could not sign in', 're-run', 'required', 'new key']) {
    assert.ok(guide.includes(needle), needle);
  }
  const lines = page.split('\n');
  assert.ok(lines.some((l) => l.startsWith('| `PR_REVIEW_APP_ID` | ')));
  const key = lines.findIndex((l) => l.startsWith('| `PR_REVIEW_APP_PRIVATE_KEY` | '));
  assert.ok(key > -1 && key < lines.indexOf('### Cost'));
  assert.ok(between(page, '### How the run ends', '### Making the check required').split('\n').some((l) => l.startsWith('| ') && l.includes('Review not posted: the reviewer app could not sign in')));
  assert.ok(read('CONTRIBUTING.md').includes('PR_REVIEW_APP_ID'));
});

test('docs: the evidence and comment sections match the code', async () => {
  const { TEMPLATE_PLACEHOLDERS } = await import('../plugins/pr-review/assemble/template.mjs');
  const page = read('docs/pr-review.md');
  const uses = between(page, '### How the review uses it', '### Copied gates');
  for (const who of ['core reviewer', 'design reviewer', 'challenge']) assert.ok(uses.includes(who), who);
  assert.doesNotMatch(uses, /penalt/);
  assert.ok(uses.includes('Security and tests see only the summary'));
  assert.ok(uses.includes('no results passed or failed, the line is left out'));
  const table = between(page, '### The comment template', '### Params');
  for (const name of TEMPLATE_PLACEHOLDERS) assert.ok(table.split('\n').some((l) => l.startsWith('|') && l.includes(`\`{{${name}}}\``)), name);
  assert.ok(page.split('\n').some((l) => l.startsWith('| `evidence` | ')));
  assert.ok(!page.includes('Browser evidence is CI-only, so these reviews run without it'));
});

test("docs: the review rule's Default and its set on the ready-made review", () => {
  const page = read('docs/pr-review.md');
  assert.ok(page.includes('replyWorkflowId: "wf_default"'));
  assert.ok(page.includes('Strict set'));
  const automations = read('docs/git-automations.md');
  assert.ok(automations.includes('`wf_default`'));
  assert.ok(automations.includes('Strict'));
});

test('docs: the monthly review budget is in Settings, Cost and How the run ends', () => {
  const page = read('docs/pr-review.md');
  assert.ok(page.includes('| `PR_REVIEW_MONTHLY_BUDGET_USD` | not set |'));
  assert.ok(page.includes('`pr-review-cost-N`') && page.includes('cost not known'));
  assert.ok(page.includes('| Monthly budget reached | neutral | Monthly review budget reached |'));
  assert.ok(page.includes('| Budget setting not a valid amount | neutral |'));
  assert.ok(page.includes('| Budget list unreadable | neutral | Monthly review budget could not be checked |'));
  assert.ok(read('docs/git-automations.md').includes('**Monthly review budget:**'));
});

test('docs: Re-run failed jobs does not check the budget again, adding the label does', () => {
  assert.ok(read('docs/pr-review.md').includes('"Re-run failed jobs" does not check the budget again; adding the trigger label does.'));
});

test('docs: a blank line comes before How the run ends', () => {
  assert.ok(read('docs/pr-review.md').includes('\n\n### How the run ends'));
});

test('docs: PATCH limits resets an omitted limit to its default and removes the monthly review budget', () => {
  const sentence = 'A PATCH of limits replaces them: a limit left out, null or empty goes back to its default, and the monthly review budget, which has none, is removed.';
  const page = read('docs/git-automations.md');
  assert.ok(page.split(sentence).length - 1 >= 2);
});

test('docs: the budget paragraph names the attempt window, the partial re-run, the exceptions and the recorded cost rule', () => {
  const page = read('docs/pr-review.md');
  assert.ok(page.includes("was created while that attempt's Review job ran (between its start and its end)"));
  assert.ok(page.includes('An attempt whose Review job was not run again (a partial re-run lists it with its first start) counts once.'));
  assert.ok(page.includes('unless its Review job was skipped, the budget held it back, or it comes from a fork'));
  assert.ok(page.includes('a review the gate skipped records 0'));
});

test('docs: runs in progress holding the budget are described', () => {
  const page = read('docs/git-automations.md');
  assert.ok(page.includes('When runs in progress hold the budget, the reason says what is spent, what is held for running reviews and the limit, and the review starts when a review ends.'));
  assert.ok(page.includes('heldUsd, running'));
});

test('docs: the test map is documented', async () => {
  const page = read('docs/pr-review.md');
  const { UNSTABLE, ON_BASE, NOT_COMPARED, NEW_IN_PR } = await import('../plugins/pr-review/ci/evidence/repeat.mjs');
  const flat = page.replace(/\s+/g, ' ');
  for (const s of ['The test map', 'checks', 'PR_REVIEW_COMPARE_URL', 'No check covers', 'notCovered', UNSTABLE.trim(), ON_BASE.trim(), NOT_COMPARED.trim(), NEW_IN_PR.trim(), 'no-pass', 'not proof against a hostile one', 'new in this pull request:', '12 map checks', '180 s']) {
    assert.ok(flat.includes(s), s);
  }
  assert.ok(page.includes('`evidence.json`') && /criteria files[\s\S]*test map/i.test(page.slice(page.indexOf('### The criteria files'), page.indexOf('## Reviewers and the challenge'))));
});

test('docs: one review per head, the size note and the conflict parts are documented', () => {
  assert.ok(read('docs/pr-review.md').includes('moved on'));
  assert.ok(read('docs/pr-review.md').includes('more points are not shown'));
  assert.ok(read('docs/pr-review.md').includes('On Azure DevOps'));
  assert.ok(read('docs/pr-review.md').includes('completed or abandoned'));
  assert.ok(!read('docs/cli.md').includes('worca pr conflict'));
  const guide = read('docs/git-automations.md');
  for (const word of ['ci/conflict.mjs', 'fixTestsFile', 'fix.json', 'empty home', 'GIT_CONFIG_NOSYSTEM', 'GIT_TERMINAL_PROMPT', 'reach what this user can reach', 'people you trust', '--base HEAD^2', 'the GitHub way', 'small gap']) assert.ok(guide.includes(word), word);
  assert.ok(!guide.includes('--tests-into'));
  assert.ok(!guide.includes('with network'));
  const fix = JSON.parse(read('.worca/pr-review/fix.json'));
  assert.equal(validateFixConfig(fix).ok, true);
  assert.ok(fix.test.includes('--base HEAD^1') && fix.test.includes('--base HEAD^2'));
});

test('docs: the image and the plugin move together', () => {
  assert.ok(read('docs/pr-review.md').includes('Move `PR_REVIEW_IMAGE` and `PR_REVIEW_PLUGIN_REF` together'));
});

test('docs: replies from GitHub are documented and the old sentences are gone', () => {
  const page = read('docs/pr-review.md');
  assert.ok(page.includes('### Replies from GitHub'));
  assert.ok(page.indexOf('### Replies from GitHub') > page.indexOf('### Post as your own app'));
  for (const needle of ['pr-review-reply-signal.yml', 'pr-review-reply.yml', 'PR_REVIEW_REPLIES', 'GitHub sends no signal while the pull request conflicts']) assert.ok(page.includes(needle), needle);
  assert.ok(!page.includes('The CI trigger does not answer comments.'));
  assert.ok(!page.includes('Replies are not available in CI yet.'));
  assert.ok(read('plugins/pr-review/README.md').includes('reply-decide.mjs'));
});

test('docs: the budget tally and the rate-limit row are described', () => {
  const page = read('docs/pr-review.md');
  assert.ok(page.includes('`pr-review-budget-tally`'));
  assert.ok(page.includes('| GitHub API rate limit reached | neutral | GitHub API rate limit reached |'));
});

test('docs: fix conflicts from GitHub is documented and linked', () => {
  const page = read('docs/pr-review.md');
  const at = page.indexOf('### Fix conflicts from GitHub');
  assert.ok(at > 0);
  const section = page.slice(at);
  for (const word of ['PR_REVIEW_FIX_CONFLICTS', 'fix.json', 'Approve and run', 'never merges', 'Confined']) assert.ok(section.includes(word), word);
  assert.ok(page.includes('(#fix-conflicts-from-github)'));
  assert.ok(read('docs/git-automations.md').includes('pr-review.md#fix-conflicts-from-github'));
});
