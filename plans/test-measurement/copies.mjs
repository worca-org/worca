// Two temporary copies of the code, with the old and the small suite, and what we do in them.
// Never touches your checkout, your settings, a branch or GitHub. The copies are removed at the end.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';

const PREFIX = 'worca-measure-';
const TMP = realpathSync(tmpdir());
let child = null;

const remove = (dir) => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

// Ends the suite that is running, with everything it started.
function endChild() {
  if (!child) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
  else child.kill('SIGTERM');
}

// The tests get no keys or tokens. The old suite may take three hours and does not wait for another suite on this machine.
function testEnv(home) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, WORCA_HOME: home, WORCA_TEST_NO_LOCK: '1', WORCA_TEST_SUITE_TIMEOUT_MIN: '180' };
  for (const k of Object.keys(env)) if (/^(CLAUDE|ANTHROPIC_|OPENAI_|GH_|GITHUB_|AZURE_|AWS_|SSH_)|(TOKEN|SECRET|PASSWORD|_KEY|_PAT)$/i.test(k)) delete env[k];
  return env;
}

const must = (command, args, cwd) => {
  const r = spawnSync(command, args, { cwd, encoding: 'utf8', shell: process.platform === 'win32' && command === 'npm', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`${command} ${args.join(' ')}\n${(r.stderr || r.stdout || String(r.error)).slice(-800)}`);
  return r.stdout.trim();
};

export async function withCopies({ repo, oldSha, smallSha }, work) {
  const old6h = (d) => d.startsWith(PREFIX) && Date.now() - statSync(join(TMP, d)).mtimeMs > 6 * 3600_000;
  for (const d of readdirSync(TMP).filter(old6h)) remove(join(TMP, d));
  const root = mkdtempSync(join(TMP, PREFIX));
  process.on('exit', () => remove(root));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {
    if (!child) process.exit(130);
    console.log('Stopping and cleaning up…');
    child.once('close', () => process.exit(130)); setTimeout(() => process.exit(130), 15000);
    endChild();
  });
  const [old, small, home] = ['old', 'small', 'home'].map((n) => join(root, n));
  console.log('Making two temporary copies…');
  for (const [dir, sha] of [[old, oldSha], [small, smallSha]]) {
    must('git', ['clone', '-q', '--shared', '--no-checkout', repo, dir]);
    must('git', ['remote', 'remove', 'origin'], dir);
    must('git', ['checkout', '-q', '--detach', sha], dir);
    must('npm', ['ci', '--no-audit', '--no-fund'], dir);
    // node-pty's macOS package ships this file without the mark, and then no terminal opens.
    const helper = join(dir, 'node_modules/node-pty/prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper');
    if (existsSync(helper)) chmodSync(helper, 0o755);
  }
  return work({ old, small, home });
}

const busy = () => cpus().reduce((n, c) => n + c.times.user + c.times.sys + c.times.nice + c.times.irq, 0);

// Runs test files, or the whole suite when none are named. Computer time counts everything the machine does meanwhile.
export async function runTests(dir, home, files = [], tick) {
  mkdirSync(home, { recursive: true });
  const [from, busyFrom] = [Date.now(), busy()];
  child = spawn(process.execPath, ['tools/test.mjs', ...files], { cwd: dir, env: testEnv(home) });
  let out = '';
  for (const s of [child.stdout, child.stderr]) { s.setEncoding('utf8'); s.on('data', (d) => { out += d; }); }
  const timer = tick && setInterval(() => tick(Math.round((Date.now() - from) / 60000)), 60000);
  const code = await new Promise((ok, no) => { child.on('error', no); child.on('close', ok); });
  clearInterval(timer); child = null;
  out = out.replace(/\x1b\[[0-9;]*m/g, '').replaceAll(dir, '').replaceAll('\\', '/');
  const red = [...new Set([...out.matchAll(/✖ (.*)/g)].map((m) => m[1].replace(/\s*\([\d.]+ms\).*/, '').trim()).filter((n) => n && n !== 'failing tests:'))];
  const tests = Number([...out.matchAll(/ℹ tests (\d+)/g)].at(-1)?.[1] ?? 0);
  if (!tests || (code !== 0 && !red.length)) throw new Error(`the tests did not run to the end:\n${out.slice(-800)}`);
  const skipped = Number([...out.matchAll(/ℹ skipped (\d+)/g)].at(-1)?.[1] ?? 0);
  return { tests, skipped, red, minutes: (Date.now() - from) / 60000, computerMinutes: (busy() - busyFrom) / 60000 };
}

// The small setup also has a check script. Its rule for comments says nothing about a bug.
function checks(dir, home) {
  const r = spawnSync(process.execPath, ['tools/check.mjs'], { cwd: dir, encoding: 'utf8', env: { ...testEnv(home), CHECK_BASE: 'HEAD' } });
  if (!/ {2}tests|FAIL tests/.test(r.stdout)) throw new Error(`tools/check.mjs did not run:\n${r.stderr.slice(-400)}`);
  return [...r.stdout.matchAll(/^FAIL (\w+)/gm)].map((m) => m[1]).filter((n) => n !== 'comments').map((n) => `npm run check: ${n}`);
}

// Puts each saved bug back into both copies and sees which suite goes red.
export async function replayAll({ replay, patches, wholeSuite = null }, { old, small, home }) {
  const red = async (dir, files) => (await runTests(dir, home, files)).red;
  const idOf = (b) => b.issue ?? b.pr; const patchOf = (b) => join(patches, `${idOf(b)}.patch`);
  const put = (dir, b) => must('git', ['apply', patchOf(b)], dir);
  const reset = () => { for (const dir of [old, small]) { must('git', ['checkout', '-q', '.'], dir); must('git', ['clean', '-fdq'], dir); } };
  const settle = (b, caught) => {
    const state = caught.length ? 'caught' : 'missed';
    b.first ??= state;
    if (!(state === 'missed' && b.now === 'accepted')) b.now = state;
    b.caughtBy = caught[0] ?? '';
    console.log(`#${idOf(b)}: ${state}`);
  };
  const quiet = [];
  for (const b of replay) {
    if (!existsSync(patchOf(b)) || !b.proofTests?.length || !b.smallTests?.length) continue;
    try {
      if ((await red(old, b.proofTests)).length || (await red(small, b.smallTests)).length) throw new Error('red before the bug is put back');
      put(old, b); put(small, b);
      const proof = await red(old, b.proofTests);
      if (!proof.length) throw new Error('the old test stays green, so the bug is not really back');
      b.proof = `Old suite, red with the bug: ${proof[0]}`;
      let caught = await red(small, b.smallTests);
      if (!caught.length) caught = checks(small, home);
      if (caught.length) settle(b, caught); else { quiet.push(b); console.log(`#${idOf(b)}: not noticed by the closest tests`); }
    } catch (e) { console.log(`#${idOf(b)}: no result, ${e.message}`); }
    reset();
  }
  if (!quiet.length) return;
  // A miss counts only against the whole small suite, without the tests that are red anyway.
  console.log(`Putting these ${quiet.length} back together, against the whole small suite…`);
  wholeSuite ??= await red(small, []);
  const whole = async (bugs) => {
    for (const b of bugs) put(small, b);
    let names = (await red(small, [])).filter((n) => !wholeSuite.includes(n));
    // Only a test that is red twice counts: one can fail by chance on a busy machine.
    if (names.length) { const again = await red(small, []); names = names.filter((n) => again.includes(n)); }
    reset();
    return names;
  };
  let together = null;
  try { together = await whole(quiet); } catch (e) { reset(); console.log(`They do not run together: ${e.message.split('\n')[0]}`); }
  if (together && !together.length) { for (const b of quiet) settle(b, []); return; }
  if (together) console.log(`Red together: ${together.join(' | ')}\nChecking one by one…`);
  for (const b of quiet) {
    try { settle(b, await whole([b])); } catch (e) { reset(); console.log(`#${idOf(b)}: no result, ${e.message}`); }
  }
}
