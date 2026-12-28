import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { mountMemory, readFrozenSet, writeFrozenCopies } from '../src/core/memory-sync.mjs';
import { captureProposals, listProposals, approveProposal, rejectProposal, proposalsDir } from '../src/core/memory-proposals.mjs';
import { writeMemory, readMemory, GLOBAL_SCOPE, projectScope } from '../src/core/memory-store.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const cleanup = [];
after(async () => { for (const d of cleanup) await rm(d, { recursive: true, force: true }); });

const NOW = '2026-10-31T10:00:00.000Z';
const RUN = 'run-0001';
const PK = 'shop-0000abcd';
const DIRS = [
  { scope: GLOBAL_SCOPE, rel: 'global', label: 'Global' },
  { scope: projectScope(PK), rel: 'project', label: 'Project shop' },
];

async function tmp(prefix) {
  const d = tmpDir(prefix);
  cleanup.push(d);
  return d;
}

async function fixture() {
  const base = await tmp('worca-prop-');
  const root = join(base, 'store');
  const loaded = join(base, 'run', 'memory-loaded');
  const mount = join(base, 'run', 'memory');
  const rules = join(base, 'cwd', '.claude', 'rules', 'worca');
  await writeMemory(root, GLOBAL_SCOPE, 'testing', 'How the suite runs.\n', { source: 'user', now: NOW });
  await writeMemory(root, projectScope(PK), 'lesson', 'Run npm ci first.\n', { source: 'user', now: NOW });
  await mountMemory({ root, mount: loaded, dirs: DIRS });
  const entries = await readFrozenSet(loaded);
  const baseline = await writeFrozenCopies({ entries, mount, rules, dirs: DIRS });
  const frozenText = (path) => entries.find((e) => e.path === path).text;
  const capture = (o = {}) => captureProposals({ root, runId: RUN, mount, dirs: DIRS, baseline, entries, executionId: 'x:implementer:1', agentKey: 'implementer', now: NOW, ...o });
  return { root, loaded, mount, rules, entries, baseline, frozenText, capture };
}

test('approveProposal: writes the store with source run:<runId>, drops the proposal (the file goes with the last one); one over a note that changed since says so, and a rejected one goes alone', async () => {
  const { root, mount, capture } = await fixture();
  await writeFile(join(mount, 'project', 'ci-trap.md'), 'Pin TZ=UTC in CI.\n');
  await writeFile(join(mount, 'global', 'style.md'), 'Terse commit subjects.\n');
  await capture();
  const items = await listProposals(root, { runId: RUN });
  const ci = items.find((i) => i.name === 'ci-trap');
  const res = await approveProposal(root, ci.id, { now: NOW });
  assert.equal(res.applied, true);
  assert.equal(res.item.id, ci.id);
  assert.deepEqual(res.scope, projectScope(PK));
  const stored = await readMemory(root, projectScope(PK), 'ci-trap');
  assert.equal(stored.meta.source, `run:${RUN}`);
  assert.match(stored.body, /Pin TZ=UTC in CI\./);
  assert.deepEqual((await listProposals(root, { runId: RUN })).map((i) => i.name), ['style'], 'only the approved one is dropped');
  assert.equal(await approveProposal(root, ci.id), null, 'approving it twice finds nothing');
  const st = (await listProposals(root, { runId: RUN }))[0];
  await approveProposal(root, st.id, { now: NOW });
  assert.equal((await readMemory(root, GLOBAL_SCOPE, 'style')).meta.source, `run:${RUN}`);
  assert.equal(existsSync(join(proposalsDir(root), `${RUN}.json`)), false, 'the run\'s file is removed once empty');
  await writeFile(join(mount, 'project', 'lesson.md'), 'Run npm ci twice.\n');
  await writeFile(join(mount, 'global', 'testing.md'), 'How the suite runs now.\n');
  await writeFile(join(mount, 'global', 'new.md'), 'A new note.\n');
  await capture();
  const listed = async () => Object.fromEntries((await listProposals(root, { runId: RUN })).map((i) => [i.name, i.stale]));
  assert.deepEqual(await listed(), { lesson: false, testing: false, new: false });
  await writeMemory(root, projectScope(PK), 'lesson', 'Written by a person meanwhile.\n', { source: 'user', now: NOW });
  await writeMemory(root, GLOBAL_SCOPE, 'new', 'The same name, by a person.\n', { source: 'user', now: NOW });
  assert.deepEqual(await listed(), { lesson: true, testing: false, new: true });
  assert.equal((await rejectProposal(root, (await listProposals(root)).find((i) => i.name === 'new').id)).name, 'new');
  assert.deepEqual(await listed(), { lesson: true, testing: false });
  assert.match((await readMemory(root, GLOBAL_SCOPE, 'new')).body, /by a person/);
  assert.equal(await approveProposal(root, 'not-an-id'), null);
  assert.equal(await approveProposal(root, '0123456789abcdef'), null);
});

