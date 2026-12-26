import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { createAgent } from '../src/core/agent-store.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { readStepQuestions } from '../src/core/artifacts.mjs';
import { getDb } from '../src/core/db.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(__dirname, '..', 'src', 'cli', 'worca-cc.mjs');

const home = useTempHome(after, 'worca-cc-cliform-home-');
const scratch = [];
after(() => Promise.all(scratch.map((d) => rm(d, { recursive: true, force: true, maxRetries: 3 }))));

function freshRepo() {
  const dir = templateRepo('cliform-repo', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' } });
  scratch.push(dir);
  return dir;
}

const DRIVE_TIMEOUT_MS = process.platform === 'win32' ? 120000 : 30000;
function driveCli(args, { script = [], env = {}, stdin = 'pipe', timeoutMs = DRIVE_TIMEOUT_MS } = {}) {
  return new Promise((res) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, WORCA_HOME: home, WORCA_MOCK: '1', ...env },
      stdio: [stdin, 'pipe', 'pipe'],
    });
    child.stdin?.on('error', () => {});
    let stdout = ''; let stderr = ''; let pos = 0; let sent = 0; let timedOut = false;
    const pump = () => {
      while (sent < script.length && child.stdin) {
        const { cue, send } = script[sent];
        const re = cue instanceof RegExp ? new RegExp(cue.source, cue.flags.replace(/[gy]/g, '')) : new RegExp(cue);
        const m = re.exec(stdout.slice(pos));
        if (!m) break;
        pos += m.index + m[0].length;
        sent += 1;
        child.stdin.write(send);
      }
    };
    child.stdout.on('data', (b) => { stdout += b.toString(); pump(); });
    child.stderr.on('data', (b) => { stderr += b.toString(); });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.on('exit', (code, signal) => { clearTimeout(timer); res({ code, signal, stdout, stderr, sent, timedOut }); });
  });
}

const pipelineIdFrom = (stdout) => (/Pipeline directory: .*-([0-9a-f]{8})\s*$/m.exec(stdout) || [])[1] || null;
const pipelineStatuses = () => getDb().prepare('SELECT id, status FROM pipelines').all();

const REVIEW_FORM = {
  version: 1,
  title: 'Review mockups',
  data: { type: 'object', required: ['images'], properties: {
    summary: { type: 'string', maxLength: 8000 },
    images: { type: 'array', maxItems: 12, items: { type: 'object', required: ['id'], properties: {
      id: { type: 'string' }, caption: { type: 'string' } } } } } },
  answer: { type: 'object', required: ['verdict'], properties: {
    verdict: { type: 'string', enum: ['approve', 'changes'], default: 'approve' },
    picked: { type: 'string', enumFrom: 'data.images[].id' },
    notes: { type: 'string', maxLength: 4000 } } },
  layout: [
    { widget: 'markdown', bind: 'data.summary' },
    { widget: 'select', field: 'verdict', label: 'Verdict' },
    { widget: 'select', field: 'picked', label: 'Which one' },
    { widget: 'textarea', field: 'notes', label: 'What should change?', when: { verdict: 'changes' } },
  ],
  example: { summary: 'Two directions.', images: [{ id: 'a', caption: 'Option A' }, { id: 'b', caption: 'Option B' }] },
};

const MOCK_PAYLOAD = { form: 'review-mockups', data: REVIEW_FORM.example };

async function seed(agentKey, workflowId, forms, payload = MOCK_PAYLOAD) {
  await createAgent({
    meta: {
      key: agentKey, displayName: 'Form Asker', metaVersion: 2, description: 'ask-forms fixture',
      uiPhase: 'implement', order: 50, runnerType: 'producer',
      asksQuestions: true, questionsDefault: true,
      inputs: [{ id: 'task', type: 'md', required: true }],
      outputs: [{ id: 'notes', type: 'md', filename: 'notes.md', store: 'run' }],
      tools: ['Read', 'Write'],
      ask: { forms },
    },
    markdown: `# Form Asker\n\nDo the thing.\n\nMOCK_ASK_FORM: ${JSON.stringify(payload)}\n`,
  });
  await writeGraphWorkflow({
    id: workflowId, name: 'Form arm', domain: 'coding',
    nodes: [
      { id: 'n_task', kind: 'task', x: 0, y: 100, config: {} },
      { id: 'n_asker', kind: 'agent', key: agentKey, x: 120, y: 100, config: { askQuestions: true } },
      { id: 'n_end', kind: 'end', x: 240, y: 100, config: {} },
    ],
    wires: [
      { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_asker', port: 'task' } },
      { id: 'w2', from: { node: 'n_asker', port: 'notes' }, to: { node: 'n_end', port: 'result' } },
    ],
  });
}

function formRound(pipelineId) {
  return readStepQuestions(pipelineId).find((r) => r.nodeId === 'n_asker' && r.ask);
}

test('form arm: the projection renders, fields prompt in layout order, `when` gates the last', async () => {
  await seed('formAskerA', 'wf_cliform_a', { 'review-mockups': REVIEW_FORM });
  const repo = freshRepo();
  const r = await driveCli(['--project', repo, '--prompt', 'form arm e2e', '--workflow', 'wf_cliform_a'], {
    script: [
      { cue: /Choose \[number or value, Enter = approve\]/, send: '2\n' },
      { cue: /Choose \[number or value\]/, send: 'b\n' },
      { cue: /Your answer/, send: 'tighten the spacing\n' },
    ],
  });
  assert.equal(r.timedOut, false, r.stdout);
  assert.equal(r.sent, 3, `only ${r.sent} prompt(s) rendered:\n${r.stdout}`);
  assert.equal(r.code, 0, r.stderr);

  assert.match(r.stdout, /\? Review mockups \(Form Asker\)/);
  assert.match(r.stdout, /Two directions\./);
  assert.match(r.stdout, /^1\. Verdict \{verdict\}$/m);
  assert.match(r.stdout, /one of: 1\) approve {2}2\) changes/);
  assert.match(r.stdout, /3\. What should change\? \{notes\}$/m);
  assert.ok(r.stdout.indexOf('3. What should change?') > r.stdout.indexOf('Choose [number or value]: '), r.stdout);
  assert.doesNotMatch(r.stdout, /Reply: \/answer/, 'no ref on the CLI, so no reply line');
  assert.match(r.stdout, /^Verdict \*$/m);
  assert.ok(r.stdout.indexOf('Your answer') > r.stdout.indexOf('Choose [number or value, Enter = approve]'), r.stdout);

  const id = pipelineIdFrom(r.stdout);
  assert.ok(id, `no pipeline id in:\n${r.stdout}`);
  const round = formRound(id);
  assert.ok(round, `no persisted form round for ${id}`);
  assert.deepEqual(round.formAnswer.values, { verdict: 'changes', picked: 'b', notes: 'tighten the spacing' });
  assert.deepEqual(round.ask.values, round.formAnswer.values, 'X3: the snapshot carries the answer');
  assert.deepEqual(round.questions, [], 'X3: the legacy arrays stay empty');
  assert.deepEqual(round.answers, []);
});

test('form arm: CRLF-terminated input answers exactly like LF (Windows pipes)', async () => {
  await seed('formAskerD', 'wf_cliform_d', { 'review-mockups': REVIEW_FORM });
  const repo = freshRepo();
  const r = await driveCli(['--project', repo, '--prompt', 'form crlf e2e', '--workflow', 'wf_cliform_d'], {
    script: [
      { cue: /Choose \[number or value, Enter = approve\]/, send: '2\r\n' },
      { cue: /Choose \[number or value\]/, send: 'a\r\n' },
      { cue: /Your answer/, send: 'more contrast\r\n' },
    ],
  });
  assert.equal(r.timedOut, false, r.stdout);
  assert.equal(r.sent, 3, r.stdout);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(formRound(pipelineIdFrom(r.stdout)).formAnswer.values,
    { verdict: 'changes', picked: 'a', notes: 'more contrast' },
    'no stray \\r anywhere in the answer');
});

const WEB_ONLY_FORM = { ...REVIEW_FORM, surface: 'web', title: 'Pick a mockup' };

test('surface:"web": the CLI prints the projection, names the web UI, and stops the run', async () => {
  await seed('formAskerW', 'wf_cliform_w', { 'pick-mockup': WEB_ONLY_FORM },
    { form: 'pick-mockup', data: REVIEW_FORM.example });
  const repo = freshRepo();
  const r = await driveCli(['--project', repo, '--prompt', 'form web-only e2e', '--workflow', 'wf_cliform_w'], {
    script: [],
  });
  assert.equal(r.timedOut, false, `the run HUNG instead of declining\n${r.stdout}`);
  assert.notEqual(r.code, 0, `a declined form is not a successful run\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);

  assert.match(r.stdout, /\? Pick a mockup \(/);
  assert.match(r.stdout, /Two directions\./);
  assert.match(r.stdout, /^This form is answered in the worca web UI\.$/m);
  assert.equal(/Choose \[/.test(r.stdout), false, 'no prompt is opened for a web-only form');

  assert.match(r.stderr, /worca: cannot continue without an answer; stopping the run\./);
  const rows = pipelineStatuses();
  assert.equal(rows.filter((p) => p.status === 'running').length, 0, JSON.stringify(rows));
});
