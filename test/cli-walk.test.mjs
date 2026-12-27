import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { bareRun } from '../src/cli/bare-run.mjs';
import { COMMANDS } from '../src/cli/commands.mjs';
import { getDb } from '../src/core/db.mjs';
import { listProjects } from '../src/core/projects.mjs';
import { getTicket, listTickets } from '../src/core/scheduler.mjs';

useTempHome(after);
const project = templateRepo('cli-walk', { files: { 'a.txt': 'a\n' }, branch: 'main', user: true });

const CLI = fileURLToPath(new URL('../src/cli/worca-cc.mjs', import.meta.url));
const spawned = (...args) => new Promise((resolve) => {
  execFile(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { cwd: project, env: { ...process.env, WORCA_MOCK: '1' }, timeout: 60_000 },
    (err, out, stderr) => resolve({ code: err ? err.code : 0, out, stderr })).stdin.end();
});
async function here(run, ...args) {
  let out = '';
  const io = { out: (line) => { out += `${line}\n`; }, c: (_colour, text) => text, fail: (message) => { throw Object.assign(new Error(message), { refused: true }); } };
  try { return { code: await run(args, io) ?? 0, out }; } catch (err) {
    if (!err.refused) throw err;
    return { code: 2, out };
  }
}
const worca = async (name, ...args) => here(await COMMANDS.get(name).load(), ...args);
const ok = async (answer) => {
  const { code, out, stderr = '' } = await answer;
  assert.equal(code, 0, stderr || out);
  return out;
};

test('the main commands against one home: add, list, run, runs, logs, schedule, remove; a run and a schedule keep everything their flags name', async () => {
  execFileSync('git', ['branch', 'base'], { cwd: project });
  const flags = ['--guardrails', 'secure', '--model', 'claude-haiku-4-5', '--title', 'Walked', '--source-branch', 'base', '--branch', 'walked-work', '--tag', 'area:cli', '--extras', join(project, 'a.txt')];
  await ok(spawned('add', 'walked', '--path', project));
  assert.ok((await ok(spawned('list'))).split('\n').some((line) => line.split('\t').includes('walked')));

  await ok(spawned('--project', project, '--prompt', 'walk the commands', '--mock', '--yes', ...flags));
  const runs = JSON.parse(await ok(worca('runs', '--json')));
  assert.deepEqual(runs.map((r) => [r.status, r.projectKey]), [['done', (await listProjects())[0].key]]);
  const { id } = runs[0];
  assert.deepEqual([runs[0].guardrailsId, runs[0].title, runs[0].sourceBranch, runs[0].branch, runs[0].tags], ['secure', 'Walked', 'base', 'walked-work', ['area:cli']]);
  assert.deepEqual(getDb().prepare('SELECT DISTINCT run_model FROM sub_agents').all().map((r) => r.run_model), ['claude-haiku-4-5']);
  assert.deepEqual(getDb().prepare('SELECT extras_names FROM pipelines').all().map((r) => JSON.parse(r.extras_names)), [['a.txt']]);
  const one = JSON.parse(await ok(worca('runs', id.slice(0, 5), '--json')));
  assert.deepEqual([one.id, one.status], [id, 'done']);
  const log = (await ok(worca('logs', id, '--json'))).trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(log.length > 10 && log.every((line) => line.ts && line.source));

  await ok(here(bareRun, '--project', project, '--prompt', 'walk the commands', '--at', 'tomorrow 02:00', '--yes', '--permission-mode', 'plan', ...flags));
  const [ticket, ...others] = listTickets();
  assert.deepEqual([ticket.status, others.length], ['scheduled', 0]);
  const { request } = getTicket(ticket.id, { withRequest: true });
  assert.deepEqual([request.guardrailsId, request.title, request.sourceBranch, request.featureBranch, request.tags], ['secure', 'Walked', 'base', 'walked-work', ['area:cli']]);
  assert.deepEqual([request.internal.model, request.internal.permissionMode, request.internal.extrasPaths.map((p) => basename(p))], ['claude-haiku-4-5', 'plan', ['a.txt']]);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM pipelines').get().n, 1);
  assert.ok((await ok(worca('schedule', 'list'))).includes(ticket.id.slice(0, 8)));
  await ok(worca('schedule', 'cancel', ticket.id));
  assert.equal((await worca('schedule', 'cancel', ticket.id)).code, 2);
  assert.deepEqual(listTickets(), []);

  await ok(spawned('remove', 'walked'));
  assert.deepEqual([await listProjects(), existsSync(project)], [[], true]);

  assert.equal((await here(bareRun, 'shedule')).code, 2);
  getDb().prepare('INSERT INTO pipelines (id, project_key, target, title, status) VALUES (?, ?, ?, ?, ?)').run(`${id.slice(0, 5)}zzz`, runs[0].projectKey, 'project', 'twin', 'done');
  assert.equal((await worca('runs', id.slice(0, 5))).code, 2);
});
