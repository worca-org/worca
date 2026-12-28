import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRunLogWriter, appendRunLog, RUN_LOG_FILE } from '../src/core/run-log.mjs';
import { patchFs } from './helpers/fs-gate.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

function readLines(text) {
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

test('buffers before bind, then flushes the full ordered stream on close', async () => {
  const dir = tmpDir('worca-cc-rlw-');
  try {
    const w = createRunLogWriter({ flushMs: 5 });
    w.push({ source: 'preflight', level: 'info', text: 'before dir', ts: 't0' });
    w.bind(dir);
    for (let i = 0; i < 500; i++) w.push({ source: 'planner', level: 'info', text: `line ${i}`, ts: `t${i}` });
    await w.close();

    const lines = readLines(await readFile(join(dir, RUN_LOG_FILE), 'utf8'));
    assert.equal(lines.length, 501, 'every pushed line persisted, uncapped');
    assert.equal(lines[0].text, 'before dir', 'pre-bind line flushed first');
    assert.equal(lines[1].text, 'line 0');
    assert.equal(lines[500].text, 'line 499', 'append order preserved (serialized chain)');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a slow append to the run log holds the next one back, so the lines land in the order they came', async () => {
  const dir = tmpDir('worca-cc-rlw-');
  const slow = Promise.withResolvers();
  let started = 0;
  const restore = patchFs('open', (orig) => async (...a) => {
    if (++started === 1) await slow.promise;
    return orig(...a);
  });
  try {
    const w = createRunLogWriter({ flushMs: 60000, maxBuffer: 1 });
    w.bind(dir);
    for (const text of ['first', 'second']) w.push({ source: 'a', level: 'info', text, ts: 't' });
    await new Promise(setImmediate);
    assert.equal(started, 1, 'the second append waits for the first');
    slow.resolve();
    await w.close();
    assert.deepEqual(readLines(await readFile(join(dir, RUN_LOG_FILE), 'utf8')).map((l) => l.text), ['first', 'second']);
  } finally {
    slow.resolve();
    restore();
  }
});

test('close() is idempotent, a push after close is a no-op, and close() without bind writes nothing', async () => {
  await checkRows([
    { name: 'push after close is a no-op; second close is safe', run: async () => {
      const dir = tmpDir('worca-cc-rlw-');
      try {
        const w = createRunLogWriter({ flushMs: 5 });
        w.bind(dir);
        w.push({ source: 'a', level: 'info', text: 'kept', ts: 't' });
        await w.close();
        w.push({ source: 'a', level: 'info', text: 'dropped', ts: 't' });
        await w.close();
        const lines = readLines(await readFile(join(dir, RUN_LOG_FILE), 'utf8'));
        assert.deepEqual(lines.map((l) => l.text), ['kept']);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } },
    { name: 'close() with no bind never throws and writes nothing', run: async () => {
      const w = createRunLogWriter();
      w.push({ source: 'x', level: 'info', text: 'no dir', ts: 't' });
      await assert.doesNotReject(w.close());
    } },
  ]);
});

test('a writer whose file cannot be appended to warns once, naming the file, and never rejects', async () => {
  const dir = tmpDir('worca-cc-rlw-');
  const warns = [];
  const realWarn = console.warn;
  console.warn = (...a) => { warns.push(a.join(' ')); };
  try {
    const w = createRunLogWriter({ flushMs: 60000, maxBuffer: 1, fileName: 'gone.ndjson' });
    w.bind(join(dir, 'missing'));
    w.push({ source: 'a', level: 'info', text: 'one', ts: 't' });
    w.push({ source: 'a', level: 'info', text: 'two', ts: 't' });
    await assert.doesNotReject(w.close());
    assert.equal(warns.length, 1, warns.join('\n'));
    assert.match(warns[0], /gone\.ndjson/);
    assert.match(warns[0], /ENOENT/);
    const w2 = createRunLogWriter({ flushMs: 60000, maxBuffer: 1 });
    w2.bind(join(dir, 'missing'));
    w2.push({ source: 'a', level: 'info', text: 'x', ts: 't' });
    await w2.close();
    assert.equal(warns.length, 2, warns.join('\n'));
    assert.match(warns[1], new RegExp(RUN_LOG_FILE.replace('.', '\\.')));
  } finally {
    console.warn = realWarn;
    await rm(dir, { recursive: true, force: true });
  }
});

test('appendRunLog appends one line after the writer closed; a missing dir never rejects', async () => {
  const dir = tmpDir('worca-cc-rlw-');
  try {
    const w = createRunLogWriter({ flushMs: 5 });
    w.bind(dir);
    w.push({ source: 'planner', level: 'info', text: 'run line', ts: 't0' });
    await w.close();
    await appendRunLog(dir, { source: 'pr', level: 'info', text: 'after', ts: 't1' });
    const lines = readLines(await readFile(join(dir, RUN_LOG_FILE), 'utf8'));
    assert.deepEqual(lines.map((l) => l.text), ['run line', 'after']);
    assert.equal(lines[1].source, 'pr');
    await appendRunLog(join(dir, 'nope', 'deeper'), { text: 'x' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
