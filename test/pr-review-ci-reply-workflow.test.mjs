import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import YAML from 'yaml';
import { PLUGIN_WORKFLOWS } from '../plugins/pr-review/ci/budget.mjs';

const read = (f) => readFileSync(`.github/workflows/${f}`, 'utf8');
const signal = YAML.parse(read('pr-review-reply-signal.yml'));
const reply = YAML.parse(read('pr-review-reply.yml'));
const text = read('pr-review-reply.yml');
const { decide, answer, post } = reply.jobs;
const run = (s) => String(s.run || '');
const stepNamed = (job, re) => job.steps.find((s) => re.test(s.name || ''));
const ifBody = (job) => job.if.replace(/^\$\{\{\s*/, '').replace(/\s*\}\}$/, '');
const START = ifBody(decide);

function runStep(step, env, dir = mkdtempSync(join(tmpdir(), 'reply-step-'))) {
  const file = join(dir, 'step.sh');
  writeFileSync(file, run(step));
  return spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', file], { env, encoding: 'utf8' });
}

function evalExpr(expr, ctx) {
  const body = expr.replace(/^\$\{\{\s*/, '').replace(/\s*\}\}$/, '').replace(/\.([a-z]+(?:-[a-z]+)+)\b/g, "['$1']").replace(/\bsteps\.app-token\b/g, "steps['app-token']");
  const format = (f, ...a) => f.replace(/\{(\d)\}/g, (_, i) => a[i]);
  return new Function('needs', 'github', 'vars', 'steps', 'cancelled', 'format', `return (${body});`)(ctx.needs, ctx.github ?? {}, ctx.vars ?? {}, ctx.steps ?? {}, () => Boolean(ctx.cancelled), format);
}

test('signal: only pull_request_review_comment created, no permissions, one job with one step and nothing to trust', () => {
  assert.deepEqual(signal.on, { pull_request_review_comment: { types: ['created'] } });
  assert.deepEqual(signal.permissions, {});
  assert.deepEqual(Object.keys(signal.jobs), ['signal']);
  const job = signal.jobs.signal;
  assert.equal(job.name, 'Signal');
  assert.equal(job.steps.length, 1);
  assert.deepEqual(job.steps[0], { run: 'exit 0' });
  assert.ok(!/\buses:|secrets\.|vars\.|env:|with:|checkout/.test(read('pr-review-reply-signal.yml').replace(/^#.*$/gm, '')));
});

test('reply: triggers on the completed signal run, top permissions are empty, jobs have the listed permissions', () => {
  assert.deepEqual(reply.on, { workflow_run: { workflows: ['PR review reply signal'], types: ['completed'] } });
  assert.deepEqual(reply.permissions, {});
  assert.deepEqual(decide.permissions, { actions: 'read', contents: 'read', 'pull-requests': 'read' });
  assert.deepEqual(answer.permissions, { contents: 'read' });
  assert.deepEqual(post.permissions, { contents: 'read', 'pull-requests': 'write' });
  assert.deepEqual([decide.name, answer.name, post.name], ['Decide', 'Answer', 'Post replies']);
});

function started(over = {}) {
  const github = { event_name: 'workflow_run', repository: 'o/r', event: { workflow_run: { event: 'pull_request_review_comment', head_repository: { full_name: 'o/r' } } } };
  const vars = { PR_REVIEW_IMAGE: 'img', PR_REVIEW_PLUGIN_REF: 'ref', PR_REVIEW_REPLIES: '' };
  Object.assign(vars, over.vars);
  if (over.event_name) github.event_name = over.event_name;
  if (over.runEvent) github.event.workflow_run.event = over.runEvent;
  if (over.head) github.event.workflow_run.head_repository.full_name = over.head;
  return new Function('github', 'vars', `return (${START});`)(github, vars);
}

test('START: a fork, PR_REVIEW_REPLIES=false, an empty image or plugin ref and another event are refused', () => {
  assert.equal(started(), true);
  assert.equal(started({ vars: { PR_REVIEW_REPLIES: 'true' } }), true);
  assert.equal(started({ head: 'x/fork' }), false);
  assert.equal(started({ vars: { PR_REVIEW_REPLIES: 'false' } }), false);
  assert.equal(started({ vars: { PR_REVIEW_IMAGE: '' } }), false);
  assert.equal(started({ vars: { PR_REVIEW_PLUGIN_REF: '' } }), false);
  assert.equal(started({ event_name: 'push' }), false);
  assert.equal(started({ runEvent: 'pull_request' }), false);
  for (const job of [answer, post]) assert.ok(job.if.includes(START));
});

test('concurrency: one at a time per head repo and branch, never cancelled', () => {
  assert.equal(reply.concurrency['cancel-in-progress'], false);
  assert.match(reply.concurrency.group, /head_repository\.full_name/);
  assert.match(reply.concurrency.group, /head_branch/);
});

test('every checkout drops credentials, every setup-node reads .nvmrc, and no run holds an expression', () => {
  for (const job of Object.values(reply.jobs)) {
    for (const s of job.steps) {
      if (/actions\/checkout/.test(s.uses || '')) assert.equal(s.with['persist-credentials'], false);
      if (/actions\/setup-node/.test(s.uses || '')) assert.deepEqual(s.with, { 'node-version-file': '.nvmrc' });
      assert.ok(!run(s).includes('${{'), s.name);
    }
  }
});

test('secrets: the model key only in the Answer step, the app key only in the token steps, Decide never uses the token', () => {
  const holders = (re) => Object.entries(reply.jobs).flatMap(([k, j]) => j.steps.filter((s) => re.test(JSON.stringify(s))).map((s) => `${k}:${s.name}`));
  assert.deepEqual(holders(/PR_REVIEW_ANTHROPIC_API_KEY/), ['answer:Answer']);
  assert.deepEqual(holders(/PR_REVIEW_APP_PRIVATE_KEY"?\s*\}?\}?"?\s*,?\s*"?.*private-key|private-key/).sort(), ['decide:Make the reviewer app token', 'post:Make the reviewer app token']);
  assert.ok(!JSON.stringify(decide).includes('steps.app-token.outputs.token'));
  assert.ok(!/workflow_run\.(name|display_title|head_commit)|pull_requests\[/.test(text.replace(/^#.*$/gm, '')));
});

test('downloads take artifact-ids from needs outputs and never a name', () => {
  const downloads = Object.values(reply.jobs).flatMap((j) => j.steps.filter((s) => /download-artifact/.test(s.uses || '')));
  assert.equal(downloads.length, 3);
  for (const d of downloads) {
    assert.match(d.with['artifact-ids'], /^\$\{\{ needs\.\w+\.outputs\.[\w-]+ \}\}$/);
    assert.ok(!('name' in d.with));
  }
});

test('Post downloads the threads before it posts, and every needs.X names a job in that job needs', () => {
  const names = post.steps.map((s) => s.name);
  const dl = post.steps.find((s) => s.name === 'Download the threads');
  assert.equal(dl.with['artifact-ids'], '${{ needs.decide.outputs.threads-id }}');
  assert.equal(dl.with.path, '${{ runner.temp }}/threads');
  assert.ok(names.indexOf('Download the threads') < names.indexOf('Post'));
  for (const [key, job] of Object.entries(reply.jobs)) {
    const listed = [].concat(job.needs ?? []);
    for (const m of JSON.stringify(job).matchAll(/needs\.([\w-]+)/g)) assert.ok(listed.includes(m[1]), `${key} uses needs.${m[1]}`);
  }
});

test('the pin checks refuse a tag image, a short plugin ref and a bad cost limit', () => {
  const guard = stepNamed(answer, /^Check the pins/);
  const go = (env) => runStep(guard, { PATH: process.env.PATH, ...env });
  const ok = { PR_REVIEW_IMAGE: `ghcr.io/o/i@sha256:${'a'.repeat(64)}`, PR_REVIEW_PLUGIN_REF: 'a'.repeat(40), PR_REVIEW_PLUGIN_REPO: 'o/r', PR_REVIEW_COST_LIMIT_USD: '5' };
  assert.equal(go(ok).status, 0);
  assert.match(go({ ...ok, PR_REVIEW_IMAGE: 'ghcr.io/o/i:latest' }).stdout, /pinned by digest/);
  assert.match(go({ ...ok, PR_REVIEW_PLUGIN_REF: 'abc' }).stdout, /full commit SHA/);
  assert.match(go({ ...ok, PR_REVIEW_COST_LIMIT_USD: 'x' }).stdout, /must be a number/);
});

function answerRun(count) {
  const dir = mkdtempSync(join(tmpdir(), 'reply-wf-'));
  const log = join(dir, 'docker.log');
  const bin = join(dir, 'bin');
  spawnSync('mkdir', ['-p', bin, join(dir, 'threads')]);
  writeFileSync(join(dir, 'threads', 'threads.json'), '{}');
  writeFileSync(join(bin, 'docker'), `#!/bin/bash\necho "$IDX $*" >> "${log}"\nif [ "$IDX" = 1 ] && printf '%s' "$*" | grep -q -- '--workflow'; then exit 1; fi\nexit 0\n`);
  chmodSync(join(bin, 'docker'), 0o755);
  const r = runStep(stepNamed(answer, /^Answer$/), { PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_WORKSPACE: dir, PR_REVIEW_IMAGE: 'img', COUNT: count }, dir);
  return { r, calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [] };
}

test('Answer step: three threads give three confined reply runs and survive a failed one; COUNT=4 stops before docker', () => {
  const { r, calls } = answerRun('3');
  assert.equal(r.status, 0);
  const runs = calls.filter((c) => c.includes('--workflow wfp_pr-review_reply'));
  assert.equal(runs.length, 3);
  assert.ok(runs.every((c) => c.includes('--guardrails confined')));
  const bad = answerRun('4');
  assert.equal(bad.r.status, 1);
  assert.equal(bad.calls.length, 0);
});

test('each PLUGIN_WORKFLOWS entry with a workflow file has a job of that name and that event', () => {
  for (const e of PLUGIN_WORKFLOWS) {
    if (!existsSync(`.github/workflows/${e.file}`)) continue;
    const wf = YAML.parse(read(e.file));
    assert.ok(Object.values(wf.jobs).some((j) => j.name === e.job), `${e.file} ${e.job}`);
    assert.ok(e.event in wf.on, `${e.file} ${e.event}`);
  }
});

test('decide: the budget is counted only after a first Select found a reply due, and Decide runs after it', () => {
  const names = decide.steps.map((s) => s.name);
  assert.ok(names.indexOf('Select') < names.indexOf("Count this month's runs"));
  assert.ok(names.indexOf("Count this month's runs") < names.indexOf('Decide'));
  const select = stepNamed(decide, /^Select$/);
  assert.equal(select.env.PR_REVIEW_MONTHLY_BUDGET_USD, '');
  const budget = stepNamed(decide, /^Count this month/);
  assert.ok(budget.if.includes("steps.select.outputs.count != '0'"));
});

test('decide: the tally is uploaded between the count and Decide, with the same path and no new permission', () => {
  const names = decide.steps.map((x) => x.name);
  const count = stepNamed(decide, /^Count this month/);
  const up = stepNamed(decide, /^Upload the budget tally/);
  assert.equal(names.indexOf(count.name) + 1, names.indexOf(up.name));
  assert.ok(names.indexOf(up.name) < names.indexOf('Decide'));
  assert.equal(up.uses, 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9');
  assert.deepEqual(up.with, { name: 'pr-review-budget-tally', path: count.env.PR_REVIEW_BUDGET_TALLY, overwrite: true, 'retention-days': 45, 'if-no-files-found': 'ignore' });
  assert.equal(up['continue-on-error'], true);
  assert.equal(up.if, undefined);
  assert.deepEqual(decide.permissions, { actions: 'read', contents: 'read', 'pull-requests': 'read' });
});

test('each PLUGIN_WORKFLOWS entry with a deciding job has a job of that name uploading the tally', () => {
  for (const e of PLUGIN_WORKFLOWS) {
    if (!e.decide || !existsSync(`.github/workflows/${e.file}`)) continue;
    const job = Object.values(YAML.parse(read(e.file)).jobs).find((j) => j.name === e.decide);
    assert.ok(job?.steps.some((x) => x.with?.name === 'pr-review-budget-tally'), `${e.file} ${e.decide}`);
  }
});

test('every run step runs as bash --noprofile --norc -eo pipefail', () => {
  assert.deepEqual(reply.defaults, { run: { shell: 'bash' } });
  assert.ok(Object.values(reply.jobs).every((j) => !j.defaults));
});

test('decide: Decide gets the Select count', () => {
  assert.equal(stepNamed(decide, /^Decide$/).env.PR_REVIEW_SELECTED, '${{ steps.select.outputs.count }}');
});

test('job conditions: Post runs after a failed Answer when threads were chosen, and on a held budget; nothing runs after a failed Decide or a cancel', () => {
  const ctx = (d, a, over = {}) => ({ needs: { decide: { result: d.result ?? 'success', outputs: { held: '', 'threads-id': '', ...d.outputs } }, answer: { result: a, outputs: {} } },
    github: { event_name: 'workflow_run', repository: 'o/r', event: { workflow_run: { event: 'pull_request_review_comment', head_repository: { full_name: 'o/r' } } } },
    vars: { PR_REVIEW_IMAGE: 'i', PR_REVIEW_PLUGIN_REF: 'r', PR_REVIEW_REPLIES: '' }, ...over });
  const posts = (c) => evalExpr(post.if, c);
  assert.equal(posts(ctx({ outputs: { 'threads-id': '5' } }, 'failure')), true);
  assert.equal(posts(ctx({ outputs: { 'threads-id': '5' } }, 'success')), true);
  assert.equal(posts(ctx({ outputs: { held: '{}' } }, 'skipped')), true);
  assert.equal(posts(ctx({}, 'skipped')), false);
  assert.equal(posts(ctx({ result: 'failure', outputs: { 'threads-id': '5' } }, 'skipped')), false);
  assert.equal(posts(ctx({ outputs: { 'threads-id': '5' } }, 'failure', { cancelled: true })), false);
  assert.equal(evalExpr(answer.if, ctx({ outputs: { 'threads-id': '5' } }, 'skipped')), true);
  assert.equal(evalExpr(answer.if, ctx({ result: 'failure', outputs: { 'threads-id': '5' } }, 'skipped')), false);
});

test('Post step with a stand-in docker: app and actions modes, with and without answers and threads', () => {
  const settings = stepNamed(post, /^Check the reviewer app settings/);
  const postStep = stepNamed(post, /^Post$/);
  const go = ({ app, answers, threads }) => {
    const dir = mkdtempSync(join(tmpdir(), 'reply-post-'));
    const bin = join(dir, 'bin');
    spawnSync('mkdir', ['-p', bin]);
    const out = join(dir, 'out');
    const log = join(dir, 'docker.log');
    writeFileSync(join(bin, 'docker'), `#!/bin/bash\necho "$GH_TOKEN|$PR_REVIEW_LOGIN|$*" >> "${log}"\n`);
    chmodSync(join(bin, 'docker'), 0o755);
    const base = { PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_WORKSPACE: dir, GITHUB_OUTPUT: out, PR_REVIEW_IMAGE: 'img', REPO: 'o/r', NUMBER: '7' };
    const set = runStep(settings, { ...base, PR_REVIEW_APP_ID: app ? '1' : '', PR_REVIEW_APP_KEY_SET: app ? 'true' : 'false' }, dir);
    assert.equal(set.status, 0);
    const mode = /mode=(\w+)/.exec(readFileSync(out, 'utf8'))[1];
    const steps = { app: { outputs: { mode } }, 'app-token': { outputs: { token: 'apptok', 'app-slug': 'rev' } } };
    const env = Object.fromEntries(Object.entries(postStep.env).map(([k, v]) => [k, evalExpr(v, { steps, github: { token: 'ghtok' } })]));
    for (const [d, f] of [['answers', answers], ['threads', threads]]) if (f) { spawnSync('mkdir', ['-p', join(dir, d)]); writeFileSync(join(dir, d, `${d}.json`), '{}'); }
    const r = runStep(postStep, { ...base, ...env }, dir);
    assert.equal(r.status, 0, r.stderr);
    return readFileSync(log, 'utf8');
  };
  const appCall = go({ app: true, answers: true, threads: true });
  assert.ok(appCall.startsWith('apptok|rev[bot]|'));
  assert.ok(appCall.includes('--answers /work/answers/answers.json') && appCall.includes('--threads /work/threads/threads.json'));
  assert.ok(appCall.includes('/threads:/work/threads:ro'));
  const plain = go({ app: false, answers: false, threads: true });
  assert.ok(plain.startsWith('ghtok|github-actions[bot]|'));
  assert.ok(!plain.includes('--answers') && plain.includes('--threads'));
  const none = go({ app: false, answers: false, threads: false });
  assert.ok(!none.includes('--answers') && !none.includes('--threads'));
});

test('Answer ends red with ::error:: after its uploads when no thread was answered', () => {
  const names = answer.steps.map((x) => x.name);
  assert.equal(names.at(-1), 'Fail when no thread was answered');
  assert.ok(names.indexOf('Upload the answers') < names.length - 1 && names.indexOf('Upload the cost') < names.length - 1);
  const last = answer.steps.at(-1);
  assert.equal(last.if, undefined);
  const dir = mkdtempSync(join(tmpdir(), 'reply-fail-'));
  const none = runStep(last, { PATH: process.env.PATH, RUNNER_TEMP: dir }, dir);
  assert.equal(none.status, 1);
  assert.match(none.stdout, /^::error::PR review: no thread was answered/);
  spawnSync('mkdir', ['-p', join(dir, 'worca', 'answers')]);
  assert.equal(runStep(last, { PATH: process.env.PATH, RUNNER_TEMP: dir }, dir).status, 1);
  writeFileSync(join(dir, 'worca', 'answers', 'answers.json'), '{}');
  assert.equal(runStep(last, { PATH: process.env.PATH, RUNNER_TEMP: dir }, dir).status, 0);
});

test('the app key: only the token steps use it; other steps name it only as != empty', () => {
  const users = Object.entries(reply.jobs).flatMap(([k, j]) => j.steps
    .filter((x) => JSON.stringify({ ...x, run: '' }).replace(/secrets\.PR_REVIEW_APP_PRIVATE_KEY != ''/g, '').includes('PR_REVIEW_APP_PRIVATE_KEY')).map((x) => `${k}:${x.name}`));
  assert.deepEqual(users.sort(), ['decide:Make the reviewer app token', 'post:Make the reviewer app token']);
});
