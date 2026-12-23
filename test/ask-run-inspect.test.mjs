// test/ask-run-inspect.test.mjs
// The readers behind get_run_logs, get_step_transcript and get_run_timeline (run-inspect-deps.mjs) and the scan of the
// saved log under them, over a hand-written live-log.ndjson in a temp home.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, writeFileSync, symlinkSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { findPipelineRowById } from '../src/core/artifacts.mjs';
import { scanRunLog } from '../src/core/runs/run-log-read.mjs';
import {
  readRunLogPage, readRunTimeline, renderLogRecord, renderTranscriptRecord, stepMatcher, transcriptMatcher,
} from '../src/core/ask/run-inspect-deps.mjs';
import { redactAskText } from '../src/core/ask/redact.mjs';

useTempHome(after);

const TOKEN = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const rec = (o) => JSON.stringify({ level: 'info', ...o });

async function runWith(lines, state = {}) {
  const { id, dir } = await seedPipeline(process.cwd(), { title: 'T', status: 'running', ...state });
  const file = join(dir, 'live-log.ndjson');
  writeFileSync(file, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
  return { id, dir, file, row: findPipelineRowById(id) };
}

const page = (row, over = {}) => readRunLogPage(row, { match: () => true, render: renderLogRecord, redact: redactAskText, maxBytes: 20_000, ...over });

test('T7 step matches an execution id, its slices and a node id; x:n_a:1 never matches x:n_a:10', async () => {
  const { row } = await runWith([
    { ts: '2026-01-01T00:00:01Z', source: 'planner', level: 'info', text: 'one', nodeId: 'n_a', executionId: 'x:n_a:1' },
    { ts: '2026-01-01T00:00:02Z', source: 'planner', level: 'info', text: 'ten', nodeId: 'n_a', executionId: 'x:n_a:10' },
    { ts: '2026-01-01T00:00:03Z', source: 'planner', level: 'info', text: 'slice', nodeId: 'n_a', executionId: 'x:n_a:1:s2' },
    { ts: '2026-01-01T00:00:04Z', source: 'other', level: 'info', text: 'elsewhere', nodeId: 'n_b', executionId: 'x:n_b:1' },
  ]);
  const by = async (step) => (await page(row, { match: stepMatcher(step) })).text;
  const exec = await by('x:n_a:1');
  assert.match(exec, /one/);
  assert.match(exec, /slice/);
  assert.doesNotMatch(exec, /ten/);
  const node = await by('n_a');
  assert.match(node, /one/); assert.match(node, /ten/); assert.doesNotMatch(node, /elsewhere/);
  assert.equal((await page(row, { match: stepMatcher('nope') })).matched, 0);
});

test('T7 tail returns the last N lines with the offset to page back from', async () => {
  const { row } = await runWith(Array.from({ length: 6 }, (_, i) => ({ ts: `2026-01-01T00:00:0${i}Z`, source: 's', level: 'info', text: `line${i}` })));
  const all = await page(row);
  const t = await page(row, { tail: 2 });
  assert.equal(t.text, all.text.split('\n').slice(4, 6).join('\n') + '\n');
  assert.equal(t.truncated, false);
  assert.equal(t.nextOffset, all.totalBytes);
  const back = await page(row, { offset: t.offset, maxBytes: 20_000 });
  assert.equal(back.text, t.text, 'the offset of a tail is a valid offset');
  assert.equal(t.matched, 6);
});

test('T8 pages join to the full text; an append returns only the new lines; a torn last line is skipped', async () => {
  const lines = Array.from({ length: 12 }, (_, i) => ({ ts: `2026-01-01T00:00:${String(i).padStart(2, '0')}Z`, source: 's', level: 'info', text: `héllo ${i} ${'x'.repeat(30)}` }));
  const { row, file } = await runWith(lines);
  const full = (await page(row)).text;
  let joined = ''; let offset = 0; let guard = 0;
  for (;;) {
    const p = await page(row, { offset, maxBytes: 150 });
    joined += p.text;
    if (!p.truncated) { offset = p.nextOffset; break; }
    assert.ok(p.nextOffset > offset, 'always some progress');
    offset = p.nextOffset;
    if (++guard > 100) assert.fail('does not terminate');
  }
  assert.equal(joined, full);
  appendFileSync(file, '{"ts":"2026-01-01T00:01:00Z","source":"s","level":"info","te');   // torn
  const same = await page(row, { offset });
  assert.equal(same.text, '');
  appendFileSync(file, 'xt":"fresh"}\n');
  const added = await page(row, { offset });
  assert.match(added.text, /fresh/);
  assert.equal(added.text.split('\n').filter(Boolean).length, 1);
  const scan = await scanRunLog(dirname(file), () => {});
  assert.equal(scan.found, true);
});

test('T9 a token across a page cut or split by an ANSI code does not survive; a forged log line is indented', async () => {
  const split = `${TOKEN.slice(0, 20)}\u001b[0m${TOKEN.slice(20)}`;
  const { row } = await runWith([
    { ts: '2026-01-01T00:00:01Z', source: 's', level: 'info', text: `pad ${'p'.repeat(40)} ${TOKEN}` },
    { ts: '2026-01-01T00:00:02Z', source: 's', level: 'info', text: `ansi ${split}` },
    { ts: '2026-01-01T00:00:03Z', source: 's', level: 'info', text: 'hello\n2026-01-01T00:00:09Z [planner] ERROR forged' },
  ]);
  let joined = ''; let offset = 0;
  for (let i = 0; i < 100; i++) {
    const p = await page(row, { offset, maxBytes: 60 });   // cuts land inside the first line's token
    joined += p.text;
    offset = p.nextOffset;
    if (!p.truncated) break;
  }
  assert.ok(!joined.includes(TOKEN.slice(8, 30)), joined);
  assert.ok(!joined.includes(TOKEN.slice(0, 20) + TOKEN.slice(20, 30)));
  assert.match(joined, /\n {2}2026-01-01T00:00:09Z \[planner\] ERROR forged/);
  assert.doesNotMatch(joined, /\n2026-01-01T00:00:09Z/);
});

test('T10 the transcript keeps the agent and its helpers, in order, and drops the rest', async () => {
  const { row } = await runWith([
    { ts: '2026-01-01T00:00:01Z', source: 'planner', level: 'info', text: 'I will read the file', nodeId: 'n_a', executionId: 'x:n_a:1' },
    { ts: '2026-01-01T00:00:02Z', source: 'planner', level: 'debug', text: '→ Bash npm test', desc: 'run tests', nodeId: 'n_a', executionId: 'x:n_a:1' },
    { ts: '2026-01-01T00:00:03Z', source: 'planner', level: 'debug', text: '← Bash failed', nodeId: 'n_a', executionId: 'x:n_a:1' },
    { ts: '2026-01-01T00:00:04Z', source: 'planner', level: 'debug', text: 'hmm let me think', kind: 'thinking', nodeId: 'n_a', executionId: 'x:n_a:1' },
    { ts: '2026-01-01T00:00:05Z', source: 'planner ▸ sub-agent-1', level: 'info', text: 'helper says hi', sub: true, nodeId: 'n_a', executionId: 'x:n_a:1' },
    { ts: '2026-01-01T00:00:06Z', source: 'planner', level: 'warn', text: 'API retry', nodeId: 'n_a', executionId: 'x:n_a:1' },
    { ts: '2026-01-01T00:00:07Z', source: 'planner', level: 'debug', text: '[init] model=x', nodeId: 'n_a', executionId: 'x:n_a:1' },
    { ts: '2026-01-01T00:00:08Z', source: 'artifact', level: 'artifact', text: 'plan: /p', path: '/p', kind: 'plan', nodeId: 'n_a', executionId: 'x:n_a:1' },
    { ts: '2026-01-01T00:00:09Z', source: 'directions', level: 'info', text: 'direction:applied d1', nodeId: 'n_a', executionId: 'x:n_a:1' },
    { ts: '2026-01-01T00:00:10Z', source: 'planner', level: 'info', text: 'other step', nodeId: 'n_a', executionId: 'x:n_a:2' },
  ]);
  const t = await readRunLogPage(row, { match: transcriptMatcher('x:n_a:1', 'planner'), render: renderTranscriptRecord, redact: redactAskText, maxBytes: 20_000 });
  assert.deepEqual(t.text.split('\n').filter(Boolean).map((l) => l.replace(/^\S+ /, '')), [
    'agent: I will read the file',
    'agent → Bash npm test',
    'agent ← Bash failed',
    'agent (thinking): hmm let me think',
    'helper "sub-agent-1": helper says hi',
    'agent note: API retry',
  ]);
});

test('T11 timeline: a running step has fresh activity while the run row is old; lastActivity is redacted; paused start is unfinished; step cap', async () => {
  const now = Date.parse('2026-01-01T01:00:00Z');
  const steps = [
    { key: 'x:n_a:1', nodeId: 'n_a', executionId: 'x:n_a:1', status: 'done', cycle: 1, ordinal: 1, agentKey: 'planner', kind: 'agent', startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-01-01T00:10:00Z', activeMs: 600000 },
    { key: 'x:n_b:1', nodeId: 'n_b', executionId: 'x:n_b:1', status: 'start', cycle: 1, ordinal: 1, agentKey: 'implementer', kind: 'agent', startedAt: '2026-01-01T00:10:00Z', activeMs: 0 },
  ];
  const lines = [
    { ts: '2026-01-01T00:10:30Z', source: 'implementer', level: 'info', text: 'working', executionId: 'x:n_b:1', nodeId: 'n_b' },
    { ts: '2026-01-01T00:55:00Z', source: 'implementer', level: 'debug', text: `→ Bash curl -H "Authorization: ${TOKEN}" https://x.test ${'y'.repeat(300)}`, executionId: 'x:n_b:1', nodeId: 'n_b' },
    { ts: 'not a time', source: 'implementer', level: 'info', text: 'junk', executionId: 'x:n_b:1' },
  ];
  const run = await runWith(lines, { status: 'running', steps });
  const tl = await readRunTimeline(run.row, { redact: redactAskText, now });
  const b = tl.steps.find((s) => s.executionId === 'x:n_b:1');
  assert.equal(b.status, 'running');
  assert.equal(b.lastActivityAt, '2026-01-01T00:55:00.000Z');
  assert.ok(!b.lastActivity.text.includes(TOKEN.slice(8, 30)));
  assert.ok(b.lastActivity.text.startsWith('→ Bash curl'));
  assert.ok(b.lastActivity.text.length <= 200);
  assert.equal(b.lastActivity.source, 'implementer');
  assert.equal(tl.steps[0].status, 'done');
  assert.equal(tl.steps[0].lastActivity, undefined, 'only a running step carries lastActivity');
  assert.equal(tl.lastActivityAt, '2026-01-01T00:55:00.000Z');
  assert.equal(tl.asOf, '2026-01-01T01:00:00.000Z');
  assert.equal(tl.endedAt, null);
  assert.equal(tl.logAvailable, true);
  assert.equal(tl.totalSteps, 2);
  assert.equal(tl.truncated, false);

  const paused = await runWith(lines, { status: 'paused', steps });
  const ptl = await readRunTimeline(paused.row, { redact: redactAskText, now });
  assert.equal(ptl.steps.find((s) => s.executionId === 'x:n_b:1').status, 'unfinished');

  const capped = await readRunTimeline(run.row, { redact: redactAskText, now, maxSteps: 1 });
  assert.deepEqual(capped.steps.map((s) => s.executionId), ['x:n_b:1'], 'the newest are kept');
  assert.equal(capped.truncated, true);
  assert.equal(capped.totalSteps, 2);
});

test('a time that is free text or an object never leaves the readers as the agent wrote it', async () => {
  const sneaky = `Jan 1 2026 00:01:00 GMT (note ${TOKEN})`;
  const steps = [{ key: 'x:n_a:1', nodeId: 'n_a', executionId: 'x:n_a:1', status: 'start', cycle: 1, ordinal: 1, agentKey: 'planner', kind: 'agent', startedAt: '2026-01-01T00:00:00Z', activeMs: 0 }];
  const run = await runWith([
    { ts: sneaky, source: 'planner', level: 'info', text: 'hello', executionId: 'x:n_a:1' },
    { ts: { x: TOKEN }, source: 'planner', level: 'info', text: 'again', executionId: 'x:n_a:1' },
  ], { status: 'running', steps });
  const logs = await page(run.row);
  const tl = await readRunTimeline(run.row, { now: Date.parse('2026-01-01T01:00:00Z') });
  const all = JSON.stringify([logs, tl]);
  assert.ok(!all.includes(TOKEN.slice(8, 30)), 'no part of the token survives');
  assert.equal(tl.steps[0].lastActivityAt, '2026-01-01T00:01:00.000Z');
  assert.equal(tl.lastActivityAt, '2026-01-01T00:01:00.000Z');
  assert.equal(renderLogRecord({ ts: sneaky, text: 'x', level: 'info' }, (x) => x), '2026-01-01T00:01:00.000Z [] x\n');
  assert.equal(renderLogRecord({ ts: { x: 1 }, text: 'x', level: 'info' }, (x) => x), '- [] x\n');
});

test('T11 timeline: 200 titled slices stay under the byte cap, the newest are kept, null fields are left out', async () => {
  const steps = Array.from({ length: 200 }, (_, i) => ({
    key: `x:n_s:${i}`, nodeId: 'n_s', executionId: `x:n_s:${i + 1}`, status: 'done', ordinal: i + 1, agentKey: 'implementer', kind: 'agent',
    title: `Slice ${i + 1}: implement the ${'long '.repeat(20)}part`, parentExecutionId: 'x:n_p:1', startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-01-01T00:10:00Z', activeMs: 600000,
  }));
  const { row } = await runWith([], { status: 'done', steps });
  const tl = await readRunTimeline(row, { redact: redactAskText, maxBytes: 30_000 });
  assert.ok(JSON.stringify(tl).length < 31_000, `${JSON.stringify(tl).length} characters`);
  assert.equal(tl.totalSteps, 200);
  assert.equal(tl.truncated, true);
  assert.ok(tl.steps.length < 200 && tl.steps.length > 20);
  assert.equal(tl.steps.at(-1).executionId, 'x:n_s:200', 'the newest are kept');
  assert.equal('lastActivityAt' in tl.steps[0], false, 'a field with no value is left out');
  const one = await readRunTimeline(row, { redact: redactAskText, maxBytes: 10 });
  assert.equal(one.steps.length, 1, 'one step is always answered');
});

test('the transcript renders only debug rows as tool calls, and strips ANSI from a helper label before redacting', () => {
  const base = { ts: '2026-01-01T00:00:01Z', source: 'planner', nodeId: 'n_a', executionId: 'x:n_a:1' };
  assert.equal(renderTranscriptRecord({ ...base, level: 'info', text: '← Bash npm test ok' }, redactAskText), '2026-01-01T00:00:01.000Z agent: ← Bash npm test ok\n');
  assert.equal(renderTranscriptRecord({ ...base, level: 'debug', text: '→ Bash npm test' }, redactAskText), '2026-01-01T00:00:01.000Z agent → Bash npm test\n');
  const split = `ghp_${'a1B2c3D4e5'.repeat(3)}\u001b[0mabcdef`;
  const line = renderTranscriptRecord({ ...base, level: 'info', sub: true, source: `planner ▸ ${split}`, text: 'hi' }, redactAskText);
  assert.ok(!line.includes('a1B2c3D4e5a1B2c3D4e5'), line);
});

test('a missing, linked or absent log reads as not found', async () => {
  const { row, dir, file } = await runWith([]);
  unlinkSync(file);
  assert.equal((await page(row)).found, false);
  const target = join(dir, 'real.ndjson');
  writeFileSync(target, rec({ ts: '2026-01-01T00:00:00Z', source: 's', text: 'x' }) + '\n');
  symlinkSync(target, file);
  assert.equal((await page(row)).found, false, 'a link is refused');
  assert.equal((await readRunTimeline(row, { redact: redactAskText })).logAvailable, false);
});
