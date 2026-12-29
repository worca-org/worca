import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { changes, content, putRows, releasedDatabase, reopen } from './helpers/released-database.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { getDb } from '../src/core/db.mjs';
import { worcaHome } from '../src/core/home.mjs';
import { lookOnceMore } from '../src/core/memory/fresh-start.mjs';
import { addLine, readList } from '../src/core/memory/list.mjs';

useTempHome(after);

const GONE = 'wf_memory_defrag';
const SHOP = 'shop-0a1b2c3d';
const PLANNED = '2099-02-01T02:00:00.000Z';
const DAILY = { freq: 'daily', interval: 1, time: '02:00', tz: 'UTC', anchor: '2026-01-01', end: { type: 'never' } };
const json = JSON.stringify;
const tidy = (more = {}) => ({ workflowId: GONE, memoryScope: 'project', ...more });
const build = (more = {}) => ({ workflowId: 'wf_lean_build', prompt: `Build it, not ${GONE}`, ...more });
const daily = (id, request, more) => ({ id, title: id, status: 'active', rule: DAILY, project_key: SHOP, project_dir: '/repos/shop', request, next_run_at: PLANNED, ...more });
const planned = (id, request, more) => ({ id, title: id, status: 'scheduled', run_at: PLANNED, project_key: SHOP, request, ...more });
const run = (id, workflowId, more) => ({ id, project_key: SHOP, title: id, status: 'paused', resume_point: { workflowId }, stepper: { template: { id: workflowId } }, ...more });

function fillDatabase(db) {
  putRows(db, 'projects', [{ key: SHOP, name: 'Shop', path: '/repos/shop', vcs: 'git' }]);
  putRows(db, 'project_config', [{ project_key: SHOP, active_workflow_id: 'wf_lean_build', extra: { 'sync.beforeRun': 'ff', 'memory.team': true } }]);
  putRows(db, 'run_presets', [{ id: 'preset_tidy', name: 'Tidy', setup: { workflowId: GONE, engine: 'codex' } }, { id: 'preset_build', name: 'Build', setup: build() }]);
  putRows(db, 'schedules', [
    daily('tidy-nightly', tidy()), daily('tidy-by-preset', {}, { status: 'paused', preset_id: 'preset_tidy' }),
    daily('build-nightly', build()), daily('build-paused', build(), { status: 'paused', pause_reason: 'user', next_run_at: null }), daily('build-ended', build(), { status: 'ended' }),
    daily('build-by-preset', {}, { preset_id: 'preset_build' }), daily('unreadable', '{not json'),
    daily('build-on-a-gone-preset', build({ internal: { presetOverrides: ['workflowId'] } }), { preset_id: 'preset_tidy' }),
  ]);
  putRows(db, 'scheduled_runs', [
    planned('tidy-tonight', tidy({ sourceBranch: 'dev' })), planned('tidy-of-schedule', tidy(), { schedule_id: 'tidy-nightly' }),
    planned('build-tonight', build()), planned('build-of-schedule', build(), { schedule_id: 'build-nightly' }), planned('build-after-build', build(), { after_kind: 'ticket', after_id: 'build-tonight' }),
    planned('build-after-tidy', build(), { run_at: '9999-12-31T00:00:00.000Z', after_kind: 'ticket', after_id: 'tidy-tonight' }),
  ]);
  putRows(db, 'automation_rules', [{ id: 'rule_tidy', workflow_id: GONE }, { id: 'rule_build', workflow_id: 'wf_lean_build' }]);
  putRows(db, 'pipelines', [run('tidy-paused', GONE), run('tidy-done', GONE, { status: 'done', resume_point: null }), run('build-paused', 'wf_lean_build')]);
  putRows(db, 'notifications', [{ id: 1, scope: 'schedule', schedule_id: 'build-nightly', severity: 'problem', message: 'Two starts failed.' }]);
}

const EXPECTED = [
  'lost automation_rules rule_tidy', 'lost run_presets preset_tidy',
  'lost schedules tidy-by-preset', 'lost schedules tidy-nightly', 'lost scheduled_runs tidy-of-schedule', 'lost scheduled_runs tidy-tonight',
  'new notifications', 'new pipeline_events', 'new store_meta memory-fresh-start',
  'pipelines tidy-paused resume_point: null', 'pipelines tidy-paused status: stopped', 'pipelines tidy-paused updated_at: now',
  'scheduled_runs build-after-tidy after_id: null', 'scheduled_runs build-after-tidy after_kind: null',
  `scheduled_runs build-after-tidy run_at: ${PLANNED}`, 'scheduled_runs build-after-tidy updated_at: now',
  'schedules build-on-a-gone-preset preset_id: null', `schedules build-on-a-gone-preset request: ${json({ engine: 'codex', ...build(), internal: {} })}`, 'schedules build-on-a-gone-preset updated_at: now',
];

function changedRows(before) {
  const idOf = (table, row) => before[table].find((old) => String(old.row) === row)?.id ?? row;
  return changes(before, getDb()).filter((line) => !line.startsWith('new workflows '))
    .map((line) => line.replace(/^(new (?:notifications|pipeline_events|store_meta memory-fresh-start)).*/, '$1').replace(/: 20\d\d-\S+Z$/, (time) => (time.includes(PLANNED) ? time : ': now'))
      .replace(/^lost (\w+) (\d+)$/, (_, table, row) => `lost ${table} ${idOf(table, row)}`)).sort();
}

function plant(files, dir = worcaHome()) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}
const filesIn = (dir, at = '') => Object.assign({}, ...readdirSync(join(dir, at), { withFileTypes: true }).map((entry) => {
  const path = at ? `${at}/${entry.name}` : entry.name;
  if (entry.isDirectory()) return filesIn(dir, path);
  return entry.isFile() && !path.startsWith('worca-cc.db') ? { [path]: readFileSync(join(dir, path), 'utf8') } : {};
}));

const RUN = `store/${SHOP}/pipelines/01-12-26-login-1a2b3c4d`;
const MOUNTED = '.claude/rules/worca';
const OLD_MEMORY = {
  'memory/global/style.md': 'x', [`memory/projects/${SHOP}/build.md`]: 'x', 'memory/.state/global.json': '{}', 'memory/.history/global/1/style.md': 'x', 'memory/.proposals/r1.json': '{}',
  [`team-memory/projects/${SHOP}/team.json`]: '{}', [`team-memory/projects/${SHOP}/outbox/a.json`]: '{}', 'team-memory/locks/a.lock': '', 'memory-usage/projects/a.json': '{}', 'ask/memory/global/a.md': 'x',
  [`${RUN}/memory/global/style.md`]: 'x', [`${RUN}/memory-loaded/global/style.md`]: 'x', [`${RUN}/memory-loads/a.jsonl`]: '{}', [`${RUN}/memory.json`]: '{"baseline":{},"dirs":[],"mount":null,"rules":null}',
  'store/workspaces/wks-1/pipelines/01-12-26-both-2a2b3c4d/memory/a.md': 'x', [`store/${SHOP}/house-brief.json`]: '{}',
  [`runs/1a2b3c4d/repos/shop/${MOUNTED}/.gitignore`]: '*\n', [`runs/1a2b3c4d/repos/shop/${MOUNTED}/global/style.md`]: 'x', 'scheduled/tidy-nightly/extras/a.txt': 'x',
};
const KEPT = {
  'settings.json': '{"theme":"dark"}', [`store/${SHOP}/house-brief-pins.json`]: '["mine"]', [`${RUN}/results.json`]: '{"memory":{"files":3}}', [`${RUN}/plan.md`]: '# Plan',
  [`store/${SHOP}/pipelines/01-12-26-heap-3a2b3c4d/memory.json`]: '{"heap":12}', 'ask/ask_00000001/photo.txt': 'mine', 'scheduled/build-nightly/extras/a.txt': 'mine',
  'runs/1a2b3c4d/run.json': '{}', 'runs/1a2b3c4d/repos/shop/work.txt': 'unsaved work', 'runs/1a2b3c4d/repos/shop/.claude/rules/own.md': 'mine',
  [`runs/2a2b3c4d/repos/site/${MOUNTED}/house.md`]: 'a folder of the repository itself',
  [`runs/2a2b3c4d/repos/api/${MOUNTED}/.gitignore`]: '*\n', [`runs/2a2b3c4d/repos/api/${MOUNTED}/mine.md`]: 'not from Worca',
};

test('the first start deletes the old memory and what starts Memory defragment, once, and every other file, schedule and planned run stays', async () => {
  const before = releasedDatabase('1.23.2', fillDatabase);
  plant({ ...OLD_MEMORY, ...KEPT });
  await addLine('everywhere', { text: 'A line of the new list.' });
  const newList = Object.fromEntries(Object.entries(filesIn(worcaHome())).filter(([path]) => path.startsWith('memory/everywhere.')));
  assert.equal(Object.keys(newList).length, 2);
  const elsewhere = tmpDir('worca-elsewhere-');
  const mine = { 'mine.md': 'mine', [`${MOUNTED}/.gitignore`]: '*\n', [`${MOUNTED}/global/style.md`]: 'x' };
  plant(mine, elsewhere);
  for (const at of ['memory/global/linked', 'runs/2a2b3c4d/repos/linked']) symlinkSync(elsewhere, join(worcaHome(), at), 'junction');
  const kept = { ...KEPT, ...newList };
  const everything = () => ({ rows: content(getDb()), files: filesIn(worcaHome()), elsewhere: filesIn(elsewhere) });

  assert.deepEqual(changedRows(before), [...EXPECTED].sort());
  assert.deepEqual(everything().files, kept);
  assert.deepEqual(everything().elsewhere, mine);
  assert.deepEqual(readdirSync(join(worcaHome(), 'memory')).sort(), ['everywhere.json', 'everywhere.md']);
  assert.deepEqual(['team-memory', 'memory-usage', 'ask/memory', `${RUN}/memory`].filter((path) => existsSync(join(worcaHome(), path))), []);
  const [told] = content(getDb()).notifications.slice(-1);
  assert.equal(told.message, 'It ran every day at 02:00 for Shop, and every day at 02:00 for Shop. Hindsight now looks after the memory, once a week.');

  const comeBack = { 'memory/global/again.md': 'x', [`${RUN}/memory/again.md`]: 'x' };
  const cache = { [`store/${SHOP}/house-brief.json`]: '{"new":true}' };
  const startAgain = () => { plant({ ...comeBack, ...cache }); putRows(getDb(), 'schedules', [daily('tidy-again', tidy())]); };
  startAgain();
  const second = everything();
  reopen();
  assert.deepEqual(everything(), second, 'a second start deletes nothing');

  lookOnceMore(getDb());
  assert.deepEqual(everything().files, { ...kept, ...cache }, 'the first server looks once more for what an old program wrote meanwhile');
  const standing = ({ schedules, scheduled_runs: tickets }) => [...schedules, ...tickets].map(({ id }) => id).filter((id) => id !== 'tidy-again');
  assert.deepEqual(standing(everything().rows), standing(second.rows));

  putRows(getDb(), 'schedules', [daily('tidy-later', tidy())]);
  plant(comeBack);
  const last = everything();
  reopen();
  lookOnceMore(getDb());
  assert.deepEqual(everything(), last, 'no later start and no later server deletes anything');
  assert.deepEqual(readList('everywhere').lines.map(({ text }) => text), ['A line of the new list.']);
});
