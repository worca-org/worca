import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { getDb } from '../src/core/db.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { autoChoice } from '../src/core/run-harness.mjs';
import { _resetSlotsForTests } from '../src/core/exec-env/slots.mjs';
import { _setDockerRunnerForTests, assertHardened, KEPT_CAPS } from '../src/core/exec-env/backends/docker.mjs';
import { createFakeDocker } from '../src/core/exec-env/backends/docker-fake.mjs';
import { defaultImageName } from '../src/core/exec-env/backends/docker-image.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = { skip: process.platform === 'win32' ? 'remote execution is POSIX-only' : false, timeout: 180_000 };
useTempHome(after, 'worca-docker-pipeline-home-');
const userHome = tmpDir('worca-docker-pipeline-user-');
const prevEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL };
const realGitConfig = join(process.env.HOME || '', '.gitconfig');
before(() => {
  if (!process.env.GIT_CONFIG_GLOBAL && existsSync(realGitConfig)) process.env.GIT_CONFIG_GLOBAL = realGitConfig;
  process.env.HOME = userHome; process.env.USERPROFILE = userHome;
});
after(() => {
  for (const [k, v] of Object.entries(prevEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(userHome, { recursive: true, force: true });
});
const scratch = []; after(() => scratch.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = (p) => { const d = tmpDir(p); scratch.push(d); return d; };
const fake = createFakeDocker({ root: tmp('worca-docker-fake-') });
_setDockerRunnerForTests(fake.runner); after(() => _setDockerRunnerForTests(null));

function freshRepo() {
  const dir = templateRepo('docker-pipeline-repo', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' } });
  scratch.push(dir);
  return dir;
}
const rowOf = (id) => getDb().prepare('SELECT id, status, outcome, branch FROM pipelines WHERE id = ?').get(id);
function answerAll(orch) {
  orch.on('question', (q) => setImmediate(() => {
    const payload = q.kind === 'gate' ? { decision: 'continue' } : { answers: (q.questions || []).map((x) => ({ id: x.id, choice: autoChoice(x) })) };
    orch.answer(q.id, payload);
  }));
}
async function runOn(repo, extra = {}) {
  _resetSlotsForTests();
  const orch = createOrchestrator({ projectDir: repo, prompt: 'docker task', claude: { mock: true }, execEnv: 'docker', ...extra });
  answerAll(orch);
  const r = await orch.run();
  return { r, row: rowOf(orch.state.id) };
}
const flagsOf = (args) => {
  const at = args.findIndex((a, i) => i > 0 && !a.startsWith('-') && !['run'].includes(a) && !args[i - 1]?.startsWith('-'));
  return args.slice(1, at).filter((a, i, all) => !(a === '--label' || all[i - 1] === '--label'));
};

test('a Local sandbox (Docker) run: one hardened container, the code comes home without a Git hook that would run on this computer, nothing left behind', POSIX, async () => {
  const from = fake.runs.length;
  const repo = freshRepo();
  const ran = join(repo, '.git', 'hook-ran');
  writeFileSync(join(repo, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 });
  const { r, row } = await runOn(repo);
  assert.equal(r.status, 'done', r.error);
  assert.equal(existsSync(ran), false);
  const runs = fake.runs.slice(from);
  assert.equal(runs.length, 1, 'one container per run');
  const args = runs[0];
  assert.ok(args.includes(defaultImageName()));
  assert.doesNotThrow(() => assertHardened(flagsOf(args)));
  for (const call of fake.calls) {
    assert.ok(!call.some((a) => /docker\.sock/.test(a)), call.join(' '));
    assert.ok(!call.some((a) => /^(-v|--volume|--mount|--privileged|--device)$/.test(a)), call.join(' '));
    const caps = call.flatMap((a, i) => (call[i - 1] === '--cap-add' ? [a] : []));
    assert.ok(caps.every((c) => KEPT_CAPS.includes(c)), caps.join(','));
  }
  const execs = fake.calls.filter((c) => c[0] === 'exec');
  const users = new Set(execs.map((c) => c[c.indexOf('-u') + 1]));
  assert.deepEqual([...users].sort(), ['0:0', '1000:1000', '990:990']);
  for (const c of execs.filter((x) => x[x.indexOf('-u') + 1] === '0:0')) assert.match(c.at(-1), /chown -h user:user/, 'root runs mkdirsScript only');
  assert.equal(JSON.parse(row.outcome).execEnv, 'docker');
  assert.equal(fake.containers.size, 0, 'the container was removed at the end');
  assert.equal(existsSync(join(worcaHome(), 'tmp', 'docker', row.id)), false);
  assert.match(execFileSync('git', ['-C', repo, 'show', `${JSON.parse(row.branch).feature}:src/feature.mjs`], { encoding: 'utf8' }), /\S/);
});

