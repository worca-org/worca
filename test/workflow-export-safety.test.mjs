import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { applyExport } from '../src/core/workflow-export.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

const dirs = [];
const tmp = async () => { const d = tmpDir('wf-exp-sf-'); dirs.push(d); return d; };
after(async () => { await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))); });

test('every written path is under <dest>/.claude', async () => {
  const dest = await tmp();
  const applied = await applyExport({ workflowId: 'wf_default', destination: 'project', projectDir: dest, onConflict: 'overwrite' });
  const root = join(dest, '.claude') + sep;
  assert.ok(applied.written.length > 0);
  for (const p of applied.written) assert.ok(p.startsWith(root), `${p} must be under ${root}`);
});

