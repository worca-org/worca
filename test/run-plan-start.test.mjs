import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { createPipeline, recordArtifact } from '../src/core/artifacts.mjs';
import { getDb } from '../src/core/db.mjs';
import { projectKey } from '../src/core/store.mjs';
import { scheduleStageDir } from '../src/core/scheduler.mjs';
import { readRunPlan } from '../src/core/run-plan.mjs';
import { planAtStart, stagePlanForTicket } from '../src/core/run-plan-start.mjs';
import { RUN_PLAN_ERRORS as E, planCopyName } from '../src/shared/plan-input.mjs';

useTempHome(after, 'worca-run-plan-start-');

const dirs = [];
after(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true, maxRetries: 10 }); });

const PLAN = '# Billing page\n\nAdd a billing page to settings. It lists invoices.\n';
const scratch = async (tag) => { const d = await mkdtemp(join(tmpdir(), `worca-run-plan-start-${tag}-`)); dirs.push(d); return d; };
const setRow = (id, sql, ...args) => getDb().prepare(`UPDATE pipelines SET ${sql} WHERE id = ?`).run(...args, id);

const AUTO = { id: 'wf_auto', name: 'Auto', auto: true, nodes: [] };
const DEFAULT = { id: 'wf_default', name: 'Default', nodes: [{ id: 'n_task', kind: 'task', config: {} }] };

async function planningRun({ status = 'done' } = {}) {
  const dir = gitDir('run-plan-start');
  dirs.push(dir);
  const files = await scratch('extras');
  const extras = [];
  for (const [name, body] of [['notes.md', '# notes\n'], ['shot.png', 'png\n']]) {
    await writeFile(join(files, name), body);
    extras.push(join(files, name));
  }
  const p = await createPipeline(dir, { prompt: 'Plan the billing page', title: 'Planning run', extras });
  setRow(p.id, 'status = ?', status);
  await writeFile(join(p.dir, 'p1t1-plan.md'), PLAN);
  recordArtifact(p.id, 'plan', 'p1t1-plan.md');
  return { ...p, projectDir: dir, key: projectKey(dir) };
}

const targetOf = (run) => ({ noProject: false, projectDir: run.projectDir, projectKey: run.key, workspaceId: null });

test('planAtStart: a fired ticket reads only its copy under its own stage folder', async () => {
  const run = await planningRun();
  const read = await readRunPlan({ artifact: { run: run.id, path: 'p1t1-plan.md' } }, { projectDir: run.projectDir, projectKey: run.key });
  const ticket = { id: `0000aaaa-${Date.now().toString(16).padStart(4, '0').slice(-4)}-4000-8000-000000000001`, runAt: new Date().toISOString() };
  const queued = await stagePlanForTicket({ plan: { artifact: { run: run.id, path: 'p1t1-plan.md' } } }, read, join(scheduleStageDir(ticket.id), 'plan'));
  dirs.push(scheduleStageDir(ticket.id));
  const fire = (stored, workflow = AUTO) => planAtStart(queued, { internal: { ticket }, stored, runId: ticket.id, target: targetOf(run), workflow });

  await writeFile(join(run.dir, 'p1t1-plan.md'), '# Rewritten\n');
  const got = await fire(queued.internal);
  assert.equal(got.plan.title, 'Billing page', 'the title of the queued copy');
  assert.deepEqual(got.plan.ref, queued.internal.planRef);
  assert.equal(got.plan.read, null);
  assert.deepEqual(got.plan.extras, [queued.internal.planPath]);
  assert.deepEqual(await got.plan.stage(), {});
  await got.plan.drop();
  assert.ok(existsSync(queued.internal.planPath), "drop() never removes a ticket's copy");

  assert.deepEqual(await fire(queued.internal, DEFAULT), { refusal: E.workflowPlans('Default') });

  const elsewhere = join(await scratch('else'), planCopyName(read.sha256));
  await writeFile(elsewhere, PLAN);
  assert.deepEqual(await fire({ ...queued.internal, planPath: elsewhere }), { refusal: E.copyGone });
  const other = join(scheduleStageDir('0000bbbb-0000-4000-8000-000000000002'), 'plan', planCopyName(read.sha256));
  dirs.push(scheduleStageDir('0000bbbb-0000-4000-8000-000000000002'));
  await mkdir(join(other, '..'), { recursive: true });
  await writeFile(other, PLAN);
  assert.deepEqual(await fire({ ...queued.internal, planPath: other }), { refusal: E.copyGone }, "another ticket's folder");
  assert.deepEqual(await fire({ ...queued.internal, planPath: `${scheduleStageDir(ticket.id)}/../0000bbbb-0000-4000-8000-000000000002/plan/${planCopyName(read.sha256)}` }), { refusal: E.copyGone });
  const renamed = join(scheduleStageDir(ticket.id), 'plan', 'other.md');
  await writeFile(renamed, PLAN);
  assert.deepEqual(await fire({ ...queued.internal, planPath: renamed }), { refusal: E.copyGone });
  const linked = join(scheduleStageDir(ticket.id), 'plan', 'linked.md');
  await symlink(elsewhere, linked);
  assert.deepEqual(await fire({ ...queued.internal, planPath: linked }), { refusal: E.copyGone });
  assert.deepEqual(await fire({ ...queued.internal, planRef: null }), { refusal: E.copyGone });
  assert.deepEqual(await fire({}), { refusal: E.copyGone });
  await rm(queued.internal.planPath);
  assert.deepEqual(await fire(queued.internal), { refusal: E.copyGone });
});

