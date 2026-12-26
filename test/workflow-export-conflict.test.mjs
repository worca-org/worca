import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { planExport, applyExport } from '../src/core/workflow-export.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { writeKeyGraph } from './helpers/export-fixtures.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

const dirs = [];
const tmp = async () => { const d = tmpDir('wf-exp-cf-'); dirs.push(d); return d; };
after(async () => { await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('re-export of an unchanged workflow is an all-no-op (guards the stamp round-trip)', async () => {
  const dest = await tmp();
  const a = { workflowId: 'wf_default', destination: 'project', projectDir: dest, onConflict: 'overwrite' };
  await applyExport(a);
  const plan = await planExport(a);
  assert.equal(plan.created.length, 0);
  assert.equal(plan.updated.length, 0);
  assert.equal(plan.conflicts.length, 0, 'a stamp-newline drift would surface every file as a conflict');
  assert.ok(plan.noop.length > 0);
  const md = await readFile(join(dest, '.claude/agents/worca-cc-planner.md'), 'utf8');
  const stripped = md.replace(/<!--\s*worca-cc-export:\n[\s\S]*?\n-->\n\n/, '');
  const stampHash = md.match(/contentHash:\s*(sha256:[0-9a-f]+)/)[1];
  assert.equal('sha256:' + createHash('sha256').update(stripped, 'utf8').digest('hex'), stampHash);
});

test("an unstamped SKILL.md is a conflict (unmanaged file) offering keep + overwrite, never 'cancel'", async () => {
  const dest = await tmp();
  await mkdir(join(dest, '.claude/skills/default'), { recursive: true });
  await writeFile(join(dest, '.claude/skills/default/SKILL.md'), '---\nname: default\n---\nforeign\n', 'utf8');
  const plan = await planExport({ workflowId: 'wf_default', destination: 'project', projectDir: dest });
  await checkRows([
    { name: 'a hand-written (unstamped) target is a conflict, not overwritten by default', run: () => {
      const skillConflict = plan.conflicts.find((c) => c.path.endsWith(join('skills', 'default', 'SKILL.md')));
      assert.ok(skillConflict, 'unstamped SKILL.md must be a conflict');
      assert.match(skillConflict.reason, /unmanaged file/);
    } },
    { name: "classify never offers 'cancel' as a per-conflict option", run: () => {
      assert.ok(plan.conflicts.length > 0, 'the unstamped SKILL.md is a conflict');
      for (const cf of plan.conflicts) {
        assert.equal(cf.options.includes('cancel'), false, `'cancel' must not be a per-conflict option for ${cf.path}`);
        assert.ok(cf.options.includes('keep') && cf.options.includes('overwrite'), 'keep + overwrite always offered');
      }
    } },
  ]);
});

test('dry-run/Plan writes nothing', async () => {
  const dest = await tmp();
  await planExport({ workflowId: 'wf_default', destination: 'project', projectDir: dest });
  assert.equal(existsSync(join(dest, '.claude')), false);
});

test('same key diverging across two workflows → conflict; per-path namespace yields <slug>-<stem>.md matching SKILL dispatch', async () => {
  const dest = await tmp();
  const wfA = await writeKeyGraph({ name: 'Alpha', keys: [{ key: 'planner', config: { model: 'opus' } }, 'implementer', 'reviewer'] });
  const wfB = await writeKeyGraph({ name: 'Beta', keys: [{ key: 'planner', config: { model: 'sonnet' } }, 'implementer', 'reviewer'] });
  await applyExport({ workflowId: wfA.id, destination: 'project', projectDir: dest, onConflict: 'overwrite' });

  const plannerDefault = join(dest, '.claude/agents/worca-cc-planner.md');
  const planB = await planExport({ workflowId: wfB.id, destination: 'project', projectDir: dest });
  const conflict = planB.conflicts.find((c) => c.path === plannerDefault);
  assert.ok(conflict, 'diverging planner must conflict');
  assert.ok(conflict.options.includes('namespace'));

  await applyExport({ workflowId: wfB.id, destination: 'project', projectDir: dest, resolutions: { [plannerDefault]: 'namespace' } });
  const nsPath = join(dest, '.claude/agents/beta-worca-cc-planner.md');
  assert.ok(existsSync(nsPath), 'namespaced agent written');
  const nsMd = await readFile(nsPath, 'utf8');
  assert.match(nsMd, /^name: beta-worca-cc-planner$/m);
  const skillB = await readFile(join(dest, '.claude/skills/beta/SKILL.md'), 'utf8');
  assert.match(skillB, /Dispatch `beta-worca-cc-planner`/);
  const plannerA = await readFile(plannerDefault, 'utf8');
  assert.match(plannerA, /^model: opus$/m);
});

test('blanket --on-conflict=namespace writes <slug>-<stem>.md for the conflicted key and keeps the original', async () => {
  const dest = await tmp();
  const wfA = await writeKeyGraph({ name: 'Alpha2', keys: [{ key: 'planner', config: { model: 'opus' } }, 'implementer', 'reviewer'] });
  const wfB = await writeKeyGraph({ name: 'Beta2', keys: [{ key: 'planner', config: { model: 'sonnet' } }, 'implementer', 'reviewer'] });
  await applyExport({ workflowId: wfA.id, destination: 'project', projectDir: dest, onConflict: 'overwrite' });
  const applied = await applyExport({ workflowId: wfB.id, destination: 'project', projectDir: dest, onConflict: 'namespace' });

  const nsPath = join(dest, '.claude/agents/beta2-worca-cc-planner.md');
  assert.ok(existsSync(nsPath), 'conflicted planner is namespaced');
  assert.ok(applied.written.includes(nsPath));
  const skillB = await readFile(join(dest, '.claude/skills/beta2/SKILL.md'), 'utf8');
  assert.match(skillB, /Dispatch `beta2-worca-cc-planner`/);
  assert.equal(existsSync(join(dest, '.claude/agents/beta2-worca-cc-implementer.md')), false);
  assert.match(skillB, /Dispatch `worca-cc-implementer`/);
  assert.match(await readFile(join(dest, '.claude/agents/worca-cc-planner.md'), 'utf8'), /^model: opus$/m);
  const plan2 = await planExport({ workflowId: wfB.id, destination: 'project', projectDir: dest });
  const applied2 = await applyExport({ workflowId: wfB.id, destination: 'project', projectDir: dest, onConflict: 'namespace' });
  assert.equal(applied2.written.length, 0, 'a second identical namespace export writes nothing');
  assert.ok(
    plan2.conflicts.some((c) => c.path.endsWith(join(sep, 'agents', 'worca-cc-planner.md'))),
    'plain-stem plan still flags the default planner (Alpha2 lineage) as a conflict',
  );
});

test('an unrecognized per-path resolution is skipped, never overwritten (fail closed)', async () => {
  const dest = await tmp();
  const skillPath = join(dest, '.claude/skills/default/SKILL.md');
  await mkdir(join(dest, '.claude/skills/default'), { recursive: true });
  const foreign = '---\nname: default\n---\nHAND EDITED — DO NOT CLOBBER\n';
  await writeFile(skillPath, foreign, 'utf8');
  const applied = await applyExport({
    workflowId: 'wf_default', destination: 'project', projectDir: dest,
    resolutions: { [skillPath]: 'Overwrite' },
  });
  assert.equal(await readFile(skillPath, 'utf8'), foreign, 'the hand-edited file is untouched');
  assert.ok(applied.skipped.includes(skillPath));
  assert.equal(applied.written.includes(skillPath), false);
});

test('a file the user chose to keep stays as it is when all other conflicts are overwritten', async () => {
  const dest = await tmp();
  const args = { workflowId: 'wf_default', destination: 'project', projectDir: dest, onConflict: 'overwrite' };
  await applyExport(args);
  const kept = join(dest, '.claude/skills/default/SKILL.md');
  const other = join(dest, '.claude/agents/worca-cc-planner.md');
  for (const path of [kept, other]) await writeFile(path, 'edited by hand', 'utf8');
  await applyExport({ ...args, resolutions: { [kept]: 'keep' } });
  assert.equal(await readFile(kept, 'utf8'), 'edited by hand');
  assert.notEqual(await readFile(other, 'utf8'), 'edited by hand');
});

test('blanket namespace refuses a slug/skill collision instead of a broken export', async () => {
  const dest = await tmp();
  const wfA = await writeKeyGraph({ name: 'AlphaNS', keys: ['planner', 'implementer', 'reviewer'] });
  const wfB = await writeKeyGraph({ name: 'BetaNS', keys: ['planner', 'implementer', 'reviewer'] });
  await applyExport({ workflowId: wfA.id, destination: 'project', projectDir: dest, slug: 'shared', onConflict: 'overwrite' });
  await assert.rejects(
    applyExport({ workflowId: wfB.id, destination: 'project', projectDir: dest, slug: 'shared', onConflict: 'namespace' }),
    (e) => e.code === 'CONFLICT' && /--slug/.test(e.message),
  );
  assert.match(await readFile(join(dest, '.claude/skills/shared/SKILL.md'), 'utf8'), /AlphaNS/);
  assert.equal(existsSync(join(dest, '.claude/agents/shared-worca-cc-planner.md')), false);
});

test('per-path namespace + kept SKILL.md conflict is refused (no broken export)', async () => {
  const dest = await tmp();
  const wfA = await writeKeyGraph({ name: 'Alpha3', keys: ['planner', 'implementer', 'reviewer'] });
  const wfB = await writeKeyGraph({ name: 'Beta3', keys: ['planner', 'implementer', 'reviewer'] });
  await applyExport({ workflowId: wfA.id, destination: 'project', projectDir: dest, slug: 'shared', onConflict: 'overwrite' });
  const skillPath = join(dest, '.claude/skills/shared/SKILL.md');
  const plannerPath = join(dest, '.claude/agents/worca-cc-planner.md');
  await assert.rejects(
    applyExport({
      workflowId: wfB.id, destination: 'project', projectDir: dest, slug: 'shared',
      resolutions: { [plannerPath]: 'namespace', [skillPath]: 'keep' },
    }),
    (e) => e.code === 'CONFLICT' && /orphaning the namespaced agents/.test(e.message),
  );
  assert.match(await readFile(skillPath, 'utf8'), /Alpha3/);
  assert.equal(existsSync(join(dest, '.claude/agents/shared-worca-cc-planner.md')), false);
});

test("a 'cancel' resolution aborts the export, writing nothing", async () => {
  const dest = await tmp();
  const skillPath = join(dest, '.claude/skills/default/SKILL.md');
  await mkdir(join(dest, '.claude/skills/default'), { recursive: true });
  await writeFile(skillPath, '---\nname: default\n---\nforeign\n', 'utf8');
  await assert.rejects(
    applyExport({ workflowId: 'wf_default', destination: 'project', projectDir: dest, resolutions: { [skillPath]: 'cancel' } }),
    (e) => e.code === 'CANCELLED' && /cancelled/.test(e.message),
  );
  assert.equal(existsSync(join(dest, '.claude/agents')), false, 'nothing written on cancel');
});

test("a 'namespace' resolution on the non-namespaceable SKILL.md is refused", async () => {
  const dest = await tmp();
  await applyExport({ workflowId: 'wf_default', destination: 'project', projectDir: dest, onConflict: 'overwrite' });
  const skillPath = join(dest, '.claude/skills/default/SKILL.md');
  await writeFile(skillPath, (await readFile(skillPath, 'utf8')) + '\nLOCAL EDIT\n', 'utf8');
  await assert.rejects(
    applyExport({ workflowId: 'wf_default', destination: 'project', projectDir: dest, resolutions: { [skillPath]: 'namespace' } }),
    (e) => e.code === 'BAD_REQUEST' && /not valid for/.test(e.message) && /namespaced/.test(e.message),
  );
  assert.match(await readFile(skillPath, 'utf8'), /LOCAL EDIT/);
});

test('a stale plain agent left after namespacing is reported as an orphan', async () => {
  const dest = await tmp();
  const wf = await writeKeyGraph({ name: 'Orphan8', keys: ['planner', 'implementer', 'reviewer'] });
  await applyExport({ workflowId: wf.id, destination: 'project', projectDir: dest, slug: 'orphan8', onConflict: 'overwrite' });
  const plannerPath = join(dest, '.claude/agents/worca-cc-planner.md');
  await writeFile(plannerPath, (await readFile(plannerPath, 'utf8')) + '\nLOCAL EDIT\n', 'utf8');
  const res = await applyExport({
    workflowId: wf.id, destination: 'project', projectDir: dest, slug: 'orphan8',
    resolutions: { [plannerPath]: 'namespace' },
  });
  assert.ok(res.written.some((p) => p.endsWith('orphan8-worca-cc-planner.md')), 'namespaced agent written');
  assert.ok(res.orphans.some((p) => p.endsWith(join(sep, 'agents', 'worca-cc-planner.md'))), 'stale plain planner reported as orphan');
});

test('wf_default re-exports cleanly after a generator change (update, not conflict)', async () => {
  const dest = await tmp();
  await applyExport({ workflowId: 'wf_default', destination: 'project', projectDir: dest, onConflict: 'overwrite' });
  const skillPath = join(dest, '.claude/skills/default/SKILL.md');
  const stampless = '---\nname: default\n---\nOLD GENERATOR OUTPUT\n';
  const hash = 'sha256:' + createHash('sha256').update(stampless, 'utf8').digest('hex');
  const faked =
    '---\nname: default\n---\n' +
    '<!-- worca-cc-export:\nkey: skill:default\nworkflow: wf_default\nversion: 1\n' +
    `updatedAt: 1970-01-01T00:00:00.000Z\ncontentHash: ${hash}\n-->\n\n` +
    'OLD GENERATOR OUTPUT\n';
  await writeFile(skillPath, faked, 'utf8');
  const plan = await planExport({ workflowId: 'wf_default', destination: 'project', projectDir: dest });
  assert.ok(plan.updated.includes(skillPath), 'stale-but-managed wf_default SKILL.md updates cleanly');
  assert.equal(plan.conflicts.some((c) => c.path === skillPath), false, 'not a conflict');
});

test('$-sequences in a workflow name are inserted literally (no $-injection)', async () => {
  const dest = await tmp();
  const evil = "Pay $& then $' now";
  const wf = await writeKeyGraph({ name: evil, keys: ['planner', 'implementer', 'reviewer'] });
  const skillPath = join(dest, '.claude/skills/dollar-test/SKILL.md');
  await applyExport({ workflowId: wf.id, destination: 'project', projectDir: dest, slug: 'dollar-test', onConflict: 'overwrite' });
  assert.ok((await readFile(skillPath, 'utf8')).includes(evil), 'name with $&/$\' appears verbatim');
  const plan = await planExport({ workflowId: wf.id, destination: 'project', projectDir: dest, slug: 'dollar-test' });
  assert.equal(plan.conflicts.length, 0);
  assert.ok(plan.noop.includes(skillPath));
});

test('content change + advanced updatedAt auto-updates stamped files (STORED workflow fixture)', async () => {
  const dest = await tmp();
  const wf = await writeKeyGraph({ name: 'Bumpable', keys: [{ key: 'planner', config: { model: 'opus' } }, 'implementer', 'reviewer'] });
  await applyExport({ workflowId: wf.id, destination: 'project', projectDir: dest, onConflict: 'overwrite' });
  await sleep(10);
  await writeKeyGraph({ id: wf.id, name: 'Bumpable', createdAt: wf.createdAt,
    keys: [{ key: 'planner', config: { model: 'sonnet' } }, 'implementer', 'reviewer'] });
  const plan = await planExport({ workflowId: wf.id, destination: 'project', projectDir: dest });
  assert.ok(plan.updated.some((p) => p.endsWith(join('agents', 'worca-cc-planner.md'))), 'planner md auto-updates');
  assert.equal(plan.conflicts.length, 0);
});

test("a 'keep'-resolved conflict is not reported as outstanding (no apply loop)", async () => {
  const dest = await tmp();
  await applyExport({ workflowId: 'wf_default', destination: 'project', projectDir: dest, onConflict: 'overwrite' });
  const plannerPath = join(dest, '.claude/agents/worca-cc-planner.md');
  const edited = (await readFile(plannerPath, 'utf8')) + '\nLOCAL EDIT\n';
  await writeFile(plannerPath, edited, 'utf8');
  const res = await applyExport({
    workflowId: 'wf_default', destination: 'project', projectDir: dest,
    resolutions: { [plannerPath]: 'keep' },
  });
  assert.equal(res.conflicts.some((c) => c.path === plannerPath), false, 'kept conflict is resolved, not outstanding');
  assert.ok(res.skipped.includes(plannerPath), 'kept file is skipped (not written)');
  assert.equal(res.written.includes(plannerPath), false);
  assert.match(await readFile(plannerPath, 'utf8'), /LOCAL EDIT/, 'kept file left exactly as the user had it');
});
