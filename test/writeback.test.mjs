import { test, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb } from '../src/core/db.mjs';
import { createPipeline } from '../src/core/artifacts.mjs';
import { setMockSourceResponses } from '../src/core/plugin-shim.mjs';
import { writeTicketUpdates } from '../src/core/plugin-config.mjs';
import { retryWriteback } from '../src/core/sources.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
process.env.WORCA_MOCK = '1';
afterEach(() => { setMockSourceResponses(null); });
after(() => { delete process.env.WORCA_MOCK; setMockSourceResponses(null); });

const META = { plugin: 'gh', sourceId: 'issues', taskId: 'T-9', url: 'https://tracker.test/T-9', title: 'Fix login' };
const RESULTS = {
  summary: { filesNew: 2, filesChanged: 3, filesDeleted: 0, linesAdded: 120, linesRemoved: 14, blockingIssues: 1, nitpicks: 2 },
  newFiles: [], changedFiles: [],
  keyThingsToCheck: [{ id: 'check-0', severity: 'major', title: 'unguarded null deref', kind: 'impl', cycle: 1, file: 'src/a.mjs' }],
  nitpicks: [],
};

async function seedDonePluginPipeline(meta = META) {
  const p = await createPipeline(tmpDir('worca-cc-wb-'), {
    promptText: '# Fix login\n\nbody', sourceType: 'plugin', sourceMeta: meta, title: 'Fix login',
  });
  getDb().prepare("UPDATE pipelines SET status = 'done' WHERE id = ?").run(p.id);
  writeFileSync(join(p.dir, 'results.json'), JSON.stringify(RESULTS));
  return p;
}

const TU_RULES = { projects: [{ value: 'SHOP', label: 'Shop' }], rules: [
  { project: '', moment: 'finished', target: { kind: 'category', value: 'done' } },
  { project: 'SHOP', label: 'Shop', moment: 'finished', target: { kind: 'status', value: '10012', label: 'Resolved', category: 'done' } }] };
async function withFlag(on, fn) {
  const was = process.env.WORCA_FLAGS;
  process.env.WORCA_FLAGS = on ? 'ticketUpdates' : '-ticketUpdates';
  try { return await fn(); } finally { if (was === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = was; }
}
const tuMeta = (project, plugin = 'tu-gh') => ({ plugin, sourceId: 'issues', taskId: 'SHOP-7', url: 'https://tracker.test/SHOP-7', title: 'Fix',
  ...(project ? { project } : {}) });

test('Ticket updates: a move only with ticketUpdates and a record; project rule, All projects, a failed run; the note comes back', async () => {
  const calls = [];
  const answer = (args) => (args.move && args.move.status
    ? { moved: { from: 'In Progress', to: args.move.name }, note: `Moved to ${args.move.name}.` } : { moved: null, note: '' });
  setMockSourceResponses({ reportResult: (args) => { calls.push(args); return answer(args); } });
  writeTicketUpdates('tu-gh', 'default', 'issues', TU_RULES);
  await withFlag(true, async () => {
    let p = await seedDonePluginPipeline(tuMeta('SHOP'));
    const { ok, note, moved } = await retryWriteback(p.id);
    assert.deepEqual([ok, !!note, moved], [true, true, { from: 'In Progress', to: 'Resolved' }]);
    assert.deepEqual(calls.at(-1).move, { status: '10012', name: 'Resolved' });
    p = await seedDonePluginPipeline(tuMeta('OPS'));
    assert.deepEqual(await retryWriteback(p.id), { ok: true }, 'an empty note adds nothing');
    assert.deepEqual(calls.at(-1).move, { category: 'done' }, 'no rule for OPS: All projects');
    p = await seedDonePluginPipeline(tuMeta(null));
    await retryWriteback(p.id);
    assert.deepEqual(calls.at(-1).move, { category: 'done' }, 'a row without project (from before this change): All projects');
    p = await seedDonePluginPipeline(tuMeta('SHOP'));
    getDb().prepare("UPDATE pipelines SET status = 'error' WHERE id = ?").run(p.id);
    await retryWriteback(p.id);
    assert.deepEqual(calls.at(-1).move, { none: true }, 'a run that did not finish successfully');
    p = await seedDonePluginPipeline(tuMeta('SHOP', 'tu-none'));
    assert.deepEqual(await retryWriteback(p.id), { ok: true });
    assert.equal('move' in calls.at(-1), false, 'no record: no move');
    setMockSourceResponses({ capabilities: { writeBack: true }, reportResult: (args) => { calls.push(args); return answer(args); } });
    p = await seedDonePluginPipeline(tuMeta('SHOP'));
    await retryWriteback(p.id);
    assert.equal('move' in calls.at(-1), false, 'a connector without ticketUpdates hears no move');
  });
  setMockSourceResponses({ reportResult: (args) => { calls.push(args); return answer(args); } });
  await withFlag(false, async () => {
    const p = await seedDonePluginPipeline(tuMeta('SHOP'));
    await retryWriteback(p.id);
    assert.equal('move' in calls.at(-1), false, 'flag off: no move');
  });
  setMockSourceResponses(null);
});

