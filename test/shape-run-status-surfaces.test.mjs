// test/shape-run-status-surfaces.test.mjs — Shaper small runs s5 (R-qa-6, R-arch-1): one server state, four surfaces.
// The real 16-run feature (test/helpers/shape-sixteen-runs.mjs) is walked through six states, and the Chat card rows,
// the feature page rows, the Runs list member rows and the run page head must show the same word and mark for each run
// (test/helpers/shape-surfaces.mjs reads each from its real builder).
import { test, after, afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { withEnv as withEnvVars } from './helpers/with-env.mjs';
import { getDb } from '../src/core/db.mjs';
import { getTicket, predecessorState } from '../src/core/scheduler.mjs';
import { listRunGroups } from '../src/core/run-groups.mjs';
import { sliceGateState, createSliceFeature, featureView } from '../src/core/shape/features.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { execFileSync } from 'node:child_process';
import { featureStateLine } from '../ui/public/shape/feature-card.mjs';
import { memberStatusOf } from '../src/shared/shape/run-status.mjs';
// Slice 7: a namespace read, so a missing new export fails only the reads that need it.
import * as runAgents from '../src/shared/shape/run-agents.mjs';
import { buildRunsModel, groupRow, listLine, renderRunsList } from '../ui/public/runs-list.mjs';
import { applyFlags } from '../ui/public/flags.mjs';
import { reviewFix, workingGroup, historyOf } from './helpers/shape-working-states.mjs';
import { SIXTEEN_RUN_LINKS, startable } from './helpers/shape-sixteen-runs.mjs';
import { WALKED, walked, walkWorld, groupItem, cardStatus, pageStatus, sidebarStatus, runPageStatus, headRead, cardHost, pageHost, headLine, rowLine, NOW } from './helpers/shape-surfaces.mjs';
import { readStyleCss } from '../src/core/read-style-css.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after, 'worca-shape-surfaces-');
const trackDom = useDomRelease(afterEach);
const root = tmpDir('worca-shape-surfaces-proj-');
after(() => rmSync(root, { recursive: true, force: true }));
before(() => { getDb(); });

const ON = { WORCA_FLAGS: 'shaperSmallRuns' };
const RUNS = SIXTEEN_RUN_LINKS.map((l) => l.run);
const NEXT = /^next( · small change run)?$/;
const doc = () => trackDom(new JSDOM('<!doctype html><body></body>')).window.document;
const sorted = (m) => [...m.keys()].sort((a, b) => a - b);

/** The three row surfaces carry data-mark; the run page head does not. */
const ROW_SURFACES = ['card', 'page', 'sidebar'];
const HELD_WORD = 'Answered · continues after run 3';
/** The old bare words: "after run 3" that does not follow "continues ". */
const BARE_AFTER = /(?<!continues )after run 3/;
/** The card options of a walked world: run 1's real pipeline and the whole featureView payload. */
const cardOf = (w) => ({ own: w.own, view: w.view });
/** What app.js paintRunHead hands the head beside the status: the description of a live member's snapshot. */
const workOf = (m) => (m.snap ? runAgents.runWorking?.(m.snap) ?? null : null);
/** A live run's stage word: the run page head says it, the detail sitting beside it. */
const stageOf = (line) => line.split(' · ')[0];
/** The four surfaces' reads of one walked world: {card, page, sidebar, run}, each Map run → {word, dot, mark, text}. */
function surfaces(w) {
  const card = cardStatus(doc(), w.slices, w.snaps, cardOf(w));
  const sidebar = sidebarStatus(doc(), w.group);
  const page = pageStatus(doc(), w.members);
  const d = doc();
  const run = new Map(w.members.map((m) => [m.position, runPageStatus(d, m, w.members, workOf(m))]));
  const out = { card, page, sidebar, run };
  for (const [name, m] of Object.entries(out)) assert.deepEqual(sorted(m), RUNS, `${w.name} ${name}: all 16 runs are read`);
  return out;
}
const isDone = (w, run) => w.slices.find((s) => s.index === run).state === 'done';
/** Every surface shows `word` for `run`; returns the four reads. */
function assertWordEverywhere(s, run, word, where) {
  for (const name of Object.keys(s)) assert.equal(s[name].get(run).word, word, `${where} ${name}: run ${run}'s word`);
}

test('R-qa-6 every walked state: the four surfaces agree on word and mark, with at most one next', () => withEnvVars(ON, () => {
  assert.deepEqual(WALKED.map((w) => w.name), ['none-done', 'some-done', 'going', 'stop-open', 'failed', 'held']);
  let compared = 0;
  for (const state of WALKED) {
    const w = walkWorld(root, state);
    const of = (run) => w.slices.find((x) => x.index === run).state;
    // The walk is as specified.
    if (state.name === 'none-done') assert.equal(of(1), 'running');
    if (state.name === 'some-done') for (const r of [1, 3, 11]) assert.equal(of(r), 'done', `run ${r}`);
    if (state.name === 'going') assert.equal(of(3), 'running');
    if (state.name === 'failed') { assert.equal(of(5), 'error'); assert.equal(of(6), 'running'); }
    const s = surfaces(w);
    for (const run of [5, 7, 9, 12]) assert.equal(typeof s.card.get(run).word, 'string', `${state.name}: run ${run} has a word`);
    for (const run of RUNS) {
      const want = s.card.get(run);
      const names = isDone(w, run) ? ROW_SURFACES : [...ROW_SURFACES, 'run'];   // done on the run page: D9, its own test
      // D12: a string word (empty included) is the shared word on every surface; a null word keeps dev's own words.
      const shared = typeof want.word === 'string';
      for (const name of names) {
        const got = s[name].get(run);
        const where = `${state.name} ${name}: run ${run}`;
        assert.equal(got.dot, want.dot, `${where} dot`);
        if (name !== 'run') assert.equal(got.mark, want.mark, `${where} mark`);
        if (shared) assert.equal(got.word, name === 'run' && want.mark === 'live' ? stageOf(want.word) : want.word, `${where} word`);
        else assert.ok(got.word, `${where}: a non-empty dev fallback`);
        // Slice 8 (R-po-5): a done row is mark and title; its name says done.
        if (isDone(w, run)) {
          assert.equal(got.bare, true, `${where}: no state element`);
          assert.match(String(got.name), /, done$/, `${where}: the accessible name`);
        }
        compared++;
      }
    }
    for (const [name, m] of Object.entries(s)) {
      const next = [...m].filter(([, r]) => NEXT.test(r.word)).map(([run]) => run);
      assert.ok(next.length <= 1, `${state.name} ${name}: at most one next, got ${next}`);
      for (const run of next) assert.ok(m.get(run).dot.includes('is-ink-ring'), `${state.name} ${name}: next paints the ink ring`);
    }
    if (state.name === 'some-done') {
      for (const name of Object.keys(s)) {
        assert.equal(s[name].get(9).word, '', `some-done ${name}: run 9 is free without the turn`);
        assert.ok(s[name].get(9).dot.includes('is-grey-ring'), `some-done ${name}: run 9 grey ring (${s[name].get(9).dot})`);
        assert.match(s[name].get(2).word, NEXT, `some-done ${name}: run 2 has the turn`);
      }
      for (const name of ROW_SURFACES) assert.equal(s[name].get(9).mark, 'ring', `some-done ${name}: run 9 mark`);
    }
  }
  assert.ok(compared > 300, `compared ${compared} reads`);
}));

test('R-qa-8 busy (run 6 reviewing, run 2 waiting for you): run 9 reads next and run 7 "waits for run 2 (needs you), 6" on all four', () => withEnvVars(ON, () => {
  const s = surfaces(walkWorld(root, walked('failed')));
  assertWordEverywhere(s, 6, 'Review', 'busy');
  assertWordEverywhere(s, 2, 'waiting for you', 'busy');
  assertWordEverywhere(s, 9, 'next', 'busy');
  assertWordEverywhere(s, 7, 'waits for run 2 (needs you), 6', 'busy');
  for (const name of Object.keys(s)) {
    assert.ok(s[name].get(9).dot.includes('is-ink-ring'), `${name}: run 9`);
    assert.ok(s[name].get(7).dot.includes('is-grey-ring'), `${name}: run 7`);
  }
}));

test('R-arch-1 the same 16-run state: all four surface builders show run 12 as "waits for run 7, 10" with the same faint ring', () => withEnvVars(ON, () => {
  const s = surfaces(walkWorld(root, walked('stop-open')));
  assertWordEverywhere(s, 12, 'waits for run 7, 10', 'base');
  const dot = s.card.get(12).dot;
  assert.equal(dot, 'is-grey-ring');
  for (const name of Object.keys(s)) assert.equal(s[name].get(12).dot, dot, `${name}: the same faint ring`);
  for (const name of ROW_SURFACES) assert.equal(s[name].get(12).mark, 'faint', name);
}));

// Passes before the change: it reads the Chat card's words (already shared); the walk above carries them to all four.
test('R-qa-6 every not-started run\'s word matches the gate (R-arch-2)', () => withEnvVars(ON, () => {
  let checked = 0;
  for (const state of WALKED) {
    const w = walkWorld(root, state);
    const card = cardStatus(doc(), w.slices, w.snaps, cardOf(w));
    const free = new Set(startable(w.fx));
    const rows = getDb().prepare('SELECT idx, ticket_id, pipeline_id FROM shape_feature_slices WHERE feature_id = ?').all(w.fx.featureId);
    const ref = (run) => { const r = rows.find((x) => x.idx === run); return r.ticket_id ? { kind: 'ticket', id: r.ticket_id } : { kind: 'pipeline', id: r.pipeline_id }; };
    for (const { run, dependsOn } of SIXTEEN_RUN_LINKS) {
      const sl = w.slices.find((x) => x.index === run);
      if (w.fx.pipelineOf(run) || !['planned', 'held'].includes(sl.state)) continue;
      const where = `${state.name}: run ${run}`;
      const word = card.get(run).word;
      const holds = dependsOn.filter((d) => { const p = predecessorState(ref(d), { policy: 'done' }); return p.state === 'waiting' || (p.state === 'bad' && ['stopped', 'error', 'interrupted'].includes(p.status)); }).sort((a, b) => a - b);
      assert.deepEqual(sl.waitsFor, holds, `${where} waitsFor`);
      if (free.has(run)) assert.ok(word === '' || NEXT.test(word), `${where} is startable, reads "${word}"`);
      if (sl.waitsFor.length) {
        assert.match(word, /^waits for run /, where);
        assert.ok(!free.has(run), `${where} waits, so the gate holds it`);
        assert.equal(sliceGateState(getTicket(w.fx.ticketOf(run)), { live: w.fx.live })?.state, 'waiting', `${where} gate`);
      }
      checked++;
    }
  }
  assert.ok(checked > 40, `walked ${checked} runs`);
}));

test('R-qa-9 held (owner direction): run 2 carries nextTurn in both payloads, no surface shows next, run 2 reads "Answered · continues after run 3" on the dashed ring', () => withEnvVars(ON, () => {
  const w = walkWorld(root, walked('held'));
  const turns = (list) => list.filter(([, sl]) => sl && sl.nextTurn).map(([run]) => run);
  assert.deepEqual(turns(w.slices.map((sl) => [sl.index, sl])), [2], 'featureView');
  assert.deepEqual(turns(w.raw.members.map((m) => [m.position, m.slice])), [2], 'listRunGroups');
  const s = surfaces(w);
  assertWordEverywhere(s, 2, HELD_WORD, 'held');
  for (const [name, m] of Object.entries(s)) {
    assert.ok(m.get(2).dot.includes('is-dashed-ring'), `${name}: run 2 dashed ring (${m.get(2).dot})`);
    assert.ok(!m.get(2).dot.includes('is-pulse'), `${name}: no pulse`);
    assert.equal(m.get(2).dotName, HELD_WORD, `${name}: the dot says the held words`);
    for (const label of m.get(2).labels) assert.doesNotMatch(label, BARE_AFTER, `${name}: "${label}"`);
    assert.deepEqual([...m].filter(([, r]) => /^next/.test(r.word)).map(([run]) => run), [], `${name}: no run reads next`);
  }
  for (const name of ROW_SURFACES) assert.equal(s[name].get(2).mark, 'after', name);
  // The run page head's bar stands still.
  assert.equal(s.run.get(2).still, 'on', 'the head\'s bar is still');
  assert.equal(s.run.get(2).text, HELD_WORD, 'the head says it once');
}));

test('s8 R-po-5 held, plain wording: all four surfaces name run 3 by its title, with no requirement id, in the word, names and titles', () => withEnvVars(ON, () => {
  const base = walkWorld(root, walked('held'));
  const TITLE = 'R-po-3 · Retry logic';
  const retitle = (list, key) => list.map((x) => (x[key] === 3 ? { ...x, title: TITLE } : x));
  const slices = retitle(base.slices, 'index');
  const members = retitle(base.members, 'position');
  const group = { ...base.group, plain: true, members: retitle(base.group.members, 'position') };
  const titles = new Map(members.map((m) => [m.position, m.title]));
  const m = members.find((x) => x.position === 2);
  const reads = {
    card: cardStatus(doc(), slices, base.snaps, { own: base.own, view: { ...base.view, slices }, plain: true, titles }).get(2),
    page: pageStatus(doc(), members, { plain: true }).get(2),
    sidebar: sidebarStatus(doc(), group).get(2),
    run: runPageStatus(doc(), m, members, workOf(m), { plain: true }),
  };
  for (const [name, got] of Object.entries(reads)) {
    assert.equal(got.word, 'Answered · continues after Retry logic', name);
    assert.equal(got.dotName, 'Answered · continues after Retry logic', `${name}: the dot`);
    for (const label of got.labels) assert.doesNotMatch(label, /after run 3|continues after R-/, `${name}: "${label}"`);
  }
}));

test('D9 done runs (slice 8): card, page and sidebar show mark and title, named "…, done"; the run page keeps dev\'s head and dot', () => withEnvVars(ON, () => {
  const w = walkWorld(root, walked('some-done'));
  const s = surfaces(w);
  for (const run of [1, 3, 11]) {
    for (const name of ROW_SURFACES) {
      assert.equal(s[name].get(run).bare, true, `${name}: run ${run} has no state element`);
      assert.match(String(s[name].get(run).name), /, done$/, `${name}: run ${run}'s accessible name`);
      assert.ok(s[name].get(run).labels.some((l) => /, done$/.test(l)), `${name}: run ${run}'s tooltip`);
      assert.equal(s[name].get(run).mark, 'done', `${name}: run ${run}`);
      assert.equal(s[name].get(run).dot, s.card.get(run).dot, `${name}: run ${run} dot`);
    }
    const member = w.members.find((m) => m.position === run);
    const dev = headRead(doc(), member.model);
    assert.deepEqual(s.run.get(run), dev, `run ${run}: the run page head is dev's`);
    assert.notEqual(dev.word, 'done', 'the head keeps its ship line');
  }
}));

test('acceptance: with the flag off, a marked feature\'s Runs list member rows read as today, with no data-mark', () => withEnvVars(ON, async () => {
  const w = walkWorld(root, walked('stop-open'));
  await withEnvVars({ WORCA_FLAGS: '-shaperSmallRuns' }, () => {
    const raw = listRunGroups({ live: w.fx.live }).find((g) => g.id === w.fx.featureId);
    assert.equal(raw.smallRuns, undefined, 'the server marks no group with the flag off');
    const group = groupItem(raw, { flag: false });
    assert.ok(group.members.every((m) => !m.slice && !m.snap));
    const host = doc().createElement('div');
    const history = group.members.filter((m) => m.pipelineId).map((m) => ({ id: m.pipelineId, projectKey: 'k', title: m.pipelineId, status: m.run.status, run: { status: m.run.status } }));
    host.append(...renderRunsList(host.ownerDocument, buildRunsModel({ history, groups: [group], toggled: new Map([[`chain:${group.id}`, true]]), now: NOW })));
    const items = [...host.querySelectorAll('.runs-members > .runs-item[data-level="member"]')];
    assert.equal(items.length, 16);
    assert.equal(host.querySelector('.runs-item[data-mark]'), null);
    assert.equal(host.querySelector('.runs-members.srows'), null, 'dev\'s member list');
    const row12 = items.find((i) => i.querySelector('.runs-row-title').textContent.startsWith('12 · '));
    const after = groupRow(group, { now: NOW }).members.find((m) => m.position === 12).run.ticket.after.index;
    assert.equal(row12.querySelector('.runs-row-sub').textContent, `Waiting · starts after run ${after}`);
  });
}));

// ---- Shaper small runs slice 10 (R-ux-3): the order drawing is on the feature page only -----------------------------
test('s10: no drawing on the card or the sidebar', () => withEnvVars(ON, () => {
  const w = walkWorld(root, walked('failed'));   // the busy 16-run state
  const card = cardHost(doc(), w.slices, w.snaps, cardOf(w));
  const d = doc();
  const history = w.group.members.filter((m) => m.pipelineId)
    .map((m) => ({ id: m.pipelineId, projectKey: 'k', title: m.pipelineId, status: m.run.status, run: { status: m.run.status } }));
  const sidebar = d.createElement('div');
  sidebar.append(...renderRunsList(d, buildRunsModel({ history, groups: [w.group], toggled: new Map([[`chain:${w.group.id}`, true]]), now: NOW })));
  assert.equal(card.root.querySelectorAll('.run-member:not([data-key="planning"])').length, 16, 'the card lists the 16 runs');
  assert.equal(sidebar.querySelectorAll('.runs-members > .runs-item[data-level="member"]').length, 16, 'the sidebar lists the 16 runs');
  const showOrder = (host) => [...host.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Show order').length;
  for (const [name, host] of [['Chat card', card.root], ['Runs sidebar', sidebar]]) {
    assert.equal(host.querySelectorAll('.rom, .rom-run').length, 0, `${name}: no drawing`);
    assert.equal(host.querySelectorAll('.gpage-order, .gpage-order-toggle').length, 0, `${name}: no toggle`);
    assert.equal(showOrder(host), 0, `${name}: no Show order button`);
  }
  card.dispose();
  // The positive control: the same slices handed to the feature page do offer it.
  const page = pageHost(doc(), w.members, { order: w.slices });
  assert.equal(page.root.querySelectorAll('.gpage-order-toggle').length, 1, 'the feature page offers Show order');
  assert.equal(showOrder(page.root), 1);
  page.dispose();
}));

// ---- Shaper small runs slice 12 (R-arch-1): run 1 runs in the Chat card's own pipeline -----------------------------
test('R-arch-1 run 1 reviewing in the card\'s own pipeline: word, dot and state line match the other surfaces', () => withEnvVars(ON, () => {
  const w = walkWorld(root, walked('none-done'));
  const s = surfaces(w);
  assertWordEverywhere(s, 1, 'Review', 'none-done');
  for (const name of Object.keys(s)) assert.equal(s[name].get(1).dot, s.card.get(1).dot, `${name}: run 1's dot`);
  assert.ok(s.card.get(1).dot.includes('is-pulse'), `run 1's dot is live (${s.card.get(1).dot})`);
  const line = featureStateLine(w.view, { snapOf: (p) => w.snaps.get(p) || null });
  assert.equal(line, 'Run 1 of 16 · reviewing');
  assert.ok(String(s.card.line).startsWith(line), `the card's state line reads "${s.card.line}"`);
}));

test('R-arch-1 the card\'s pipeline is run 1\'s: the surface helper never builds it on a pipeline that is no run', () => withEnvVars(ON, () => {
  const w = walkWorld(root, walked('none-done'));
  assert.ok(w.own, 'the walked world names the card\'s pipeline');
  assert.equal(w.own, w.fx.pipelineOf(1));
  const host = cardHost(doc(), w.slices, w.snaps, cardOf(w));
  assert.ok(host.root.querySelector(`[title="Run ${w.own}"]`), 'the card is built on run 1\'s pipeline');
  host.dispose();
  assert.equal(cardStatus(doc(), w.slices, w.snaps, cardOf(w)).get(1).mark, 'live');
}));

test('R-arch-1 flag off: the card\'s run 1 row reads as without its own snapshot', () => withEnvVars(ON, () => {
  const w = walkWorld(root, walked('none-done'));
  const run1 = (snaps, own) => {
    const host = cardHost(doc(), w.slices, snaps, { flag: false, own, view: w.view });
    const li = [...host.root.querySelectorAll('.run-member:not([data-key="planning"])')]
      .find((x) => x.querySelector('.run-member-num').textContent === '1');
    const text = li.textContent;
    host.dispose();
    return text;
  };
  // The reference card is another pipeline's and the store holds no snapshot of run 1.
  const without = new Map([...w.snaps].filter(([pid]) => pid !== w.own));
  const reference = run1(without, 'p0');
  // The check can see a difference: a snapshot of run 1 that does reach the row changes its text.
  assert.notEqual(run1(w.snaps, 'p0'), reference, 'positive control');
  assert.equal(run1(w.snaps, w.own), reference);
}));

// ---- Shaper small runs slice 8 (R-ux-1): a held resume reads "after run N" on every row ---------------------------
/** Runs 1 to 3 done, run 4 working, run 6 paused with its resume held behind run 4. Not one of the WALKED states. */
const HELD_RESUME = { name: 'held-resume', spec: { done: [1, 2, 3], states: { 4: { pipe: 'running' }, 6: { pipe: 'paused', heldResume: 4 } } } };

test('R-ux-1 held resume: run 6 reads "after run 4" on the dashed ring on every row surface', () => withEnvVars(ON, () => {
  const w = walkWorld(root, HELD_RESUME);
  assert.deepEqual(w.slices.find((x) => x.index === 6).heldResume, { after: 4 }, 'the fixture: the server view carries the hold');
  const s = surfaces(w);
  assertWordEverywhere(s, 6, 'after run 4', 'held resume');
  for (const [name, m] of Object.entries(s)) assert.ok(m.get(6).dot.includes('is-dashed-ring'), `${name}: run 6 dashed ring (${m.get(6).dot})`);
  for (const name of ROW_SURFACES) assert.equal(s[name].get(6).mark, 'after', name);
  // The run page head's source.
  assert.deepEqual(memberStatusOf(w.members)(w.members.find((m) => m.position === 6)), { word: 'after run 4', mark: 'after' });
}));

test("R-ux-1 held resume: with run 4 done and no hold, run 6 reads as a plain paused run (dev's text)", () => withEnvVars(ON, () => {
  const w = walkWorld(root, { name: 'resume-free', spec: { done: [1, 2, 3, 4], states: { 6: { pipe: 'paused' } } } });
  const s = surfaces(w);
  for (const [name, m] of Object.entries(s)) {
    assert.doesNotMatch(m.get(6).text || '', /after run/, name);
    assert.ok(!m.get(6).dot.includes('is-dashed-ring'), `${name}: no dashed ring (${m.get(6).dot})`);
  }
  for (const name of ROW_SURFACES) assert.equal(s[name].get(6).mark, null, name);
}));

test("R-ux-1 flag off: run 6's member row has no data-mark and dev's text", () => withEnvVars(ON, async () => {
  const w = walkWorld(root, HELD_RESUME);
  await withEnvVars({ WORCA_FLAGS: '-shaperSmallRuns' }, () => {
    const six = w.fx.pipelineOf(6);
    const row6 = (live) => {
      const raw = listRunGroups({ live }).find((g) => g.id === w.fx.featureId);
      const group = groupItem(raw, { flag: false });
      const host = doc().createElement('div');
      const history = group.members.filter((m) => m.pipelineId).map((m) => ({ id: m.pipelineId, projectKey: 'k', title: m.pipelineId, status: m.run.status, run: { status: m.run.status } }));
      host.append(...renderRunsList(host.ownerDocument, buildRunsModel({ history, groups: [group], toggled: new Map([[`chain:${group.id}`, true]]), now: NOW })));
      const item = [...host.querySelectorAll('.runs-members > .runs-item[data-level="member"]')]
        .find((i) => i.querySelector('.runs-row-title').textContent.startsWith('6 · '));
      assert.ok(item, 'run 6 has a member row');
      assert.equal(host.querySelector('.runs-item[data-mark]'), null);
      return item.querySelector('.runs-row-sub')?.textContent ?? null;
    };
    const text = row6(w.fx.live);
    assert.doesNotMatch(String(text), /after run 4/);
    assert.equal(text, row6((pid) => (pid === six ? null : w.fx.live(pid))), 'as with no held resume at all');
  });
}));

// ---- Shaper small runs slice 7 (R-arch-1, G4, G6): the rows of a working run, run 9 on its review fix -------------
const LINE = 'Review · fixing 1 finding';
const WORK_CLASS = '[class*="run-work-"]';
/** The Runs list over one marked feature group, open, left in a fresh document: {host, sub (the feature row's line),
 *  member (run 9's member row)}. */
function runsRows(group, { groupBy = 'none', extra = [] } = {}) {
  const d = doc();
  const host = d.createElement('div');
  d.body.append(host);
  host.append(...renderRunsList(d, buildRunsModel({ history: [...historyOf(group), ...extra], groups: [group], groupBy,
    toggled: new Map([[`chain:${group.id}`, true]]), now: NOW })));
  const item = host.querySelector(`.runs-item[data-row-key="chain:${group.id}"]`);
  const member = [...item.querySelectorAll('.runs-item[data-level="member"]')]
    .find((i) => i.querySelector(':scope > a.runs-row > .runs-row-title').textContent.startsWith('9 · '));
  return { d, host, sub: item.querySelector(':scope > a.runs-row > .runs-row-sub'), member };
}
const spanText = (el, name) => el.querySelector(`.run-work-${name}`)?.textContent ?? '';
/** `el` is (or holds) the split line of `lead`, `stage` and `detail`; returns the split element. */
function assertSplit(el, { lead = '', stage = 'Review', detail = 'fixing 1 finding' }) {
  const split = el.matches('.run-work-line') ? el : el.querySelector('.run-work-line');
  assert.ok(split, `a split line: ${el.outerHTML}`);
  if (lead) assert.ok(spanText(split, 'lead').includes(lead), `lead "${spanText(split, 'lead')}"`);
  assert.ok(spanText(split, 'stage').includes(stage), `stage "${spanText(split, 'stage')}"`);
  assert.ok(!spanText(split, 'stage').includes('fixing'), 'the stage span holds no detail');
  assert.ok(spanText(split, 'detail').includes(detail), `detail "${spanText(split, 'detail')}"`);
  assert.ok(!spanText(split, 'detail').includes(stage), 'the detail span holds no stage');
  assert.ok(split.getAttribute('title').includes([lead, stage, detail].filter(Boolean).join(' · ')), `title "${split.getAttribute('title')}"`);
  return split;
}

test('s7 the feature row reads "Run 9 · Review · fixing 1 finding" (technical)', () => {
  const group = workingGroup(reviewFix());
  const { sub } = runsRows(group);
  assert.equal(sub.textContent, `Run 9 · ${LINE}`);
  assertSplit(sub, { lead: 'Run 9' });
});

test('s7 plain wording: the feature row names the run by its title, with no requirement id and no run number', () => {
  const { sub } = runsRows(workingGroup(reviewFix(), { plain: true, title: 'R-po-3 · Retry logic' }));
  assert.equal(sub.textContent, `Retry logic · ${LINE}`);
  assert.doesNotMatch(sub.textContent, /R-[a-z]+-\d+|Run 9/);
  const split = assertSplit(sub, { lead: 'Retry logic' });
  assert.doesNotMatch(split.getAttribute('title'), /R-[a-z]+-\d+|Run 9/);
});

test('s7 outside the Running section the feature row says "Working · " before the split', () => {
  const group = workingGroup(reviewFix());
  const row = groupRow(group, { now: NOW });
  assert.equal(listLine(row, { section: 'running' }), `Run 9 · ${LINE}`);
  assert.equal(listLine(row, { section: '' }), `Working · Run 9 · ${LINE}`);
  const { sub } = runsRows(group, { groupBy: 'project' });
  assert.equal(sub.textContent, `Working · Run 9 · ${LINE}`);
  const split = assertSplit(sub, { lead: 'Run 9' });
  assert.doesNotMatch(spanText(split, 'lead'), /Working/);
});

test('s7 a project after the feature line sits in .run-work-tail', () => {
  const group = workingGroup(reviewFix(), { groupKey: 'k', groupName: 'worca-cc' });
  const other = { id: 'zz', projectKey: 'other', title: 'Other', status: 'done', run: { status: 'done' } };
  const { sub } = runsRows(group, { extra: [other] });
  assert.equal(sub.textContent, `Run 9 · ${LINE} · worca-cc`);
  const split = assertSplit(sub, { lead: 'Run 9' });
  assert.match(spanText(split, 'tail'), /worca-cc/);
  assert.doesNotMatch(spanText(split, 'detail'), /worca-cc/);
});

test('s7 a live fix round still names itself on the feature row', () => {
  const { sub } = runsRows(workingGroup(reviewFix(), { round: { n: 2, request: 'merge dev in', by: 'watch' } }));
  assert.equal(sub.textContent, 'Run 9 · Round 2 · merge dev in');
  assert.equal(sub.querySelector(WORK_CLASS), null);
});

test('s7 beside its bar the member row says the detail alone and its title keeps the stage', () => {
  const { member } = runsRows(workingGroup(reviewFix()));
  assert.ok(member.querySelector(':scope > a.runs-row > .runs-stage'), 'the stage bar');
  const sub = member.querySelector(':scope > a.runs-row > .runs-row-sub');
  assert.equal(sub.textContent, 'fixing 1 finding');
  const titles = [...member.querySelectorAll('[title]')].filter((e) => !e.closest('.runs-stage')).map((e) => e.getAttribute('title'));
  assert.ok(titles.some((t) => t.includes(LINE)), JSON.stringify(titles));
});

test('s7 the bar-less Chat card row and Runs tab row read "Review · fixing 1 finding" as one split line', () => {
  const group = workingGroup(reviewFix());
  const card = cardHost(doc(), group.members.map((m) => m.slice), new Map([['p9', group.members[8].snap]]));
  const page = pageHost(doc(), groupRow(group, { now: NOW }).members);
  for (const [name, root] of [['Chat card', card.root], ['Runs tab', page.root]]) {
    const word = root.querySelector('.run-member[data-key="p9"] .run-member-state');
    assert.equal(word.textContent, LINE, name);
    assertSplit(word, {});
    assert.equal(root.querySelectorAll('.run-work-line').length, 1, `${name}: only the working row is split`);
  }
  card.dispose();
  page.dispose();
});

test('s7 G6 in a narrow row the line stays one line, the detail is cut with an ellipsis and the stage word is whole', () => {
  const { d, sub } = runsRows(workingGroup(reviewFix()));
  const style = d.createElement('style');
  style.textContent = readFileSync(new URL('../ui/public/shape/shape-it.css', import.meta.url), 'utf8');
  d.head.append(style);
  const split = assertSplit(sub, { lead: 'Run 9' });
  const css = (el) => d.defaultView.getComputedStyle(el);
  assert.equal(css(split).whiteSpace, 'nowrap');
  assert.equal(css(split.querySelector('.run-work-detail')).textOverflow, 'ellipsis');
  assert.equal(css(split.querySelector('.run-work-detail')).overflow, 'hidden');
  assert.notEqual(css(split.querySelector('.run-work-stage')).textOverflow, 'ellipsis', 'the stage word is never cut');
});

test('s7 flag off and unmarked: the feature row, member row and Chat card row read today\'s words, with no run-work classes', () => {
  // As app.js hands them over: no slices, no working; an unmarked group carries no mark either.
  for (const smallRuns of [true, false]) {
    const g = workingGroup(reviewFix(), { smallRuns, working: false });
    const group = { ...g, members: g.members.map(({ slice, ...m }) => m) };
    const { host, sub, member } = runsRows(group);
    assert.equal(sub.textContent, 'Run 9 · Review', `smallRuns ${smallRuns}`);
    assert.equal(member.querySelector(':scope > a.runs-row > .runs-row-sub').textContent, smallRuns ? 'building' : '', `smallRuns ${smallRuns}`);
    assert.equal(host.querySelector(WORK_CLASS), null);
  }
  const g = workingGroup(reviewFix());
  const slices = g.members.map((m) => m.slice);
  const snaps = new Map([['p9', g.members[8].snap]]);
  for (const opts of [{ flag: false }, { marked: false }, { flag: false, marked: false }]) {
    const d = doc();
    const card = cardHost(d, slices, snaps, opts);
    const text = card.root.querySelector('.run-member[data-key="p9"]').textContent;
    assert.doesNotMatch(text, /Review|fixing/, `${JSON.stringify(opts)}: ${text}`);
    if (opts.marked !== false) assert.match(text, /building/, JSON.stringify(opts));
    assert.equal(card.root.querySelector(WORK_CLASS), null, JSON.stringify(opts));
    card.dispose();
    applyFlags({ shaperSmallRuns: false }, d);
  }
});

// ── Slice 9 (R-po-6): one checking sentence on the feature row, the Overview head and the chat card; the shield pulses ──
const CHECKING = 'The Verifier is checking the result against the story criteria';
const DONE_RUNS = [1, 2, 3, 4, 5];
/** A flag-started feature whose 5 runs are done and whose Verifier checks: the three surfaces' inputs, as the server
 *  and app.js give them. `checks`: the group's Verifier rounds; `verify`: featureView's key. */
function checkingWorld(checks, verify) {
  const slices = DONE_RUNS.map((i) => ({ index: i, title: `Slice ${i}`, state: 'done', runId: null, pipelineId: `p${i}`, ticketId: `t${i}`, pr: null, rounds: [] }));
  const members = slices.map((s) => ({ position: s.index, title: s.title, pipelineId: s.pipelineId, ticketId: s.ticketId, kind: 'hist',
    href: `#history/k/${s.pipelineId}`, run: { status: 'done', endReached: true }, slice: s }));
  const group = { id: 'feat_1', groupKind: 'feature', title: 'Charts', members, smallRuns: true, working: true,
    checks: checks.map((c) => ({ kind: 'check', gaps: null, runId: '', href: c.pipelineId ? `#history/k/${c.pipelineId}` : '#runs', ...c })) };
  const view = { id: 'feat_1', title: 'Charts', status: 'active', total: 5, done: 5, halted: null, slices, ask: null, asks: [], log: [],
    originPipelineId: 'p1', ship: { ready: false, mode: null }, verify: { fixCycles: 0, held: 0, owned: 1, gaps: [], gapsFound: 0, ticketId: 'tv', ...verify } };
  return { slices, group, view, members: groupRow(group, { now: NOW }).members };
}
const ROUND_ONE = () => checkingWorld([{ round: 1, state: 'verifying', pipelineId: 'v1', fixRuns: 0 }],
  { state: 'verifying', round: 1, fixRuns: 0, pipelineId: 'v1' });
const ROUND_TWO = () => checkingWorld([{ round: 1, state: 'gaps', gaps: 4, pipelineId: 'v1', fixRuns: 0 }, { round: 2, state: 'verifying', pipelineId: 'v2', fixRuns: 4 }],
  { state: 'verifying', round: 2, fixRuns: 4, pipelineId: 'v2' });
const threeLines = (w) => ({ row: rowLine(doc(), w.group).text, head: headLine(doc(), w.members, { verify: w.view.verify }),
  card: cardStatus(doc(), w.slices, new Map(), { own: 'p1', view: w.view }).line });
const all = (line) => ({ row: line, head: line, card: line });

test('s9 R-qa-10: the feature row, the Overview head and the chat card read the same checking sentence, round 2 after 4 fix runs', () => {
  assert.deepEqual(threeLines(ROUND_TWO()), all(`${CHECKING} · round 2 · after 4 fix runs`));
});

test('s9 R-po-6: round 1 reads the sentence and its round alone on all three', () => {
  assert.deepEqual(threeLines(ROUND_ONE()), all(`${CHECKING} · round 1`));
});

test('s9: with a stop open, the head says the stop\'s words', () => {
  const w = ROUND_TWO();
  const stop = { kind: 'stop', key: 'verifier', word: 'Needs you', detail: 'Answer 1 gap', title: 'Your turn: answer 1 gap', main: null };
  assert.equal(headLine(doc(), w.members, { verify: { ...w.view.verify, state: 'asking' }, next: stop }), 'Answer 1 gap');
  assert.equal(headLine(doc(), w.members, { verify: w.view.verify }), `${CHECKING} · round 2 · after 4 fix runs`, 'the positive control');
});

test('s9 G7 narrow: the feature row\'s line stays one line, cut at its end, and its tooltip holds the full line', () => {
  const d = doc();
  const style = d.createElement('style');
  style.textContent = readStyleCss();
  d.head.append(style);
  const line = rowLine(d, ROUND_TWO().group);
  const full = `${CHECKING} · round 2 · after 4 fix runs`;
  assert.deepEqual([line.text, line.title], [full, full]);
  assert.ok(line.text.startsWith('The Verifier'), 'the round fact is at the end, where the cut falls');
  const css = d.defaultView.getComputedStyle(line.el);
  assert.deepEqual([css.whiteSpace, css.overflow, css.textOverflow], ['nowrap', 'hidden', 'ellipsis']);
});

/** A marked 2-run feature in a real repository whose round 1 passed and whose note's fix then moved the head: the settle
 *  that stores the next check has not come. Read as the server gives it: featureView and the listRunGroups group. */
function passedThenNoteFix() {
  const dir = mkdtempSync(join(root, 'note-fix-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const commit = (m) => git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', m);
  git('init', '-q', '-b', 'main');
  commit('base');
  const ids = ['s9fix-run-1', 's9fix-run-2'];
  for (const id of ids) git('branch', `feat/${id}`);
  const seed = (id, title) => seedPipelineRow({ id, title, status: 'done', branch: { source: 'main', feature: `feat/${id}` } });
  seed(ids[0], 'Shape it');
  getDb().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run('{"smallRuns":true}', ids[0]);
  const outline = { why: 'w', slices: [1, 2].map((i) => ({ id: `s${i}`, title: `Slice ${i}`, goal: 'g', inScope: [], outOfScope: [],
    acceptance: [], dependsOn: [], estimate: 'small' })), agreed: [{ id: 'R-po-1', text: 'People see it' }], leftOut: [] };
  const { id } = createSliceFeature({ pipelineId: ids[0], projectDir: dir, title: 'Charts', outline, perspectives: [], workflowId: 'wf_shape' });
  const t = getDb().prepare('SELECT ticket_id FROM shape_feature_slices WHERE feature_id = ? AND idx = 2').get(id).ticket_id;
  seed(ids[1], 'Slice 2');
  getDb().prepare("UPDATE scheduled_runs SET status = 'fired', pipeline_id = ? WHERE id = ?").run(ids[1], t);
  const check = { round: 1, ticketId: null, pipelineId: null, head: { pipelineId: ids[1] }, headSha: git('rev-parse', `feat/${ids[1]}`), state: 'clean',
    result: { held: ['R-po-1'], gaps: [], findings: [] }, gapRuns: [], extra: 0, fixCycles: 1, at: '2026-11-27T10:00:00.000Z' };
  const stored = JSON.parse(getDb().prepare('SELECT outline FROM shape_features WHERE id = ?').get(id).outline);
  getDb().prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify({ ...stored, verify: { checks: [check] } }), id);
  git('checkout', '-q', `feat/${ids[1]}`);
  commit('note fix');
  getDb().prepare('UPDATE pipelines SET updated_at = ? WHERE id IN (?, ?)').run(new Date().toISOString(), ...ids);
  const view = featureView(id);
  const raw = listRunGroups().find((g) => g.id === id);
  const group = { ...groupItem(raw), checks: (raw.checks || []).map((c) => ({ kind: 'check', round: c.round, state: c.state, gaps: c.gaps,
    fixRuns: c.fixRuns, pipelineId: c.pipelineId, runId: '', href: c.pipelineId ? `#history/k/${c.pipelineId}` : '#runs' })) };
  return { own: ids[0], view, group, members: groupRow(group, { now: NOW }).members };
}

test('s9 D5: after a passed round whose note fix moved the head, the row, the head and the chat card read one checking line', () => withEnvVars(ON, () => {
  const w = passedThenNoteFix();
  assert.equal(w.view.verify.state, 'verifying', 'the fixture: the view already reads checking');
  const lines = {
    row: rowLine(doc(), w.group).text,
    head: headLine(doc(), w.members, { verify: w.view.verify, next: w.view.next?.technical ?? null }),
    card: cardStatus(doc(), w.view.slices, new Map(), { own: w.own, view: w.view }).line,
  };
  assert.ok(lines.head?.startsWith(CHECKING), JSON.stringify(lines));
  assert.deepEqual(lines, all(lines.head));
}));

/** The Verifier row's shield on the Runs list, the feature page and the chat card, in a document whose window answers
 *  reduced motion with `reduce`. */
function shields(w, reduce) {
  const still = () => {
    const d = doc();
    d.defaultView.matchMedia = (q) => ({ matches: reduce && /prefers-reduced-motion:\s*reduce/.test(q), media: q, addEventListener() {}, removeEventListener() {} });
    return d;
  };
  const list = still();
  const host = list.createElement('div');
  list.body.append(host);
  host.append(...renderRunsList(list, buildRunsModel({ history: historyOf(w.group), groups: [w.group], toggled: new Map([['chain:feat_1', true]]), now: NOW })));
  const page = pageHost(still(), w.members, { feature: w.view });
  const card = cardHost(still(), w.slices, new Map(), { own: 'p1', view: w.view });
  const marks = {
    'Runs list': [...host.querySelectorAll('.runs-item[data-level="check"] > .runs-pick > .vmark[data-tone="checking"]')],
    'feature page': [...page.root.querySelectorAll('.run-member[data-key="verifier"] > .vmark[data-tone="checking"]')],
    'chat card': [...card.root.querySelectorAll('.run-member[data-key="verifier"] > .vmark[data-tone="checking"]')],
  };
  const out = Object.fromEntries(Object.entries(marks).map(([name, m]) => [name, m.map((x) => x.classList.contains('is-pulse'))]));
  page.dispose();
  card.dispose();
  return out;
}

test('s9 R-qa-11: the checking shield pulses on the Runs list check row, the feature page and the chat card', () => {
  assert.deepEqual(shields(ROUND_ONE(), false), { 'Runs list': [true], 'feature page': [true], 'chat card': [true] });
});

test('s9 R-qa-11: under reduced motion none of the three shields pulses', () => {
  assert.deepEqual(shields(ROUND_ONE(), true), { 'Runs list': [false], 'feature page': [false], 'chat card': [false] });
  assert.deepEqual(shields(ROUND_ONE(), false)['chat card'], [true], 'the positive control');
});

