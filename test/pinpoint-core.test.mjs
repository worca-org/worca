import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { runPinpoint, pinpointCwd } from '../src/core/pinpoint.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const scratch = tmpDir('pinpoint-');
after(() => rm(scratch, { recursive: true, force: true }));

function fakeRun({ events = [], text = '' } = {}) {
  const calls = [];
  const run = async (o) => {
    calls.push(o);
    for (const e of events) o.onEvent(e);
    return { text };
  };
  return { run, calls };
}
const delta = (t) => ({ raw: { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } } } });

test('asking about a marked text starts a model with no tools, no MCP and a scrubbed env', async () => {
  const { run, calls } = fakeRun({ events: [delta('It lets '), delta('requests through.')], text: 'It lets requests through.' });
  const got = [];
  const out = await runPinpoint({ action: 'explain', quote: 'fails open', context: '', surface: 'chat', source: '' }, { cwd: pinpointCwd(scratch), model: 'claude-haiku', run, onDelta: (t) => got.push(t) });
  assert.deepEqual(got, ['It lets ', 'requests through.']);
  assert.deepEqual(out, { text: 'It lets requests through.' });
  const o = calls[0];
  assert.deepEqual(o.tools, []);
  assert.deepEqual(o.allowedTools, []);
  assert.equal(o.strictMcpConfig, true);
  assert.equal(o.envScrub, true);
  assert.equal(o.disableSlashCommands, true);
  assert.equal(o.permissionMode, 'dontAsk');
});

