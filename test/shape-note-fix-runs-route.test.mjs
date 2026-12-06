// test/shape-note-fix-runs-route.test.mjs — POST /api/shape/features/:id/note-fix-runs (ui/routes/shape/note-fix-runs.mjs):
// one fix run per Fix now note that has none, after the last run, recorded on the note; its refusals (each leaves the
// outline, the slice rows and the tickets as they were), what a fresh add wakes, and the Ship gate and the PR finisher
// that wait for it. The forge is stubbed (no real push); a fix run the route starts is a mock run, stopped by the case.
// Boot and fixtures = shape-note-answers-route.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WebSocket } from 'ws';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb } from '../src/core/db.mjs';
import { getTicket } from '../src/core/scheduler.mjs';
import { featureView } from '../src/core/shape/features.mjs';
import { createPrAutoFinisher, prAutoFinisher, setPrAutoFinisher } from '../src/core/pr-auto-finish.mjs';
import { SHIPPING } from '../src/core/shape/ship-lock.mjs';
// A namespace read, so a missing core writer fails only the cases that need it.
import * as VERIFIER from '../src/core/shape/verifier.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { NO_ADO, REMOTES_V, okRun, failRun, ghCalls, git, shipKit } from './helpers/ship-world.mjs';

useTempHome(after, 'worca-shape-note-fix-runs-route-');

let srv, base, wsBase, gitInfo, runs;
const savedMock = process.env.WORCA_MOCK;
const post = (p, b) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });

before(async () => {
  process.env.WORCA_MOCK = '1';
  const mod = await import('../ui/server.mjs');
  ({ server: srv, runs } = mod);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  wsBase = `ws://127.0.0.1:${srv.address().port}/ws`;
  ({ _testing: gitInfo } = await import('../src/core/git-info.mjs'));
  getDb();
});
after(async () => {
  if (srv) {
    await Promise.race([
      new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }),
      new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); }),
    ]);
  }
  if (savedMock === undefined) delete process.env.WORCA_MOCK; else process.env.WORCA_MOCK = savedMock;
});

// ── fixtures: a marked 2-run feature, both runs done, checked clean by the Verifier with the given notes ──────────
let seq = 0;
const nextId = () => `nf${String(++seq).padStart(8, '0')}`;
const AGREED = [{ id: 'R-po-1', text: 'People see it' }, { id: 'R-po-2', text: 'People pin it' }];
const outlineOf = (n) => ({ why: 'because', agreed: AGREED, leftOut: [],
  slices: Array.from({ length: n }, (_, i) => ({ id: `s${i + 1}`, title: `Slice ${i + 1}`, goal: `Goal ${i + 1}`, inScope: [], outOfScope: [],
    acceptance: [], dependsOn: [], estimate: 'M', requirements: [AGREED[i].id] })) });
const plainOutlineOf = (n) => ({ why: 'because', slices: outlineOf(n).slices.map(({ requirements, ...s }) => s) });
const { shipWorld } = shipKit({ nextId, outlineOf });
const { shipWorld: plainWorld, cleanup } = shipKit({ nextId, outlineOf: plainOutlineOf });
after(cleanup);

const CHECK_AT = '2026-01-01T00:00:00.000Z';
const SLOW = 'the import test takes 40 s';
const RETRY = 'the export has no retry';
const NOTES_ONE = "Acknowledge the Verifier's note to ship";
const FIX_HELD = "The feature's pull request waits for you to add the fix run of the Verifier's note 1. Add it from the Ship card; the Verifier checks again once it is built.";
const notes = (...texts) => texts.map((text, i) => ({ id: `note-${i + 1}`, text }));
const db = () => getDb();
const outlineText = (fid) => db().prepare('SELECT outline FROM shape_features WHERE id = ?').get(fid).outline;
const outlineOfFeature = (fid) => JSON.parse(outlineText(fid));
const storedFor = (fid, note = 'note-1') => outlineOfFeature(fid).verify.checks.at(-1).noteAnswers?.[note];
const sliceRows = (fid) => db().prepare('SELECT * FROM shape_feature_slices WHERE feature_id = ? ORDER BY idx').all(fid);
const ticketOf = (fid, idx) => sliceRows(fid).find((r) => r.idx === idx)?.ticket_id;
/** What a refusal must leave as it was: the outline, the slice rows and the number of tickets. */
const everything = (fid) => JSON.stringify([outlineText(fid), sliceRows(fid), db().prepare('SELECT COUNT(*) AS n FROM scheduled_runs').get().n]);

function notedFeature(...texts) {
  const w = shipWorld({ slices: 2, prs: false });
  db().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run(JSON.stringify({ smallRuns: true }), w.pids[0]);
  w.pids.forEach((pid, i) => db().prepare(`INSERT INTO pipeline_steps (pipeline_id, key, status, updated_at) VALUES (?, ?, 'done', ?)`)
    .run(pid, `${i}:n_impl`, `2026-03-0${i + 1}T00:00:00Z`));
  const tip = (pid) => git(w.dir, 'rev-parse', `feat/${pid}`);
  const check = { round: 1, ticketId: null, pipelineId: null, head: { index: 2, pipelineId: w.pids[1] }, headSha: tip(w.pids[1]),
    tips: Object.fromEntries(w.pids.map((p) => [p, tip(p)])), state: 'clean', result: { held: [], gaps: [], ...(texts.length ? { findings: notes(...texts) } : {}) },
    gapRuns: [], extra: 0, fixCycles: 1, at: CHECK_AT };
  db().prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify({ ...outlineOfFeature(w.f.id), verify: { checks: [check] } }), w.f.id);
  return w;
}

/** The forge stub: every argv recorded; `gh pr create` mints PR N. */
function forge(seen = []) {
  let n = 0;
  gitInfo.setRunner((cmd, args) => {
    seen.push([cmd, ...args]);
    if (cmd === 'gh' && args[0] === '--version') return okRun('gh 2.x');
    if (cmd === 'git' && args[0] === 'remote') return okRun(REMOTES_V);
    if (cmd === 'git' && args[0] === 'describe') return failRun('fatal: No names found');
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') return okRun(`https://github.com/me/repo/pull/${++n}\n`);
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'view') return okRun('https://github.com/me/repo/pull/1\n');
    return okRun('');
  });
  return seen;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (done) => { for (let i = 0; i < 250 && !done(); i++) await sleep(20); };
const SETTLED = ['done', 'stopped', 'error', 'paused', 'interrupted'];
/** Ends what a fresh add started: the tickets not fired yet are canceled, and each fired mock run is stopped once it
 *  has its worktree (a mock run would otherwise wait at Clarify and keep the file alive). */
async function quiet() {
  db().prepare("UPDATE scheduled_runs SET status = 'canceled' WHERE status = 'scheduled'").run();
  for (const [runId, e] of [...runs]) {
    if (SETTLED.includes(String(e.status))) continue;
    const ready = () => !!db().prepare('SELECT branch FROM pipelines WHERE id = ?').get(e.pipelineId || '')?.branch?.includes('worktreeDir');
    for (let i = 0; i < 600 && !ready() && !SETTLED.includes(String(e.status)); i++) await sleep(50);
    if (!SETTLED.includes(String(e.status))) await post('/api/stop', { runId });
    for (let i = 0; i < 400 && !SETTLED.includes(String(e.status)); i++) await sleep(25);
  }
}
const t = (name, fn) => test(name, () => withEnv({ ...NO_ADO, WORCA_FLAGS: 'shaperSmallRuns' }, async () => {
  try { await fn(); } finally { await quiet(); gitInfo.reset(); }
}));

const addRuns = (id, body) => post(`/api/shape/features/${id}/note-fix-runs`, body);
const addNotes = (id, ...ids) => addRuns(id, { checkAt: CHECK_AT, notes: ids });
const answer = (id, body) => post(`/api/shape/features/${id}/note-answer`, body);
const acknowledge = (id, body) => post(`/api/shape/features/${id}/acknowledge`, body);
const ship = (id, mode = 'one') => post(`/api/shape/features/${id}/ship`, { mode });
const ok = async (r) => { assert.equal(r.status, 200, await r.clone().text()); return r.json(); };
const say = async (id, value, note = 'note-1') => ok(await answer(id, { checkAt: CHECK_AT, note, answer: value }));
/** The add by the core writer: no route, so no ticket is forced and no run starts. */
const addedByWriter = (fid, ...ids) => {
  assert.equal(typeof VERIFIER.addNoteFixRuns, 'function', 'core verifier exports addNoteFixRuns');
  const r = VERIFIER.addNoteFixRuns(fid, { checkAt: CHECK_AT, notes: ids });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
};
/** The route refuses: `status` and body (`want`, or only its code), and nothing is stored. */
async function refused(id, body, status, want, why) {
  const before = id.startsWith('feat_nope') ? null : everything(id);
  const r = await addRuns(id, body);
  assert.equal(r.status, status, why);
  const got = await r.json();
  if (typeof want === 'string') assert.equal(got.code, want, why);
  else assert.deepEqual(got, want, why);
  if (before !== null) assert.equal(everything(id), before, `${why}: nothing stored`);
}

// ── the route's own module, registration and classification ──────────────────────────────────────────────────────
test('R-arch-11: the route lives in ui/routes/shape/note-fix-runs.mjs, registered in segment 0 right after the note-answer module', async () => {
  const mod = await import('../ui/routes/shape/note-fix-runs.mjs');
  assert.equal(typeof mod.register, 'function');
  const answers = await import('../ui/routes/shape/note-answers.mjs');
  const { SEGMENTS } = await import('../ui/routes/shape/index.mjs');
  const first = SEGMENTS[0].map((m) => m.register);
  assert.ok(first.includes(mod.register), 'registered in segment 0');
  assert.equal(first.indexOf(mod.register), first.indexOf(answers.register) + 1);
});

test('R-sec-1: tools/parity/route-classes.json classifies the note-fix-runs route as probe', () => {
  const classes = JSON.parse(readFileSync(new URL('../tools/parity/route-classes.json', import.meta.url), 'utf8'));
  const row = classes['POST /api/shape/features/:id/note-fix-runs'];
  assert.ok(row, 'the route is listed');
  assert.equal(row.class, 'probe');
  assert.ok(row.reason?.length > 5);
});

// ── the add ──────────────────────────────────────────────────────────────────────────────────────────────────────
t('pressing twice adds two runs, not four: each run\'s goal is its note\'s text and it owns no requirement', async () => {
  forge();
  const w = notedFeature(SLOW, RETRY);
  await say(w.f.id, 'fix');
  await say(w.f.id, 'fix', 'note-2');
  const before = outlineOfFeature(w.f.id);
  const kinds = featureView(w.f.id).requirementKinds;
  const answered = storedFor(w.f.id);
  const body = await ok(await addNotes(w.f.id, 'note-1', 'note-2'));
  assert.deepEqual(Object.keys(body).sort(), ['added', 'smallRuns']);
  assert.deepEqual(body.added, [{ note: 'note-1', index: 3 }, { note: 'note-2', index: 4 }]);
  const stored = outlineText(w.f.id);
  const again = await ok(await addNotes(w.f.id, 'note-1', 'note-2'));
  assert.deepEqual(again.added, []);
  assert.equal(outlineText(w.f.id), stored, 'the second press writes nothing');
  assert.equal(sliceRows(w.f.id).length, 4, 'two more runs, not four');
  const o = outlineOfFeature(w.f.id);
  [SLOW, RETRY].forEach((text, i) => {
    const s = o.slices[2 + i];
    assert.equal(s.title, `Fix the Verifier's note ${i + 1}`, 'the note text stays out of the title');
    assert.ok(s.goal.includes(`\`\`\`text\n${text}\n\`\`\``), s.goal);
    assert.deepEqual(s.requirements, [], 'it owns no requirement');
    assert.deepEqual(s.dependsOn, [before.slices[1].id], 'after the old last run');
  });
  assert.deepEqual(featureView(w.f.id).requirementKinds, kinds);
  assert.deepEqual(storedFor(w.f.id), { ...answered, run: 3 }, 'the run is recorded on the note');
  assert.equal(storedFor(w.f.id, 'note-2').run, 4);
  assert.deepEqual(body.smallRuns.findings.items.map((i) => [i.id, i.answer, i.run]), [['note-1', 'fix', 3], ['note-2', 'fix', 4]]);
  assert.deepEqual([body.smallRuns.findings.open, body.smallRuns.blocked], [0, false]);
});

t('s16 (D13): a fresh add forces the fix run\'s ticket past "Ask me before each run", repaints the feature and the schedules, and wakes no finisher', async () => {
  forge();
  const w = notedFeature(SLOW);
  db().prepare('UPDATE shape_features SET approve_each = 1 WHERE id = ?').run(w.f.id);
  await say(w.f.id, 'fix');
  const woken = [];
  const real = prAutoFinisher();
  const ws = new WebSocket(wsBase);
  const frames = [];
  try {
    ws.on('message', (d) => { try { frames.push(JSON.parse(String(d))); } catch { /* not json */ } });
    await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
    await until(() => frames.some((m) => m.type === 'hello'));
    setPrAutoFinisher({ ...real, onAcceptanceChanged: async (id) => { woken.push(id); } });
    const { added } = await ok(await addNotes(w.f.id, 'note-1'));
    assert.deepEqual(added, [{ note: 'note-1', index: 3 }]);
    // Held by "Ask me before each run" unless Run now forced it: it fired.
    await until(() => getTicket(ticketOf(w.f.id, 3)).status === 'fired');
    assert.equal(getTicket(ticketOf(w.f.id, 3)).status, 'fired', 'Run now, then the tick');
    await until(() => frames.some((m) => m.type === 'shape-feature' && m.id === w.f.id) && frames.some((m) => m.type === 'schedules-changed'));
    assert.ok(frames.some((m) => m.type === 'shape-feature' && m.id === w.f.id), 'the feature repaints');
    assert.ok(frames.some((m) => m.type === 'schedules-changed'), 'the schedules repaint');
    assert.deepEqual(woken, [], 'the feature is no longer ready: the settle path re-checks it');
  } finally { ws.close(); setPrAutoFinisher(real); }
});

t('s16: a repeat adds nothing, stores nothing, forces no ticket and repaints nothing', async () => {
  forge();
  const w = notedFeature(SLOW);
  db().prepare('UPDATE shape_features SET approve_each = 1 WHERE id = ?').run(w.f.id);
  await say(w.f.id, 'fix');
  addedByWriter(w.f.id, 'note-1');
  const before = everything(w.f.id);
  const ws = new WebSocket(wsBase);
  const frames = [];
  try {
    ws.on('message', (d) => { try { frames.push(JSON.parse(String(d))); } catch { /* not json */ } });
    await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
    await until(() => frames.some((m) => m.type === 'hello'));
    await sleep(100);
    frames.length = 0;
    const body = await ok(await addNotes(w.f.id, 'note-1'));
    assert.deepEqual(body.added, []);
    assert.equal(body.smallRuns.findings.items[0].run, 3, 'a repeat still answers the ledger');
    await sleep(150);
    assert.deepEqual(frames.filter((m) => m.type === 'shape-feature' && m.id === w.f.id), []);
  } finally { ws.close(); }
  const ticket = getTicket(ticketOf(w.f.id, 3));
  assert.deepEqual([ticket.forced, ticket.status], [false, 'scheduled']);
  assert.equal(everything(w.f.id), before);
});

// ── refusals ─────────────────────────────────────────────────────────────────────────────────────────────────────
t('R-sec-1: an unknown note id, an older check and a note not on Fix now are refused with nothing stored', async () => {
  forge();
  const w = notedFeature(SLOW, RETRY);
  await say(w.f.id, 'fix');
  await say(w.f.id, 'later', 'note-2');
  await refused(w.f.id, { checkAt: CHECK_AT, notes: ['note-9'] }, 400,
    { code: 'UNKNOWN_NOTE', error: 'note-9 is not a note of this check' }, 'an unknown note id');
  await refused(w.f.id, { checkAt: CHECK_AT, notes: ['note-1', 'note-9'] }, 400,
    { code: 'UNKNOWN_NOTE', error: 'note-9 is not a note of this check' }, 'one unknown id beside a good one');
  await refused(w.f.id, { checkAt: '2025-12-31T00:00:00.000Z', notes: ['note-1'] }, 409,
    { code: 'STALE', error: 'the Verifier checked again: read its notes, then answer' }, 'an older check time');
  await refused(w.f.id, { checkAt: CHECK_AT, notes: ['note-2'] }, 409,
    { code: 'NOT_FIX', error: 'note 2 is not set to Fix before shipping' }, 'a note on Later');
});

t('R-qa-8: no notes, no check time, a wrong shape or more than 32 notes is FIX_INVALID; 32 are read', async () => {
  forge();
  const w = notedFeature(SLOW);
  await say(w.f.id, 'fix');
  const invalid = { code: 'FIX_INVALID', error: 'name the notes and the check you read' };
  for (const body of [{}, { checkAt: CHECK_AT }, { notes: ['note-1'] }, { checkAt: CHECK_AT, notes: [] }, { checkAt: CHECK_AT, notes: 'note-1' },
    { checkAt: CHECK_AT, notes: [1] }, { checkAt: CHECK_AT, notes: ['note-1', '  '] }, { checkAt: 1, notes: ['note-1'] },
    { checkAt: '  ', notes: ['note-1'] }, { checkAt: CHECK_AT, notes: Array(33).fill('note-1') }]) {
    await refused(w.f.id, body, 400, invalid, JSON.stringify(body).slice(0, 120));
  }
  await refused(w.f.id, { checkAt: CHECK_AT, notes: Array(32).fill('note-9') }, 400, 'UNKNOWN_NOTE', '32 notes reach the writer');
});

t('R-sec-1: an unknown feature, the flag off and a feature started without the flag are refused with nothing stored', async () => {
  forge();
  const body = { checkAt: CHECK_AT, notes: ['note-1'] };
  await refused('feat_nope', body, 404, { error: 'unknown feature' }, 'unknown feature');
  const w = notedFeature(SLOW);
  await say(w.f.id, 'fix');
  await withEnv({ WORCA_FLAGS: '-shaperSmallRuns' }, () => refused(w.f.id, body, 409, 'FLAG_OFF', 'the flag off'));
  const plain = plainWorld({ slices: 2, prs: false });
  await refused(plain.f.id, body, 409, 'NOT_SMALL_RUNS', 'started without the flag');
});

t('R-sec-1: while the feature is shipping, and once it shipped, the add is refused with nothing stored', async () => {
  forge();
  const w = notedFeature(SLOW);
  await say(w.f.id, 'fix');
  const body = { checkAt: CHECK_AT, notes: ['note-1'] };
  SHIPPING.add(w.f.id);
  try { await refused(w.f.id, body, 409, { error: 'this feature is already shipping' }, 'a Ship in flight'); }
  finally { SHIPPING.delete(w.f.id); }
  await say(w.f.id, 'accept');
  await ok(await ship(w.f.id));
  await refused(w.f.id, body, 409, { error: 'the feature already shipped' }, 'already shipped');
});

t('s16: a Ship that starts between the route gate and the write answers 409 SHIPPING and stores nothing', async () => {
  forge();
  const w = notedFeature(SLOW);
  await say(w.f.id, 'fix');
  let asked = 0;
  // The first look at the lock is the route's gate (free); from the writer's own look on, the feature is shipping.
  SHIPPING.has = (id) => (id === w.f.id ? ++asked > 1 : Set.prototype.has.call(SHIPPING, id));
  try {
    await refused(w.f.id, { checkAt: CHECK_AT, notes: ['note-1'] }, 409,
      { code: 'SHIPPING', error: 'this feature is shipping: try again when Ship is done' }, 'the lock inside the write');
  } finally { delete SHIPPING.has; }
});

t('R-qa-11: once the run is added, Later, Accept and Acknowledge for that note answer 409 FIX_RUN_ADDED and store nothing', async () => {
  forge();
  const w = notedFeature(SLOW);
  await say(w.f.id, 'fix');
  addedByWriter(w.f.id, 'note-1');
  const before = everything(w.f.id);
  const want = { code: 'FIX_RUN_ADDED', error: 'the fix run of this note is already added' };
  for (const [why, send] of [
    ['Later', () => answer(w.f.id, { checkAt: CHECK_AT, note: 'note-1', answer: 'later' })],
    ['Accept', () => answer(w.f.id, { checkAt: CHECK_AT, note: 'note-1', answer: 'accept' })],
    ['Acknowledge', () => acknowledge(w.f.id, { checkAt: CHECK_AT, note: 'note-1' })],
  ]) {
    const r = await send();
    assert.equal(r.status, 409, why);
    assert.deepEqual(await r.json(), want, why);
  }
  assert.equal(everything(w.f.id), before);
});

// ── the Ship gate and the finisher's hold ────────────────────────────────────────────────────────────────────────
t('R-arch-9: one Fix now note with no run refuses Create PR with today\'s body byte for byte; once its run is added the note is not named', async () => {
  const seen = forge();
  const w = notedFeature(SLOW);
  await say(w.f.id, 'fix');
  const r = await ship(w.f.id);
  assert.equal(r.status, 409);
  assert.equal(await r.text(), JSON.stringify({ error: NOTES_ONE, code: 'FINDINGS_UNACKNOWLEDGED', missing: [], notes: ['note-1'] }));
  addedByWriter(w.f.id, 'note-1');
  const after_ = await ship(w.f.id);
  assert.equal(after_.status, 409, 'the fix run is not built yet');
  assert.notEqual((await after_.json()).code, 'FINDINGS_UNACKNOWLEDGED');
  assert.equal(ghCalls(seen, 'create').length, 0);
});

t('R-qa-9: the finisher holds with text naming the fix run still to add', async () => {
  const seen = forge();
  const w = notedFeature(SLOW);
  await say(w.f.id, 'fix');
  db().prepare("UPDATE shape_features SET pr_open = 'ready', pr_slices = 'one', pr_source = ?, pr_outcome = NULL, created_by = ? WHERE id = ?")
    .run(JSON.stringify({ open: 'project', slices: 'project' }), 'ann@acme.test', w.f.id);
  const setting = JSON.stringify({ open: 'ready', slices: 'one', scope: 'project', featureId: w.f.id, source: { open: 'feature', slices: 'feature' } });
  for (const p of w.pids) db().prepare('UPDATE pipelines SET pr_auto = ? WHERE id = ?').run(setting, p);
  const logs = [];
  const held = await createPrAutoFinisher({ logToRun: (id, level, text) => { logs.push(text); } }).maybeShipOne(w.f.id);
  assert.deepEqual([held?.status, held?.reason, held?.left], ['held', 'findings', 1]);
  assert.deepEqual(logs, [FIX_HELD]);
  assert.equal(ghCalls(seen, 'create').length, 0);
});
