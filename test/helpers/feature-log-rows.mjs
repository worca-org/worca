// test/helpers/feature-log-rows.mjs — one row per source of a flag-started feature's log record (kind, by, at), each with
// the words its writer puts on the audit line. test/shape-feature-log.test.mjs asserts them on the assembler's entries,
// test/shape-feature-history.test.mjs on featureView's `history` key, read from a database.

/** `run`: the run index whose audit trail holds the row (`null`: a Verifier round's own run). */
export const LOG_ROWS = Object.freeze([
  { name: 'clarify answer', source: 'clarify', kind: 'decision', by: 'you', run: 1, actor: 'local',
    text: 'Clarify: questions answered.', facts: { answers: 2 } },
  { name: 'attached agreement', source: 'attached', kind: 'decision', by: 'you', run: 1, actor: 'ann',
    text: 'Attached requirements **agreed** by ann.', facts: { decision: 'approve' } },
  { name: 'Effort by Away mode', source: 'care', kind: 'decision', by: 'away', run: 1, actor: 'night-mode',
    text: "Effort **lean** · Worca's pick **lean** by night-mode.", facts: { decision: 'answered' } },
  { name: 'Effort under --yes', source: 'care', kind: 'decision', by: 'worca', run: 1, actor: null,
    text: "Effort **balanced** · Worca's pick **balanced**." },
  { name: 'requirement picks', source: 'requirement-picks', kind: 'decision', by: 'you', run: 1, actor: 'ann',
    text: 'Approval req-1: 2 decision(s) recorded.', facts: { count: 2, picks: [
      { id: 'D-1', choice: 'a', question: 'Keep the export?', label: 'Keep it', others: ['Drop it'] },
      { id: 'D-2', choice: 'b', question: 'Scope:', label: 'Only the main branch', others: ['Every branch', 'No branch'] },
    ] } },
  { name: 'prototype built', source: 'prototype', kind: 'event', by: 'worca', run: 1, actor: null,
    text: "Prototype built by Design's agents · 2 screens · $2.80." },
  { name: 'Prototype keep by the person', source: 'prototype', kind: 'decision', by: 'you', run: 1, actor: 'ann',
    text: 'Prototype **keep** (remark) by ann.', facts: { decision: 'keep', moment: 'remark' } },
  { name: 'Prototype confirm by Away mode', source: 'prototype', kind: 'decision', by: 'away', run: 1, actor: 'night-mode',
    text: 'Prototype **confirm** (built) by night-mode.', facts: { decision: 'confirm', moment: 'built' } },
  { name: 'Effort copied on re-plan', source: 'care-copy', kind: 'event', by: 'worca', run: 1, actor: null,
    text: "Effort **balanced** · Worca's pick **balanced**." },
  { name: 'Not now', source: 'not-now', kind: 'decision', by: 'you', run: 1, actor: 'local',
    text: 'Chat: Ship card · not now', facts: { card: 'ship' } },
  { name: 'stop answer by the person', source: 'stop', kind: 'decision', by: 'you', run: 2, actor: 'local', qid: 'gate-1',
    text: 'Run 2: another cycle · decided by you', facts: { option: 'another', short: 'another cycle', ask: 'gate', plan: null } },
  { name: 'plan passed its checks', source: 'plan', kind: 'decision', by: 'worca', run: 2, actor: null,
    text: 'Plan approval **approve** (the plan passed its checks).', facts: { decision: 'approve' } },
  { name: 'settled gate', source: 'settled', kind: 'decision', by: 'worca', run: 2, actor: null,
    text: 'Review loop ran out with 2 minor issue(s): accepted · settled by the agents.', facts: { settled: 'gate' } },
  { name: 'settled notes', source: 'settled', kind: 'decision', by: 'worca', run: 2, actor: null,
    text: 'Chat notes went to the Planner with the plan: approved · settled by the agents.', facts: { settled: 'notes' } },
  { name: 'settled concern', source: 'settled', kind: 'decision', by: 'worca', run: 2, actor: null,
    text: "The Implementer's plan concern went back to the Planner: re-planned · settled by the agents.", facts: { settled: 'concern' } },
  { name: 'stopped to ask', source: 'asked', kind: 'event', by: 'worca', run: 2, actor: null, qid: 'gate-2',
    text: 'Run 2: stopped to ask' },
  { name: 'base moved', source: 'base', kind: 'event', by: 'worca', run: 2, actor: null,
    text: 'Base `dev` moved: merged into `worca/c-2` (3 commits).' },
  { name: 'stop answer by Away mode (the Verifier gap line)', source: 'verifier', kind: 'decision', by: 'away', run: null,
    actor: 'night-mode', qid: 'verify-1-x', text: 'Verifier: Gap R-po-1 → fix · decided by Away mode', facts: { gap: 'R-po-1' } },
  { name: 'Verifier answer by the person', source: 'verifier', kind: 'decision', by: 'you', run: null, actor: 'local', qid: 'verify-1-x',
    text: 'Verifier: 1 ships with a gap · decided by you' },
]);

/** The two records that carry their own who and when (not audit rows): a requirement change and a note answer. */
export const CHANGE_RECORD = Object.freeze({ id: 'R-po-3', from: 'a', to: 'b', at: '2026-11-22T15:00:00.000Z', by: 'ann',
  source: { kind: 'chat' }, case: 'finished', run: 2, added: 9 });
export const NOTE_VERIFY = Object.freeze({ checks: [{ round: 1, state: 'clean', gapRuns: [],
  result: { held: ['R-po-1'], gaps: [], findings: [{ id: 'note-1', text: 'the import test takes 40 s' }] },
  noteAnswers: { 'note-1': { answer: 'later', by: 'ann', at: '2026-11-27T14:02:00.000Z' } } }] });

/** The `meta` text a writer stores for a table row; `logMeta` is passed in, so a missing export fails only its tests. */
export const metaTextOf = (logMeta, r) => JSON.stringify(logMeta({ kind: r.kind, by: r.by, source: r.source, run: r.run,
  ...(r.qid ? { qid: r.qid } : {}), ...(r.facts ? { facts: r.facts } : {}) }));
