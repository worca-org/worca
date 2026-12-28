import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { budgetCheck, parseHeld } from '../plugins/pr-review/ci/budget.mjs';
import YAML from 'yaml';

const wf = YAML.parse(readFileSync('.github/workflows/pr-review.yml', 'utf8'));
const review = wf.jobs.review;
const post = wf.jobs.post;
const evidence = wf.jobs.evidence;
const budget = wf.jobs.budget;
const run = (s) => String(s.run || '');
const stepNamed = (job, re) => job.steps.find((s) => re.test(s.name || ''));
const reviewStep = () => stepNamed(review, /^Review\b/);
const guardOf = (job) => job.steps.find((s) => /PR_REVIEW_IMAGE/.test(run(s)) && /sha256/.test(run(s)));

test('workflow: starts on pull_request_target (opened, ready_for_review, labeled) only', () => {
  assert.deepEqual(Object.keys(wf.on), ['pull_request_target']);
  for (const k of ['pull_request', 'push', 'synchronize', 'merge_group']) assert.ok(!(k in wf.on), k);
  assert.deepEqual(wf.on.pull_request_target.types, ['opened', 'ready_for_review', 'labeled']);
});

const GROUP_RE = /\$\{\{ \((.*)\) && 'review' \|\| github\.run_id \}\}/s;
const startCondition = () => wf.concurrency.group.match(GROUP_RE)[1];

function evalExpr(text, ctx) {
  const js = text
    .replace(/\.labels\.\*\.name/g, '.labels.map((l) => l.name)')
    .replace(/contains\(/g, 'contains(');
  const contains = (a, b) => a.includes(b);
  return new Function('github', 'vars', 'contains', `return (${js});`)(ctx.github, ctx.vars, contains);
}

function ctxOf({ action, label = 'worca-review', draft = false, labels = [], vars = {}, event_name = 'pull_request_target' }) {
  return {
    github: { event_name, run_id: 42, event: { action, label: { name: label }, pull_request: { draft, labels: labels.map((name) => ({ name })) } } },
    vars: { PR_REVIEW_IMAGE: 'img', PR_REVIEW_LABEL: '', PR_REVIEW_START: '', ...vars },
  };
}
const starts = (o) => evalExpr(startCondition(), ctxOf(o));
const groupOf = (o) => {
  const c = ctxOf(o);
  const expr = wf.concurrency.group.replace(/\$\{\{ (.*?) \}\}/gs, (_, e) => `\${${e.replace(/github\.event\.pull_request\.number/, '7')}}`);
  const js = expr.replace(/\.labels\.\*\.name/g, '.labels.map((l) => l.name)');
  return new Function('github', 'vars', 'contains', `return \`${js}\`;`)(c.github, c.vars, (a, b) => a.includes(b));
};

test('workflow: one start condition in the concurrency group and every job', () => {
  const cond = startCondition();
  for (const job of [budget, evidence, review, post]) assert.ok(job.if.includes(cond), job.name);
  const sameRepo = /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/;
  assert.match(budget.if, sameRepo);
  assert.match(evidence.if, sameRepo);
  assert.match(review.if, sameRepo);
  assert.doesNotMatch(post.if, sameRepo);
  assert.ok(review.if.startsWith('${{ !cancelled() && '));
  assert.ok(post.if.startsWith('${{ !cancelled() && '));
});

test('workflow: label mode (unset, label, any other value) starts on the label only', () => {
  for (const START of ['', 'label', 'bogus']) {
    const v = { PR_REVIEW_START: START };
    assert.equal(starts({ action: 'opened', vars: v }), false);
    assert.equal(starts({ action: 'opened', labels: ['worca-review'], vars: v }), false);
    assert.equal(starts({ action: 'labeled', vars: v }), true);
    assert.equal(starts({ action: 'labeled', label: 'other', vars: v }), false);
    assert.equal(starts({ action: 'labeled', draft: true, vars: v }), false);
    assert.equal(starts({ action: 'ready_for_review', labels: ['worca-review'], vars: v }), true);
    assert.equal(starts({ action: 'ready_for_review', labels: ['x'], vars: v }), false);
    assert.equal(starts({ action: 'synchronize', vars: v }), false);
    assert.equal(starts({ action: 'labeled', vars: { ...v, PR_REVIEW_IMAGE: '' } }), false);
    assert.equal(starts({ action: 'labeled', label: 'ai-review', vars: { ...v, PR_REVIEW_LABEL: 'ai-review' } }), true);
    assert.equal(starts({ action: 'labeled', label: 'worca-review', vars: { ...v, PR_REVIEW_LABEL: 'ai-review' } }), false);
  }
});

test('workflow: a PR opened with the label starts one review', () => {
  const n = [starts({ action: 'opened', labels: ['worca-review'] }), starts({ action: 'labeled', labels: ['worca-review'] })].filter(Boolean).length;
  assert.equal(n, 1);
});

test('workflow: all starts as today', () => {
  const v = { PR_REVIEW_START: 'all' };
  assert.equal(starts({ action: 'opened', vars: v }), true);
  assert.equal(starts({ action: 'ready_for_review', vars: v }), true);
  assert.equal(starts({ action: 'labeled', vars: v }), true);
  assert.equal(starts({ action: 'labeled', label: 'other', vars: v }), false);
  assert.equal(starts({ action: 'opened', draft: true, vars: v }), false);
});

test('workflow: a newer trigger cancels the older review; other events never do', () => {
  assert.equal(wf.concurrency['cancel-in-progress'], true);
  assert.equal(groupOf({ action: 'labeled' }), 'pr-review-7-review');
  assert.equal(groupOf({ action: 'opened', vars: { PR_REVIEW_START: 'all' } }), 'pr-review-7-review');
  assert.equal(groupOf({ action: 'opened' }), 'pr-review-7-42');
  assert.equal(groupOf({ action: 'labeled', label: 'other' }), 'pr-review-7-42');
  assert.equal(groupOf({ action: 'synchronize' }), 'pr-review-7-42');
});

test('workflow: top-level permissions are empty; Review reads, Post writes pull requests and checks only', () => {
  assert.deepEqual(wf.permissions, {});
  assert.deepEqual(review.permissions, { contents: 'read' });
  assert.deepEqual(post.permissions, { contents: 'read', 'pull-requests': 'write', checks: 'write' });
});

test('workflow: Review is same-repository only', () => {
  assert.match(review.if, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
});

test('workflow: the model key reaches only the Review job\'s review step, and the write token only Post', () => {
  const all = [...review.steps, ...post.steps].map((s) => ({ s, text: JSON.stringify(s) }));
  const withKey = all.filter((x) => x.text.includes('secrets.PR_REVIEW_ANTHROPIC_API_KEY'));
  assert.equal(withKey.length, 1);
  assert.equal(withKey[0].s, reviewStep());
  for (const s of review.steps) assert.doesNotMatch(JSON.stringify(s), /github\.token|GITHUB_TOKEN/);
  assert.doesNotMatch(JSON.stringify(review.env || {}), /github\.token|secrets\./);
  assertPostSecretsAreTheApp();
});

test('workflow: Post never checks out the PR', () => {
  for (const s of post.steps.filter((x) => /actions\/checkout/.test(x.uses || ''))) {
    assert.doesNotMatch(s.with.ref || '', /head\.sha|head\.ref/);
    assert.match(s.with.ref, /vars\.PR_REVIEW_PLUGIN_REF/);
  }
});

test('workflow: the PR checkout keeps no credentials and fetches the base', () => {
  const co = review.steps.find((s) => /actions\/checkout/.test(s.uses || '') && s.with.path === 'pr');
  assert.equal(co.with['persist-credentials'], false);
  assert.equal(co.with['fetch-depth'], 0);
  assert.match(co.with.ref, /github\.event\.pull_request\.head\.sha/);
});

test('workflow: pins are guarded: image by digest, plugin by full SHA', () => {
  const digest = 'a'.repeat(64);
  for (const job of [review, post]) {
    const text = run(guardOf(job));
    const pick = (label) => {
      const m = text.match(new RegExp(`${label}[^\\n]*?'(\\^[^']+\\$)'`)) || text.match(new RegExp(`'(\\^[^']*${label === 'IMAGE' ? 'ghcr' : '0-9a-f\\]\\{40'}[^']*\\$)'`));
      return m && new RegExp(m[1]);
    };
    const image = pick('IMAGE');
    const ref = pick('REF');
    assert.ok(image.test(`ghcr.io/worca-org/worca@sha256:${digest}`));
    assert.ok(!image.test('ghcr.io/worca-org/worca:1.23.0'));
    assert.ok(ref.test('a'.repeat(40)));
    assert.ok(!ref.test('dev'));
    assert.ok(!ref.test('abc1234'));
    assert.ok(!ref.test(''));
  }
  assert.equal(post.env.PR_REVIEW_PLUGIN_REF, '${{ vars.PR_REVIEW_PLUGIN_REF }}');
});

test('workflow: the review is headless, settings-free, flag-free and behind the egress proxy', () => {
  const s = reviewStep();
  assert.match(run(s), /--no-human --yes --no-checkout-settings --guardrails confined/, 'settings-free, and reads held to the run folders');
  assert.match(run(s), /--workflow "\$PR_REVIEW_WORKFLOW"/);
  assert.equal(s.env.WORCA_FLAGS, undefined);
  assert.doesNotMatch(readFileSync('.github/workflows/pr-review.yml', 'utf8'), /WORCA_FLAGS/);
  assert.equal(s.env.WORCA_EGRESS_MODE, 'allow');
  assert.ok(s.env.WORCA_EGRESS_ALLOW);
  assert.match(run(stepNamed(review, /^Install/)), /config set pipeline-cost-limit/);
});

test('workflow: no expression is expanded inside a run script', () => {
  for (const job of [budget, review, post]) {
    for (const s of job.steps) assert.doesNotMatch(run(s), /\$\{\{/, s.name);
  }
});

test('workflow: the evidence hook exists', () => {
  assert.match(run(reviewStep()), /pr-review-evidence:\/work\/evidence:ro/);
});

test('workflow: a broken Post publishes a neutral check', () => {
  const s = post.steps.find((x) => /^failure\(\)/.test(x.if ?? ''));
  assert.match(run(s), /conclusion=neutral/);
  assert.match(run(s), /name='PR review'/);
});

test('workflow: the fallback keeps an earlier failed check: it runs the script or reads the check-runs, and passes the login', () => {
  const s = post.steps.find((x) => /^failure\(\)/.test(x.if ?? ''));
  assert.equal(s.name, 'Publish a neutral check when posting broke');
  assert.match(run(s), /post-check\.mjs/);
  assert.match(run(s), /--neutral true .*--login "\$PR_REVIEW_LOGIN"/);
  assert.match(run(s), /commits\/\$HEAD_SHA\/check-runs/);
  assert.ok(s.env.PR_REVIEW_LOGIN);
});

test('workflow: the Post step mounts the job summary', () => {
  assert.match(run(stepNamed(post, /^Post the check run/)), /GITHUB_STEP_SUMMARY:\/work\/summary\.md/);
});

const KEY = 'PR_REVIEW_APP_PRIVATE_KEY';
const appCheck = () => post.steps.find((s) => s.id === 'app');
const appToken = () => post.steps.find((s) => s.id === 'app-token');
const postStep = () => stepNamed(post, /^Post the check run/);

function assertPostSecretsAreTheApp() {
  const refs = post.steps.flatMap((s) => (JSON.stringify(s).match(/secrets\.[A-Z_]+/g) || []).map((m) => [s, m]));
  assert.deepEqual(refs.map(([, m]) => m), [`secrets.${KEY}`, `secrets.${KEY}`]);
  assert.equal(appCheck().env.PR_REVIEW_APP_KEY_SET, `\${{ secrets.${KEY} != '' }}`);
  assert.equal(appToken().with['private-key'], `\${{ secrets.${KEY} }}`);
  assert.doesNotMatch(JSON.stringify(post), /PR_REVIEW_ANTHROPIC_API_KEY/);
}

const checkouts = (job) => job.steps.filter((s) => /actions\/checkout/.test(s.uses || ''));

test('workflow: evidence: no secrets, a read token and no persisted credentials', () => {
  assert.ok(evidence);
  assert.deepEqual(evidence.permissions, { contents: 'read' });
  assert.doesNotMatch(JSON.stringify(evidence), /secrets\.|github\.token|GITHUB_TOKEN/);
  assert.ok(checkouts(evidence).length >= 2);
  for (const s of checkouts(evidence)) assert.equal(s.with['persist-credentials'], false);
  assert.match(evidence.if, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
  assert.match(evidence.if, /vars\.PR_REVIEW_IMAGE != ''/);
  assert.equal(evidence.name, 'Evidence');
  assert.equal(evidence['timeout-minutes'], 45);
});

test('workflow: evidence: setup-node writes no cache and uses .nvmrc', () => {
  const s = evidence.steps.find((x) => /actions\/setup-node/.test(x.uses || ''));
  assert.equal(s.with['node-version-file'], '.nvmrc');
  assert.ok(!('cache' in s.with));
});

test('workflow: evidence: the plugin comes from the pinned ref, the PR into pr/', () => {
  const [plugin, pr] = [
    checkouts(evidence).find((s) => !s.with.path),
    checkouts(evidence).find((s) => s.with.path === 'pr'),
  ];
  assert.match(plugin.with.ref, /vars\.PR_REVIEW_PLUGIN_REF/);
  assert.match(plugin.with.repository, /vars\.PR_REVIEW_PLUGIN_REPO/);
  assert.match(plugin.with['sparse-checkout'], /plugins\/pr-review/);
  assert.match(plugin.with['sparse-checkout'], /\.nvmrc/);
  assert.equal(plugin.with['sparse-checkout-cone-mode'], false);
  assert.match(pr.with.ref, /github\.event\.pull_request\.head\.sha/);
  assert.equal(pr.with['fetch-depth'], 0);
  const guard = evidence.steps.find((s) => /PR_REVIEW_PLUGIN_REF/.test(run(s)) && /\[0-9a-f\]\{40\}/.test(run(s)));
  assert.ok(guard);
  assert.match(run(guard), /PR_REVIEW_CRITERIA_DIR/);
  const ev = evidence.steps.find((s) => /run-evidence\.mjs/.test(run(s)));
  assert.match(run(ev), /--checkout pr/);
  assert.ok('CHROME_BIN' in ev.env || /CHROME_BIN/.test(JSON.stringify(ev)));
});

test('workflow: evidence: the artifact is uploaded always', () => {
  const s = evidence.steps.find((x) => /actions\/upload-artifact/.test(x.uses || ''));
  assert.equal(s.if, 'always()');
  assert.equal(s.with.name, 'pr-review-evidence');
  assert.equal(s.with['retention-days'], 7);
  assert.equal(s.with['if-no-files-found'], 'ignore');
});

test('workflow: review needs evidence but runs when it is skipped or fails', () => {
  assert.deepEqual([].concat(review.needs), ['evidence', 'budget']);
  assert.match(review.if, /^\$\{\{ !cancelled\(\) && /);
  assert.match(review.if, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
});

test('workflow: review downloads the evidence and names its folder in the task text, not in the environment', () => {
  const dl = review.steps.find((s) => /actions\/download-artifact/.test(s.uses || ''));
  assert.equal(dl.with.name, 'pr-review-evidence');
  assert.equal(dl['continue-on-error'], true);
  assert.match(dl.with.path, /pr-review-evidence/);
  assert.ok(review.steps.indexOf(dl) < review.steps.indexOf(reviewStep()));
  assert.match(run(reviewStep()), /-v "\$RUNNER_TEMP\/pr-review-evidence:\/work\/evidence:ro"/);
  assert.doesNotMatch(readFileSync(new URL('../.github/workflows/pr-review.yml', import.meta.url), 'utf8'), /PR_REVIEW_EVIDENCE_DIR/);
  const task = review.steps.find((s) => s.name === 'Write the task text');
  assert.match(run(task), /review-task\.mjs .*--evidence-dir \/work\/evidence/);
});

test('workflow: Post still has no checkout and no secret', () => {
  assertPostSecretsAreTheApp();
  for (const s of checkouts(post)) assert.doesNotMatch(s.with.ref || '', /head\.sha/);
  assert.deepEqual(post.needs, ['budget', 'review']);
});

test('workflow: evidence: no expression inside a run script', () => {
  for (const s of evidence.steps) assert.doesNotMatch(run(s), /\$\{\{/, s.name);
});

test('workflow: Post passes the comment-only setting through the environment', () => {
  assert.equal(post.env.PR_REVIEW_COMMENT_ONLY, '${{ vars.PR_REVIEW_COMMENT_ONLY }}');
  const text = run(stepNamed(post, /^Post the check run/));
  assert.match(text, /-e PR_REVIEW_COMMENT_ONLY/);
  assert.ok(text.includes('--comment-only "$PR_REVIEW_COMMENT_ONLY"'));
  assert.deepEqual(post.permissions, { contents: 'read', 'pull-requests': 'write', checks: 'write' });
});

test('workflow: the plugin is installed from PR_REVIEW_PLUGIN_REPO, checked, through the environment', () => {
  assert.equal(review.env.PR_REVIEW_PLUGIN_REPO, "${{ vars.PR_REVIEW_PLUGIN_REPO || 'worca-org/worca' }}");
  const guard = guardOf(review);
  assert.equal(review.steps[0], guard);
  const line = run(guard).split('\n').find((l) => /PLUGIN_REPO/.test(l) && /grep/.test(l));
  assert.ok(line, 'guard names PR_REVIEW_PLUGIN_REPO');
  const pat = new RegExp(line.match(/'(\^[^']+\$)'/)[1]);
  for (const ok of ['worca-org/worca', 'o.r/n_a-me']) assert.ok(pat.test(ok), ok);
  for (const bad of ['', 'worca', 'a/b/c', 'a/b c', 'a/b;rm', 'https://github.com/a/b', '$(x)/y']) assert.ok(!pat.test(bad), bad);
  const install = run(stepNamed(review, /^Install/));
  assert.match(install, /-e PR_REVIEW_PLUGIN_REPO/);
  assert.match(install, /worca plugin install pr-review --repo "https:\/\/github\.com\/\$PR_REVIEW_PLUGIN_REPO" --ref "\$PR_REVIEW_PLUGIN_REF" --yes/);
  assert.doesNotMatch(install, /vars\./);
});

test('workflow: only the Post job names the app settings', () => {
  const text = JSON.stringify([evidence, review, wf.env, wf.concurrency, wf.on]);
  assert.doesNotMatch(text, /PR_REVIEW_APP_ID|PR_REVIEW_APP_PRIVATE_KEY/);
  assert.doesNotMatch(JSON.stringify(post.env), /PR_REVIEW_APP_ID|PR_REVIEW_APP_PRIVATE_KEY/);
});

test('workflow: the app token action is pinned to the timings commit, for this repository and two permissions', () => {
  const timings = YAML.parse(readFileSync('.github/workflows/refresh-test-timings.yml', 'utf8'));
  const pinned = Object.values(timings.jobs).flatMap((j) => j.steps).find((s) => /create-github-app-token/.test(s.uses || '')).uses;
  const t = appToken();
  assert.equal(t.uses, pinned);
  assert.match(t.uses, /@[0-9a-f]{40}$/);
  assert.deepEqual(Object.keys(t.with).sort(), ['client-id', 'permission-checks', 'permission-pull-requests', 'private-key']);
  const perms = Object.fromEntries(Object.entries(t.with).filter(([k]) => k.startsWith('permission-')));
  assert.deepEqual(perms, { 'permission-pull-requests': 'write', 'permission-checks': 'write' });
  assert.equal(t.with['client-id'], '${{ vars.PR_REVIEW_APP_ID }}');
  assert.equal(t.id, 'app-token');
  assert.equal(t.if, "steps.app.outputs.mode == 'app'");
  assert.ok(!('continue-on-error' in t));
});

test('workflow: the app key is in no run text but a message, and no other step\'s env', () => {
  for (const job of [evidence, review, post]) {
    for (const s of job.steps) {
      for (const line of run(s).split('\n').filter((l) => l.includes(KEY))) assert.match(line, /::error::|summary=/, s.name);
      for (const v of Object.values(s.env || {})) {
        if (new RegExp(KEY).test(String(v))) assert.match(String(v), /^\$\{\{ secrets\.PR_REVIEW_APP_PRIVATE_KEY != '' \}\}$/);
      }
    }
    for (const v of Object.values(job.env || {})) assert.doesNotMatch(String(v), new RegExp(KEY));
  }
  assert.ok(!('env' in appToken()) && !('run' in appToken()));
});

test('workflow: the app steps sit between the result download and the post, and the post runs only on success', () => {
  const i = (s) => post.steps.indexOf(s);
  assert.ok(i(appCheck()) < i(appToken()) && i(appToken()) < i(postStep()));
  assert.ok(i(stepNamed(post, /^Download the result/)) < i(appToken()));
  assert.ok(!('if' in appCheck()) && !('if' in postStep()));
});

test('workflow: a re-run of Post re-reads its settings and finds the result', () => {
  assert.deepEqual(post.needs, ['budget', 'review']);
  const dl = stepNamed(post, /^Download the result/);
  const up = review.steps.find((s) => /actions\/upload-artifact/.test(s.uses || '') && s.with.name === 'pr-review-result');
  assert.ok(!('run-id' in dl.with));
  assert.equal(up.with['retention-days'], 7);
  for (const s of post.steps) if (s !== dl && s !== postStep()) assert.doesNotMatch(JSON.stringify(s), /needs\./);
  assert.deepEqual(JSON.stringify(postStep()).match(/needs\.[\w.-]+/g), ['needs.budget.outputs.held']);
});

test('workflow: Post takes the result by the ID the Review job reports, never by name', () => {
  const up = review.steps.find((s) => /actions\/upload-artifact/.test(s.uses || '') && s.with.name === 'pr-review-result');
  const dl = stepNamed(post, /^Download the result/);
  assert.equal(up.id, 'result');
  assert.equal(up.with.overwrite, true);
  assert.deepEqual(review.outputs, { 'result-id': '${{ steps.result.outputs.artifact-id }}' });
  assert.equal(dl.with['artifact-ids'], '${{ needs.review.outputs.result-id }}');
  assert.equal(dl.if, "needs.review.outputs.result-id != ''", 'without an ID the action would download every artifact');
  for (const k of ['name', 'pattern']) assert.ok(!(k in dl.with), k);
});

const BUDGET_VAR = 'vars.PR_REVIEW_MONTHLY_BUDGET_USD';
const jobExpr = (job) => job.if.replace(/^\$\{\{ /, '').replace(/ \}\}$/, '');
function evalJob(job, { action = 'labeled', budgetVar = '', outputs = {}, repo = 'o/r', headRepo = 'o/r' } = {}) {
  const c = ctxOf({ action, vars: { PR_REVIEW_MONTHLY_BUDGET_USD: budgetVar } });
  c.github.repository = repo;
  c.github.event.pull_request.head = { repo: { full_name: headRepo } };
  const js = jobExpr(job).replace(/\.labels\.\*\.name/g, '.labels.map((l) => l.name)');
  return new Function('github', 'vars', 'contains', 'needs', 'cancelled', `return (${js});`)(c.github, c.vars, (a, b) => a.includes(b), { budget: { outputs } }, () => false);
}

test('workflow: Budget: a value of PR_REVIEW_MONTHLY_BUDGET_USD that is not an amount passes the shell step, and the job\'s own count step fails with the setting decision the Post job turns into the check', () => {
  assert.equal(budget.name, 'Budget');
  assert.deepEqual(budget.permissions, { actions: 'read', contents: 'read' });
  assert.doesNotMatch(JSON.stringify(budget), /secrets\./);
  const cos = checkouts(budget);
  assert.equal(cos.length, 1);
  assert.equal(cos[0].with.path, undefined);
  assert.match(cos[0].with.ref, /vars\.PR_REVIEW_PLUGIN_REF/);
  assert.equal(cos[0].with['persist-credentials'], false);
  assert.equal(budget.steps[0].name, 'Check the pin and settings');
  const env = { ...process.env, PR_REVIEW_PLUGIN_REF: 'a'.repeat(40), PR_REVIEW_COST_LIMIT_USD: '5', PR_REVIEW_MONTHLY_BUDGET_USD: 'abc', GITHUB_WORKFLOW_REF: 'acme/shop/.github/workflows/pr-review.yml@refs/heads/main' };
  assert.equal(spawnSync('bash', ['-e', '-c', run(budget.steps[0])], { env }).status, 0);
  assert.equal(spawnSync('bash', ['-e', '-c', run(budget.steps[0])], { env: { ...env, PR_REVIEW_PLUGIN_REF: 'main' } }).status, 1);
  const out = join(mkdtempSync(join(tmpdir(), 'wf-budget-')), 'out');
  const r = spawnSync('bash', ['-e', '-c', run(stepNamed(budget, /^Count/))], { cwd: process.cwd(), env: { ...env, GITHUB_OUTPUT: out }, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '::error::PR review: PR_REVIEW_MONTHLY_BUDGET_USD is not a valid amount. No review was started.\n');
  const text = readFileSync(out, 'utf8');
  assert.match(text, /^allowed=false\n/);
  const check = budgetCheck(parseHeld(/^held=(.*)$/m.exec(text)[1]));
  assert.deepEqual(check, { title: 'PR_REVIEW_MONTHLY_BUDGET_USD is not a valid amount', summary: 'PR_REVIEW_MONTHLY_BUDGET_USD is not a valid amount. No review was started.' });
  const count = stepNamed(budget, /^Count/);
  assert.equal(count.id, 'budget');
  assert.equal(count.env.GH_TOKEN, '${{ github.token }}');
  assert.equal(run(count).trim(), 'node plugins/pr-review/ci/budget.mjs');
  assert.deepEqual(budget.outputs, { allowed: '${{ steps.budget.outputs.allowed }}', held: '${{ steps.budget.outputs.held }}' });
});

test('workflow: variable not set: Budget is skipped, Evidence, Review and Post run exactly when they ran before', () => {
  assert.equal(evalJob(budget, { budgetVar: '' }), false);
  assert.equal(evalJob(budget, { budgetVar: '20' }), true);
  for (const job of [evidence, review, post]) {
    assert.equal(evalJob(job, { budgetVar: '' }), true, job.name);
    assert.equal(evalJob(job, { budgetVar: '', action: 'synchronize' }), false, job.name);
  }
});

test('workflow: budget gates: allowed runs Evidence and Review; held, failed or empty skips them', () => {
  for (const job of [evidence, review]) {
    assert.equal(evalJob(job, { budgetVar: '20', outputs: { allowed: 'true' } }), true, job.name);
    for (const allowed of ['false', '', undefined]) assert.equal(evalJob(job, { budgetVar: '20', outputs: { allowed } }), false, `${job.name} ${allowed}`);
  }
  assert.equal(evalJob(post, { budgetVar: '20', outputs: { allowed: 'false' } }), true, 'Post still runs to publish the check');
});

test('workflow: Evidence gets no new permission and no new input', () => {
  assert.deepEqual(evidence.permissions, { contents: 'read' });
  assert.deepEqual(Object.keys(evidence.env).sort(), ['BASE_REF', 'HEAD_SHA', 'PR_REVIEW_CRITERIA_DIR', 'PR_REVIEW_PLUGIN_REF']);
  assert.doesNotMatch(JSON.stringify(evidence.steps), /needs\.|MONTHLY_BUDGET/);
  assert.deepEqual([].concat(evidence.needs), ['budget']);
});

test('workflow: Review records its cost always, as pr-review-cost-${{ github.run_attempt }}, overwrite, 45 days', () => {
  const rec = stepNamed(review, /^Record the cost/);
  const up = stepNamed(review, /^Upload the cost/);
  assert.equal(rec.if, 'always()');
  assert.match(run(rec), /export-cost\.mjs --worca-app "\$\(npm root -g\)\/@worca\/app" --log \/work\/run\.log --out \/work\/cost/);
  assert.equal(up.if, 'always()');
  assert.equal(up.with.name, 'pr-review-cost-${{ github.run_attempt }}');
  assert.equal(up.with.overwrite, true);
  assert.equal(up.with['retention-days'], 45);
  assert.equal(up.with['if-no-files-found'], 'ignore');
  assert.ok(review.steps.indexOf(up) > review.steps.indexOf(rec));
  assert.deepEqual(review.outputs, { 'result-id': '${{ steps.result.outputs.artifact-id }}' });
});

test('workflow: both cost steps continue on error, with a Why comment above them', () => {
  assert.equal(stepNamed(review, /^Record the cost/)['continue-on-error'], true);
  assert.equal(stepNamed(review, /^Upload the cost/)['continue-on-error'], true);
  const lines = readFileSync('.github/workflows/pr-review.yml', 'utf8').split('\n');
  const at = lines.findIndex((l) => l.includes('- name: Record the cost'));
  assert.match(lines[at - 1], /^\s+# Why: /);
});

test('workflow: forks: Budget is skipped and Post behaves as before', () => {
  assert.equal(evalJob(budget, { budgetVar: '20', headRepo: 'fork/r' }), false);
  assert.equal(evalJob(post, { budgetVar: '20', headRepo: 'fork/r' }), true);
  assert.equal(postStep().env.PR_REVIEW_BUDGET, '${{ needs.budget.outputs.held }}');
  assert.ok(!('if' in postStep()));
  const text = run(postStep());
  assert.match(text, /-e PR_REVIEW_BUDGET/);
  assert.ok(text.includes('--budget "$PR_REVIEW_BUDGET"'));
});

test('workflow: the post step passes the run id and the app login to the check script', () => {
  const step = post.steps.find((x) => /post-check\.mjs/.test(x.run || ''));
  assert.match(step.env.PR_REVIEW_LOGIN, /app-slug/);
  assert.match(step.env.PR_REVIEW_LOGIN, /github-actions\[bot\]/);
  assert.match(step.run, /-e PR_REVIEW_LOGIN -e GITHUB_RUN_ID/);
  assert.match(step.run, /--key "\$GITHUB_RUN_ID" --login "\$PR_REVIEW_LOGIN"/);
});

test('workflow: Budget uploads its tally after counting, with the same path and no new permission', () => {
  const names = budget.steps.map((x) => x.name);
  const count = stepNamed(budget, /^Count/);
  const up = stepNamed(budget, /^Upload the budget tally/);
  assert.ok(names.indexOf(count.name) < names.indexOf(up.name));
  assert.equal(up.uses, 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9');
  assert.deepEqual(up.with, { name: 'pr-review-budget-tally', path: count.env.PR_REVIEW_BUDGET_TALLY, overwrite: true, 'retention-days': 45, 'if-no-files-found': 'ignore' });
  assert.equal(up['continue-on-error'], true);
  assert.equal(up.if, undefined);
  assert.deepEqual(budget.permissions, { actions: 'read', contents: 'read' });
});
