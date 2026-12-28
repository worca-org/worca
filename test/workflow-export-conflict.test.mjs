import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { applyExport } from '../src/core/workflow-export.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

const dirs = [];
const tmp = async () => { const d = tmpDir('wf-exp-cf-'); dirs.push(d); return d; };
after(async () => { await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))); });

test('an export never writes over a file that Worca did not make or that a person edited since; an unrecognized per-path resolution is skipped too', async () => {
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

  const mine = await tmp();
  const again = () => applyExport({ workflowId: 'wf_default', destination: 'project', projectDir: mine });
  const files = (await again()).written;
  assert.ok(files.some((f) => f.endsWith('workflow.json')) && files.some((f) => f.includes('agents')));
  assert.deepEqual((await again()).written, []);
  const edited = new Map();
  for (const f of files) {
    const text = await readFile(f, 'utf8');
    edited.set(f, f.endsWith('.json') ? JSON.stringify({ ...JSON.parse(text), note: 'mine' }) : `${text}\nMy own line\n`);
    await writeFile(f, edited.get(f), 'utf8');
  }
  const after = await again();
  assert.deepEqual([after.written, after.conflicts.map((c) => c.path).sort()], [[], [...files].sort()]);
  for (const f of files) assert.equal(await readFile(f, 'utf8'), edited.get(f), f);
});

