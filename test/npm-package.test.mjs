import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isolatedHomeEnv } from '../src/core/isolated-home.mjs';
import { npmCommand } from '../src/core/npm-command.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { rmEvenIfStillWrittenTo, tmpDir } from './helpers/tmp.mjs';
import { waitFor } from './helpers/wait.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BUILDS = ['chrome', 'edge', 'firefox'].map((browser) => `extension/dist/${browser}/manifest.json`);
const READ_BY_PATH = ['agents', 'assets', 'scripts', 'skills'];
const PRIVATE = [/^(test|e2e|plans|docs|\.claude)\//, /^extension\/(?!dist\/(chrome|edge|firefox)\/)/, /(^|\/)(node_modules|\.git|\.worca-cc[^/]*)\//,
  /(^|\/)\.env(?!\.example$)[^/]*$/, /(^|\/)(\.npmrc|settings(\.local)?\.json|id_[a-z0-9]+)$/, /\.(zip|tgz|log|pem|key|p12|pfx|db|sqlite3?)(-wal|-shm)?$/];

const output = (file, args, shell = false) => execFileSync(file, args, { cwd: ROOT, shell, encoding: 'utf8', maxBuffer: 1 << 26, stdio: 'pipe' });
function npm(...npmArgs) {
  const { file, args, shell } = npmCommand(npmArgs);
  return output(file, args ?? undefined, shell);
}

function packedFiles() {
  if (!BUILDS.every((build) => existsSync(join(ROOT, build)))) npm('run', 'prepack');
  return JSON.parse(npm('pack', '--dry-run', '--json', '--ignore-scripts', '--offline', '--no-update-notifier'))[0].files.map(({ path }) => path);
}

function unpack(files) {
  const app = realpathSync(tmpDir('worca-package-'));
  for (const file of files) {
    mkdirSync(dirname(join(app, file)), { recursive: true });
    copyFileSync(join(ROOT, file), join(app, file));
  }
  const { dependencies, optionalDependencies } = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'));
  for (const name of Object.keys({ ...dependencies, ...optionalDependencies })) {
    if (!existsSync(join(ROOT, 'node_modules', name))) continue;
    mkdirSync(dirname(join(app, 'node_modules', name)), { recursive: true });
    symlinkSync(join(ROOT, 'node_modules', name), join(app, 'node_modules', name), 'junction');
  }
  return app;
}

async function startServer(t, app) {
  const home = tmpDir('worca-package-home-');
  const child = spawn(process.execPath, [join(app, 'ui/server.mjs')], { cwd: app, env: { ...process.env, ...isolatedHomeEnv(home), WORCA_MOCK: '1', PORT: '0' } });
  t.after(async () => {
    if (child.exitCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); }
    await rmEvenIfStillWrittenTo(home);
  });
  let said = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { said += chunk; });
  await waitFor(() => child.exitCode !== null || said.includes('] listening on '), { timeout: 60_000 });
  assert.equal(child.exitCode, null, said);
  return /\] listening on (http:\/\/[^\s/]+)/.exec(said)[1];
}

async function finishRun(t, base) {
  const post = async (path, body) => (await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  const answersTo = (questions) => questions.map(({ id, options }) => ({ id, choice: options?.[0] || 'yes' }));
  const socket = new WebSocket(`${base.replace('http', 'ws')}/ws`);
  t.after(() => socket.close());
  await once(socket, 'open');
  const ended = new Promise((resolve) => socket.addEventListener('message', ({ data }) => {
    const { type, runId, id, questions = [], status } = JSON.parse(data);
    if (type === 'question') void post('/api/answer', { runId, id, payload: { answers: answersTo(questions) } });
    if (type === 'done') resolve(status);
  }));
  const projectDir = templateRepo('package', { user: true, files: { 'README.md': 'x\n' } });
  const started = await post('/api/run', { projectDir, prompt: 'x', mock: true, workflowId: 'wf_default' });
  assert.ok(started.runId, JSON.stringify(started));
  return ended;
}

test('the npm package runs by itself: it finishes a run, holds what the code reads by path and the three extension builds, and nothing private', { timeout: 240_000 }, async (t) => {
  const files = packedFiles();
  const needed = [...BUILDS, ...output('git', ['ls-files', '-z', ...READ_BY_PATH]).split('\0').filter((file) => file && existsSync(join(ROOT, file)))];
  assert.deepEqual(needed.filter((file) => !files.includes(file)), []);
  assert.deepEqual(files.filter((file) => PRIVATE.some((name) => name.test(file))), []);

  const base = await startServer(t, unpack(files));
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
  assert.equal(await finishRun(t, base), 'done');
});
