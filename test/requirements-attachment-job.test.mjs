import * as job from '../src/core/requirements/attachment-job.mjs';
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { useTempHome } from './helpers/temp-home.mjs';
import { createFeature, getAttachment } from '../src/core/requirements/store.mjs';
import { runClaude } from '../src/core/claude-runner.mjs';
import { getDb } from '../src/core/db.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after, 'worca-req-attjob-');
beforeEach(() => { delete process.env.WORCA_MOCK; delete process.env.ORCH_MOCK; delete process.env.WORCA_MOCK_READ_MS; });

const POSIX = { skip: process.platform === 'win32' ? 'the fake claude runs the hook through sh' : false };
const sha = (b) => createHash('sha256').update(b).digest('hex');
const binFile = (name, data, kind, mime) => ({ name, kind, mime, data, bytes: data.length, sha256: sha(data) });
const PDF = Buffer.from('%PDF-1.7\nhello\n');
const pdfFile = (name = 'tickets.pdf', data = PDF) => binFile(name, data, 'binary', 'application/pdf');

function fakeRunner(replies, { gate = null, onCall = null, stream = null, decisions = () => [], numTurns = undefined } = {}) {
  const calls = [];
  const runClaudeImpl = async (opts) => {
    calls.push(opts);
    if (onCall) onCall(opts);
    if (gate) await gate.promise;
    const reply = typeof replies === 'function' ? replies(opts) : replies.shift();
    if (reply instanceof Error) throw reply;
    const text = typeof reply === 'string' ? reply : JSON.stringify(reply);
    for (const raw of stream ? stream(opts) : []) opts.onEvent?.({ type: raw.type, raw });
    opts.onEvent?.({ type: 'result', raw: { type: 'result', total_cost_usd: 0.1, result: text, ...(numTurns ? { num_turns: numTurns } : {}) }, costUsd: 0.1 });
    return { text, ...(opts.readGuard ? { readGuardDecisions: decisions(opts) } : {}) };
  };
  return { calls, runClaudeImpl };
}
const deps = (runner, extra = {}) => ({
  runClaudeImpl: runner.runClaudeImpl, listModels: async () => [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }],
  interviewSlot: () => ({}), userSignIn: () => false, budget: () => ({ blocked: false }), onChange: () => {}, onBriefChange: () => {},
  mockEnabled: () => false, ...extra,
});
const feature = () => createFeature({ scopeType: 'project', scopeKey: 'shop-att1', title: 'Cancel order', description: 'Before it ships' });
const own = (f) => ({ type: 'feature', id: f.seq });
const readDirs = () => { try { return readdirSync(join(worcaHome(), 'tmp', 'requirements')).filter((x) => x.startsWith('att-read-')); } catch { return []; } };

function fakeClaudeBin(runHook) {
  const dir = tmpDir('req-attjob-bin-');
  const bin = join(dir, 'fake-claude.mjs');
  writeFileSync(bin, `#!${process.execPath}
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
const argv = process.argv.slice(2);
const settings = JSON.parse(argv[argv.indexOf('--settings') + 1]);
const { command } = settings.hooks.PreToolUse.find((h) => h.matcher === '*').hooks[0];
const copy = join(process.cwd(), readdirSync(process.cwd())[0]);
const call = { id: 'tu_1', name: 'Read', input: { file_path: copy } };
if (${runHook}) spawnSync('sh', ['-c', command], { input: JSON.stringify({ tool_name: call.name, tool_input: call.input, tool_use_id: call.id }) });
console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', ...call }] } }));
console.log(JSON.stringify({ type: 'result', result: '{"summary":"Read for real."}', total_cost_usd: 0.1, num_turns: 2 }));
`);
  chmodSync(bin, 0o755);
  return { bin, dir };
}

test('a reading whose tool call never passed the guard ends failed and stores nothing; a guarded one is kept', POSIX, async () => {
  const prev = process.env.WORCA_BROKER_URL;
  delete process.env.WORCA_BROKER_URL;
  try {
    for (const [runHook, want] of [[false, ['failed', '']], [true, ['done', 'Read for real.']]]) {
      const f = feature();
      const { bin, dir } = fakeClaudeBin(runHook);
      try {
        const real = { runClaudeImpl: (o) => runClaude({ ...o, bin }) };
        const [row] = job.addAttachments(own(f), [pdfFile(`real-${runHook}.pdf`, Buffer.from(`%PDF-1.7\n${runHook}\n`))], {}, deps(real));
        await job.readsSettled(own(f));
        const a = getAttachment(row.id);
        assert.deepEqual([a.status, a.summary], want, `runHook ${runHook}`);
        assert.equal(a.costUsd, 0.1, 'the cost is booked either way');
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  } finally { if (prev === undefined) delete process.env.WORCA_BROKER_URL; else process.env.WORCA_BROKER_URL = prev; }
  assert.deepEqual(readDirs(), []);
});

test('a replace whose row update fails leaves the old body and row as they were; no temp file is left', async () => {
  const f = feature();
  const [a] = job.addAttachments(own(f), [pdfFile('keep.pdf', Buffer.from('%PDF-1.7\nkeep\n'))], {}, deps(fakeRunner([{ summary: 'Kept.' }])));
  await job.readsSettled(own(f));
  const body = job.attachmentFile(getAttachment(a.id));
  const before = readFileSync(body);
  getDb().exec("CREATE TEMP TRIGGER req_att_down BEFORE UPDATE ON req_attachments BEGIN SELECT RAISE(ABORT, 'attachments down'); END;");
  try {
    assert.throws(() => job.replaceAttachment(own(f), a.id, pdfFile('keep-v2.pdf', Buffer.from('%PDF-1.7\nnew\n')), {}, deps(fakeRunner([]))), /attachments down/);
  } finally { getDb().exec('DROP TRIGGER IF EXISTS req_att_down'); }
  assert.ok(readFileSync(body).equals(before), 'the old body is untouched');
  assert.deepEqual([getAttachment(a.id).name, getAttachment(a.id).status], ['keep.pdf', 'done']);
  assert.deepEqual(readdirSync(job.attachmentsDir()).filter((n) => n.includes('.tmp-')), []);
});

