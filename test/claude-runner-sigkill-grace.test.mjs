import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runClaude } from '../src/core/claude-runner.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = { skip: process.platform === 'win32' ? 'trap/exec shim is POSIX sh' : false };

function restore(name, prev) {
  if (prev === undefined) delete process.env[name]; else process.env[name] = prev;
}

test('a stopped agent that ignores the request to end is killed after the grace time', POSIX, async () => {
  const dir = tmpDir('worca-cc-grace-');
  const bin = join(dir, 'fake-claude-wedged.sh');
  writeFileSync(bin, '#!/bin/sh\ntrap "" TERM\nexec sleep 30\n');
  chmodSync(bin, 0o755);
  const prevMock = process.env.WORCA_MOCK;
  const prevGrace = process.env.WORCA_SIGKILL_GRACE_MS;
  delete process.env.WORCA_MOCK;
  process.env.WORCA_SIGKILL_GRACE_MS = '200';
  const ac = new AbortController();
  const t0 = Date.now();
  setTimeout(() => ac.abort(), 300);
  try {
    await assert.rejects(
      runClaude({ cwd: dir, prompt: 'x', bin, signal: ac.signal, onEvent: () => {} }),
      (e) => e.name === 'AbortError',
    );
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 1200, `escalated after ~300+200 ms, got ${elapsed} ms`);
  } finally {
    restore('WORCA_MOCK', prevMock);
    restore('WORCA_SIGKILL_GRACE_MS', prevGrace);
    rmSync(dir, { recursive: true, force: true });
  }
});
