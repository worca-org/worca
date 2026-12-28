import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const run = (script) => spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 60000, cwd: new URL('..', import.meta.url) });

test('the start test and the shell file test add no exit listener of their own', () => {
  const r = run(`
    const files = [];
    const wrap = (name) => { const orig = process[name]; process[name] = function (ev, ...rest) {
      if (ev === 'exit') files.push((new Error().stack.split('\\n').slice(2).find((l) => !l.includes('exit-probe')) || '').trim());
      return orig.call(this, ev, ...rest);
    }; };
    wrap('on'); wrap('addListener');
    await import('./src/core/cli-check.mjs');
    await import('./src/core/shell-file-check.mjs');
    console.log(JSON.stringify(files));`);
  assert.equal(r.status, 0, r.stderr);
  const files = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.ok(files.some((f) => f.includes('script-runner.mjs')), files.join('\n'));
  assert.ok(!files.some((f) => f.includes('cli-check.mjs') || f.includes('shell-file-check.mjs')), files.join('\n'));
});

test('importing the server leaves room for the listeners its start adds', () => {
  const r = run(`
    await import('./ui/server.mjs');
    console.log(JSON.stringify({ n: process.listenerCount('exit'), max: process.getMaxListeners() }));`);
  assert.equal(r.status, 0, r.stderr);
  const { n, max } = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.ok(n + 2 <= max, `${n} exit listeners of ${max}`);
});
