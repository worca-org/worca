// test/shape-note-answers-route.test.mjs — POST /api/shape/features/:id/note-answer (ui/routes/shape/note-answers.mjs):
// one answer per Verifier note on the latest check, its refusals (each leaves the outline byte-equal), what it wakes, and
// the Ship gate and the PR finisher that read it. The forge is stubbed (no real push). Boot = shape-small-runs-ship.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WebSocket } from 'ws';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb } from '../src/core/db.mjs';
import { featurePrSetting } from '../src/core/pr-auto.mjs';
import { createPrAutoFinisher, prAutoFinisher, setPrAutoFinisher } from '../src/core/pr-auto-finish.mjs';
import { SHIPPING } from '../src/core/shape/ship-lock.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { NO_ADO, REMOTES_V, okRun, failRun, ghCalls, git, shipKit } from './helpers/ship-world.mjs';

useTempHome(after, 'worca-shape-note-answers-route-');

let srv, base, wsBase, gitInfo;
const savedMock = process.env.WORCA_MOCK;
const post = (p, b) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });

before(async () => {
  process.env.WORCA_MOCK = '1';
  ({ server: srv } = await import('../ui/server.mjs'));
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
const nextId = () => `na${String(++seq).padStart(8, '0')}`;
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
const notes = (...texts) => texts.map((text, i) => ({ id: `note-${i + 1}`, text }));
const db = () => getDb();
const outlineText = (fid) => db().prepare('SELECT outline FROM shape_features WHERE id = ?').get(fid).outline;
const checkOf = (fid) => JSON.parse(outlineText(fid)).verify.checks.at(-1);
const storedFor = (fid, note = 'note-1') => { const c = checkOf(fid); return [c.acks?.[note], c.noteAnswers?.[note]]; };

/** Replaces the check on record: a clean Verifier check of the head (run 2) at `at`, with `findings`. */
function cleanCheck(w, findings, at = CHECK_AT) {
  const tip = (pid) => git(w.dir, 'rev-parse', `feat/${pid}`);
  const check = { round: 1, ticketId: null, pipelineId: null, head: { index: 2, pipelineId: w.pids[1] }, headSha: tip(w.pids[1]),
    tips: Object.fromEntries(w.pids.map((p) => [p, tip(p)])), state: 'clean', result: { held: [], gaps: [], ...(findings.length ? { findings } : {}) },
    gapRuns: [], extra: 0, fixCycles: 1, at };
  const outline = JSON.parse(outlineText(w.f.id));
  db().prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify({ ...outline, verify: { checks: [check] } }), w.f.id);
}
function notedFeature(...texts) {
  const w = shipWorld({ slices: 2, prs: false });
  db().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run(JSON.stringify({ smallRuns: true }), w.pids[0]);
  w.pids.forEach((pid, i) => db().prepare(`INSERT INTO pipeline_steps (pipeline_id, key, status, updated_at) VALUES (?, ?, 'done', ?)`)
    .run(pid, `${i}:n_impl`, `2026-03-0${i + 1}T00:00:00Z`));
  cleanCheck(w, notes(...texts));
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
const t = (name, fn) => test(name, () => withEnv({ ...NO_ADO, WORCA_FLAGS: 'shaperSmallRuns' }, async () => {
  try { await fn(); } finally { gitInfo.reset(); }
}));

const answer = (id, body) => post(`/api/shape/features/${id}/note-answer`, body);
const say = (id, value, note = 'note-1') => answer(id, { checkAt: CHECK_AT, note, answer: value });
const acknowledge = (id, body) => post(`/api/shape/features/${id}/acknowledge`, body);
const ship = (id, mode = 'one') => post(`/api/shape/features/${id}/ship`, { mode });
const ok = async (r) => { assert.equal(r.status, 200, await r.clone().text()); return r.json(); };
/** The route refuses: `status` and body `want`, and the stored outline is byte-equal. */
async function refused(id, body, status, want, why, send = answer) {
  const before = id.startsWith('feat_nope') ? null : outlineText(id);
  const r = await send(id, body);
  assert.equal(r.status, status, why);
  assert.deepEqual(await r.json(), want, why);
  if (before !== null) assert.equal(outlineText(id), before, `${why}: nothing stored`);
}
const until = async (done) => { for (let i = 0; i < 250 && !done(); i++) await new Promise((r) => setTimeout(r, 20)); };

// ── the route's own module, registration and classification ──────────────────────────────────────────────────────
test('s15 R-arch-4: the route lives in ui/routes/shape/note-answers.mjs, registered in segment 0 after the feature routes', async () => {
  const mod = await import('../ui/routes/shape/note-answers.mjs');
  assert.equal(typeof mod.register, 'function');
  const features = await import('../ui/routes/shape/features.mjs');
  const { SEGMENTS } = await import('../ui/routes/shape/index.mjs');
  const first = SEGMENTS[0].map((m) => m.register);
  assert.ok(first.includes(mod.register), 'registered in segment 0');
  assert.ok(first.indexOf(mod.register) > first.indexOf(features.register), 'after the feature routes');
});

test('s15 R-sec-1: tools/parity/route-classes.json classifies the note-answer route as probe', () => {
  const classes = JSON.parse(readFileSync(new URL('../tools/parity/route-classes.json', import.meta.url), 'utf8'));
  const row = classes['POST /api/shape/features/:id/note-answer'];
  assert.ok(row, 'the route is listed');
  assert.equal(row.class, 'probe');
  assert.ok(row.reason?.length > 5);
});

// ── the three answers ────────────────────────────────────────────────────────────────────────────────────────────
t('s15 R-arch-4: Accept answers 200 with the ledger, stores today\'s acknowledgement and never reads the body\'s by or at', async () => {
  forge();
  const w = notedFeature(SLOW);
  const body = await ok(await answer(w.f.id, { checkAt: CHECK_AT, note: 'note-1', answer: 'accept', by: 'mallory', at: '1999-01-01T00:00:00.000Z' }));
  assert.deepEqual(Object.keys(body), ['smallRuns']);
  const { smallRuns } = body;
  assert.deepEqual([smallRuns.blocked, smallRuns.reason, smallRuns.findings.open], [false, null, 0]);
  assert.equal(smallRuns.findings.items[0].answer, 'accept');
  assert.equal(typeof smallRuns.findings.items[0].ack.at, 'string');
  const [ack, other] = storedFor(w.f.id);
  assert.equal(other, undefined);
  assert.deepEqual(Object.keys(ack), ['by', 'at']);
  assert.notEqual(ack.by, 'mallory');
  assert.notEqual(ack.at, '1999-01-01T00:00:00.000Z');
});

t('s15 R-arch-4: switching an accepted note to Later stores "later", and the note no longer reads as acknowledged', async () => {
  forge();
  const w = notedFeature(SLOW);
  await ok(await say(w.f.id, 'accept'));
  const { smallRuns } = await ok(await say(w.f.id, 'later'));
  const [ack, stored] = storedFor(w.f.id);
  assert.deepEqual([ack, stored?.answer], [undefined, 'later']);
  assert.equal(typeof stored.at, 'string');
  assert.deepEqual([smallRuns.findings.items[0].ack, smallRuns.findings.items[0].answer, smallRuns.findings.open, smallRuns.blocked], [null, 'later', 0, false]);
});

t('s15: Fix now stores "fix", and Ship stays blocked on that note until its run exists', async () => {
  const seen = forge();
  const w = notedFeature(SLOW);
  const { smallRuns } = await ok(await say(w.f.id, 'fix'));
  assert.equal(storedFor(w.f.id)[1]?.answer, 'fix');
  assert.deepEqual([smallRuns.blocked, smallRuns.reason, smallRuns.findings.open, smallRuns.findings.items[0].answer], [true, NOTES_ONE, 1, 'fix']);
  const r = await ship(w.f.id);
  assert.equal(r.status, 409);
  assert.deepEqual(await r.json(), { error: NOTES_ONE, code: 'FINDINGS_UNACKNOWLEDGED', missing: [], notes: ['note-1'] });
  assert.equal(ghCalls(seen, 'create').length, 0);
});

// ── refusals ─────────────────────────────────────────────────────────────────────────────────────────────────────
t('R-sec-1 example: posting the answer "delete", or a note id the check does not have, is refused with no change stored', async () => {
  forge();
  const w = notedFeature(SLOW);
  await refused(w.f.id, { checkAt: CHECK_AT, note: 'note-1', answer: 'delete' }, 400,
    { code: 'UNKNOWN_ANSWER', error: 'answer Accept as it is, Fix before shipping or Follow up later' }, 'the answer "delete"');
  await refused(w.f.id, { checkAt: CHECK_AT, note: 'note-9', answer: 'later' }, 400,
    { code: 'UNKNOWN_NOTE', error: 'note-9 is not a note of this check' }, 'a note the check does not have');
  assert.deepEqual(storedFor(w.f.id), [undefined, undefined]);
  assert.deepEqual(storedFor(w.f.id, 'note-9'), [undefined, undefined]);
});

t('s15 R-sec-1: only accept, fix or later is an answer, and the note and the check must be named', async () => {
  forge();
  const w = notedFeature(SLOW);
  const unknown = { code: 'UNKNOWN_ANSWER', error: 'answer Accept as it is, Fix before shipping or Follow up later' };
  for (const bad of [undefined, null, '', 'ack', 'Later', '__proto__', 'constructor', 1, ['later'], { answer: 'later' }]) {
    await refused(w.f.id, { checkAt: CHECK_AT, note: 'note-1', answer: bad }, 400, unknown, `answer ${JSON.stringify(bad)}`);
  }
  const invalid = { code: 'ANSWER_INVALID', error: 'name the note and the check you read' };
  for (const body of [{}, { checkAt: CHECK_AT, answer: 'later' }, { note: 'note-1', answer: 'later' }, { checkAt: 1, note: 'note-1', answer: 'later' },
    { checkAt: CHECK_AT, note: '  ', answer: 'later' }, { checkAt: CHECK_AT, note: ['note-1'], answer: 'later' }]) {
    await refused(w.f.id, body, 400, invalid, JSON.stringify(body));
  }
});

t('R-arch-4 example: an answer posted against an older check time is refused as Acknowledge refuses it', async () => {
  forge();
  const w = notedFeature(SLOW);
  const old = { checkAt: '2025-12-31T00:00:00.000Z', note: 'note-1' };
  const stale = (verb) => ({ code: 'STALE', error: `the Verifier checked again: read its notes, then ${verb}` });
  await refused(w.f.id, { ...old, answer: 'later' }, 409, stale('answer'), 'an older check time');
  await refused(w.f.id, old, 409, stale('acknowledge'), 'Acknowledge, the same refusal', acknowledge);
  // A new check lands while the person reads: the time they read is now the older one.
  cleanCheck(w, notes(SLOW), '2026-01-02T00:00:00.000Z');
  await refused(w.f.id, { checkAt: CHECK_AT, note: 'note-1', answer: 'accept' }, 409, stale('answer'), 'a check written after it was read');
});

t('J6, D7: Accept all\'s onlyIfUnanswered accept never overwrites an answer committed between its posts (409 ANSWERED)', async () => {
  forge();
  const w = notedFeature(SLOW, RETRY);
  const only = (note) => answer(w.f.id, { checkAt: CHECK_AT, note, answer: 'accept', onlyIfUnanswered: true });
  await ok(await only('note-1'));
  // Another tab puts note 2 on Later before Accept all's second post lands.
  await ok(await say(w.f.id, 'later', 'note-2'));
  const answered = { code: 'ANSWERED', error: 'this note already has an answer' };
  await refused(w.f.id, { checkAt: CHECK_AT, note: 'note-2', answer: 'accept', onlyIfUnanswered: true }, 409, answered, 'a stored later survives');
  assert.equal(storedFor(w.f.id, 'note-2')[1]?.answer, 'later');
  // An accepted note is answered too: a repeat with the field is refused, not a silent no-op.
  await refused(w.f.id, { checkAt: CHECK_AT, note: 'note-1', answer: 'accept', onlyIfUnanswered: true }, 409, answered, 'an accepted note');
  // Without the field an answer still replaces another, as a person's pick does.
  await ok(await say(w.f.id, 'accept', 'note-2'));
  assert.deepEqual(storedFor(w.f.id, 'note-2').map((s) => typeof s?.at), ['string', 'undefined']);
});

t('R-arch-4 example: an Acknowledge posted after the answer changed still works, and the note keeps one answer', async () => {
  forge();
  const w = notedFeature(SLOW);
  await ok(await say(w.f.id, 'later'));
  const { smallRuns } = await ok(await acknowledge(w.f.id, { checkAt: CHECK_AT, note: 'note-1' }));
  assert.deepEqual([smallRuns.blocked, smallRuns.findings.open, smallRuns.findings.items[0].answer], [false, 0, 'accept']);
  const [ack, other] = storedFor(w.f.id);
  assert.equal(typeof ack?.at, 'string');
  assert.equal(other, undefined, 'noteAnswers[note-1] is gone');
});

t('s15 R-arch-8: an unknown feature, the flag off, a feature started without it, and a check with no note are refused', async () => {
  forge();
  const body = { checkAt: CHECK_AT, note: 'note-1', answer: 'later' };
  await refused('feat_nope', body, 404, { error: 'unknown feature' }, 'unknown feature');
  const w = notedFeature(SLOW);
  await withEnv({ WORCA_FLAGS: '-shaperSmallRuns' }, () => refused(w.f.id, body, 409,
    { code: 'FLAG_OFF', error: 'answers need the shaperSmallRuns flag' }, 'the flag off'));
  const plain = plainWorld({ slices: 2, prs: false });
  await refused(plain.f.id, body, 409, { code: 'NOT_SMALL_RUNS', error: 'this feature has no confirmed requirements' }, 'started without the flag');
  const quiet = notedFeature();
  await refused(quiet.f.id, body, 409, { code: 'NO_FINDINGS', error: 'the Verifier left no note to answer' }, 'no note');
});

t('s15 R-arch-8: while the feature is shipping, and once it shipped, an answer is refused', async () => {
  forge();
  const w = notedFeature(SLOW);
  const body = { checkAt: CHECK_AT, note: 'note-1', answer: 'later' };
  SHIPPING.add(w.f.id);
  try { await refused(w.f.id, body, 409, { error: 'this feature is already shipping' }, 'a Ship in flight'); }
  finally { SHIPPING.delete(w.f.id); }
  await ok(await acknowledge(w.f.id, { checkAt: CHECK_AT, note: 'note-1' }));
  await ok(await ship(w.f.id));
  await refused(w.f.id, body, 409, { error: 'the feature already shipped' }, 'already shipped');
});

t('s15: a Ship that starts between the route gate and the write answers 409 SHIPPING and stores nothing', async () => {
  forge();
  const w = notedFeature(SLOW);
  let asked = 0;
  // The first look at the lock is the route's gate (free); from the writer's own look on, the feature is shipping.
  SHIPPING.has = (id) => (id === w.f.id ? ++asked > 1 : Set.prototype.has.call(SHIPPING, id));
  try {
    await refused(w.f.id, { checkAt: CHECK_AT, note: 'note-1', answer: 'later' }, 409,
      { code: 'SHIPPING', error: 'this feature is shipping: try again when Ship is done' }, 'the lock inside the write');
  } finally { delete SHIPPING.has; }
});

// ── what an answer wakes ─────────────────────────────────────────────────────────────────────────────────────────
t('s15: a new answer repaints the feature and wakes the PR finisher; the same answer again does neither and stores nothing new', async () => {
  forge();
  const w = notedFeature(SLOW, RETRY);
  const woken = [];
  const real = prAutoFinisher();
  setPrAutoFinisher({ onAcceptanceChanged: async (id) => { woken.push(id); } });
  const ws = new WebSocket(wsBase);
  const frames = [];
  try {
    ws.on('message', (d) => { try { frames.push(JSON.parse(String(d))); } catch { /* not json */ } });
    await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
    await until(() => frames.some((m) => m.type === 'hello'));
    const repaints = () => frames.filter((m) => m.type === 'shape-feature' && m.id === w.f.id).length;
    await ok(await say(w.f.id, 'later'));
    await until(() => repaints() > 0);
    assert.deepEqual([repaints(), woken], [1, [w.f.id]]);
    const stored = outlineText(w.f.id);
    await new Promise((r) => setTimeout(r, 15));
    const { smallRuns } = await ok(await say(w.f.id, 'later'));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(smallRuns.findings.items[0].answer, 'later', 'a repeat still answers the ledger');
    assert.equal(outlineText(w.f.id), stored, 'the first by and at stand');
    assert.deepEqual([repaints(), woken], [1, [w.f.id]], 'no second repaint, no second wake');
  } finally { ws.close(); setPrAutoFinisher(real); }
});

// ── the Ship gate and the finisher's hold ────────────────────────────────────────────────────────────────────────
t('R-arch-4: one note on Later and nothing else open: Create PR is allowed', async () => {
  const seen = forge();
  const w = notedFeature(SLOW);
  await ok(await say(w.f.id, 'later'));
  await ok(await ship(w.f.id));
  assert.equal(ghCalls(seen, 'create').length, 1);
});

t('s15: one note with no answer beside one on Later: Ship is refused with the existing refusal, naming only the unanswered note', async () => {
  const seen = forge();
  const w = notedFeature(SLOW, RETRY);
  await ok(await say(w.f.id, 'later'));
  const r = await ship(w.f.id);
  assert.equal(r.status, 409);
  assert.deepEqual(await r.json(), { error: NOTES_ONE, code: 'FINDINGS_UNACKNOWLEDGED', missing: [], notes: ['note-2'] });
  assert.equal(ghCalls(seen, 'create').length, 0);
});

/** The feature's PR setting: "One PR for the whole feature", open ready. */
function onePrSetting(w) {
  db().prepare("UPDATE shape_features SET pr_open = 'ready', pr_slices = 'one', pr_source = ?, pr_outcome = NULL, created_by = ? WHERE id = ?")
    .run(JSON.stringify({ open: 'project', slices: 'project' }), 'ann@acme.test', w.f.id);
  const setting = JSON.stringify({ open: 'ready', slices: 'one', scope: 'project', featureId: w.f.id, source: { open: 'feature', slices: 'feature' } });
  for (const p of w.pids) db().prepare('UPDATE pipelines SET pr_auto = ? WHERE id = ?').run(setting, p);
}

t('s15: the finisher holds with text naming the note that misses its answer, and opens the one PR once the route has the answer', async () => {
  const seen = forge();
  const w = notedFeature(SLOW, RETRY);
  await ok(await say(w.f.id, 'later'));
  onePrSetting(w);
  const logs = [];
  const finisher = createPrAutoFinisher({ logToRun: (id, level, text) => { logs.push(text); } });
  const held = await finisher.maybeShipOne(w.f.id);
  assert.deepEqual([held?.status, held?.reason, held?.left], ['held', 'findings', 1]);
  assert.deepEqual(logs, ["The feature's pull request waits for your answer to the Verifier's note 2 (Accept as it is, Fix before shipping or Follow up later). It opens once you answer, or ship it from the Ship card."]);
  assert.equal(ghCalls(seen, 'create').length, 0);
  await ok(await say(w.f.id, 'later', 'note-2'));
  await until(() => featurePrSetting(w.f.id).outcome?.status === 'opened');
  assert.equal(featurePrSetting(w.f.id).outcome.status, 'opened');
  assert.equal(ghCalls(seen, 'create').length, 1);
});

t('s15: the hold of one unanswered note names "note 1"; with the finisher\'s flag stubbed off it reads as before', async () => {
  forge();
  const w = notedFeature(SLOW);
  onePrSetting(w);
  const run = async (deps) => {
    const logs = [];
    db().prepare('UPDATE shape_features SET pr_outcome = NULL WHERE id = ?').run(w.f.id);
    await createPrAutoFinisher({ ...deps, logToRun: (id, level, text) => { logs.push(text); } }).maybeShipOne(w.f.id);
    return logs.join('\n');
  };
  assert.match(await run({}), /your answer to the Verifier's note 1 /);
  // A marked feature with the flag off never reaches the hold (it ships a PR per run), so the stub drops the marker too.
  assert.match(await run({ smallRunsOn: () => false, smallRunsOfFeature: () => false }), /waits for you to acknowledge the Verifier's note\./);
});
