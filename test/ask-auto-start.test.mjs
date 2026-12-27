import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAutoStarter } from '../src/core/ask/auto-start.mjs';

const TID = 'ask_00a0c0de';
const CID = 'card_00a0c0de';
const RUN_CARD = Object.freeze({ brief: 'Add roles', workflowId: 'wf_default', title: 'Roles', projectKey: 'shop-1a2b3c4d',
  projectDir: '/p/shop', sourceBranch: 'main', named: [] });

function rig({ door = async () => ({ status: 202, body: { runId: 'run_1' } }), seqDoor = async () => ({ status: 201, body: { id: 'seq_000000000001' } }),
  files = (ids) => ids.map((id) => ({ id, name: `${id}.txt`, path: `/h/ask/${TID}/att/${id}` })), reqs = [], now } = {}) {
  const calls = { run: [], seq: [], patches: [], files: [], reqs: [] };
  const box = { block: { kind: 'card', id: CID, state: 'proposed', card: RUN_CARD, starting: true } };
  const starter = createAutoStarter({
    startRun: (a) => { calls.run.push(a); return door(a, box); },
    startSequence: (a) => { calls.seq.push(a); return seqDoor(a, box); },
    patchCard: (threadId, cardId, patch) => {
      calls.patches.push(patch);
      if (threadId !== TID || cardId !== CID) return null;
      box.block = { ...box.block, ...patch };
      return box.block;
    },
    findCard: (threadId, cardId) => (threadId === TID && cardId === CID ? { message: { id: 'msg_1' }, block: box.block } : null),
    attachmentFiles: (threadId, ids) => { calls.files.push([threadId, ids]); return files(ids); },
    requirementsOf: (threadId, cardId) => { calls.reqs.push([threadId, cardId]); return reqs; },
    ...(now ? { now } : {}),
  });
  const start = (over = {}) => starter.start({ threadId: TID, cardId: CID, tool: 'propose_run', card: RUN_CARD, viewer: 'pat', actor: 'pat', ...over });
  return { starter, start, calls, box };
}
const tick = () => new Promise((r) => setImmediate(r));

test('four proposals handled side by side: three start, the fourth is a card (the try is counted before the start)', async () => {
  const waiting = [];
  const { starter, calls } = rig({ door: () => new Promise((r) => waiting.push(r)) });
  let tries = 0;
  const verdicts = [];
  const starts = [];
  for (let i = 0; i < 4; i += 1) {
    const v = starter.verdict({ threadId: TID, card: RUN_CARD, input: {}, mode: 'auto', origin: 'person', channel: false, readOutside: false, tries });
    verdicts.push(v);
    if (v.start === 'now') { tries += 1; starts.push(starter.start({ threadId: TID, cardId: CID, card: RUN_CARD, viewer: 'pat' })); }
  }
  assert.deepEqual(verdicts.map((x) => x.start), ['now', 'now', 'now', 'card']);
  assert.equal(verdicts[3].code, 'limit');
  await tick();
  assert.equal(calls.run.length, 3, 'three doors asked while none has answered');
  for (const r of waiting) r({ status: 202, body: {} });
  assert.deepEqual(await Promise.all(starts), [{ started: true }, { started: true }, { started: true }]);
  const hourly = [];
  for (let i = 0; i < 8; i += 1) hourly.push(starter.verdict({ threadId: TID, card: RUN_CARD, mode: 'auto', origin: 'person', tries: 0 }).start);
  assert.deepEqual(hourly, ['now', 'now', 'now', 'now', 'now', 'now', 'now', 'card']);
});

test('a run that starts by itself takes the files and the requirements of its message; with a file gone it stays a card that says so', async () => {
  const card = { ...RUN_CARD, attachments: [{ id: 'att_1' }, { id: 'att_2' }] };
  const whole = rig({ reqs: [{ seq: 3 }, { seq: 7 }] });
  assert.deepEqual(await whole.start({ card }), { started: true });
  const [{ body, viewer, extrasFiles }] = whole.calls.run;
  assert.deepEqual([extrasFiles.map((f) => f.id), body.requirements, viewer], [['att_1', 'att_2'], [{ seq: 3 }, { seq: 7 }], 'pat']);
  assert.deepEqual([body.prompt, body.sourceBranch, body.askThreadId, body.askCardId], ['Add roles', 'main', TID, CID]);

  const short = rig({ files: () => null });
  assert.deepEqual(await short.start({ card }), { started: false, code: 'refused' });
  assert.deepEqual([short.calls.run, short.box.block.state, short.box.block.starting], [[], 'proposed', null]);
  assert.match(short.box.block.held.why, /An attached file is no longer in this chat/);
});
