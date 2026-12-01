#!/usr/bin/env node
// tools/verify-run-status-rows-cdp.mjs — headless-Chrome proof of Shaper small runs slices 4 and 5: the Chat card's run
// rows, the feature page's Runs tab, the Runs list's member rows and the run page head take each run's word and mark from
// the shared run status (runStatus → markDot). Seeded data only, on the mock engine: the real 16-run feature
// (test/helpers/shape-sixteen-runs.mjs) in five worlds, its live runs put into the server's runs map the way
// tools/verify-run-stops-cdp.mjs does.
//   base    run 2 at a stop, run 3 building: run 7 `waits for run 2 (needs you), 6`, run 12 `waits for run 7, 10`, run 9 `next`.
//   busy    runs 2, 4 and 11 at stops, run 5 failed, run 6 building: run 9 `next`, run 7 `waits for run 2 (needs you), 6`.
//   held    run 4's stop answer held behind run 3: `Answered · continues after run 3` on the dashed ring, and no row reads `next`.
//   change  base with run 13 a change run: `next · small change run` on the ink ring.
//   failed  run 5 failed: the red "!", run 6 `waits for run 5 (failed)`, runs 15 and 16 `cannot start · waits for run …`.
// For each world and theme, at 1280px and deviceScaleFactor 2, it shoots the Chat card and the feature page Runs tab:
// `rows-{world}-{card|page}-{theme}.png`. A JSON log records every row (word, data-mark, dot class, height, wrap,
// word colour). It also checks base-world runs 7 and 12 at 375px in light. The script exits non-zero on any failed
// check: a row that is not one 32px line, a word that wraps, a pulse on a row whose mark is not live, a live word that
// reads working, an open stop or failed word not in its ink token. A canceled run keeps today's row (no mark).
// Slice 5 adds two surfaces. `side`: the Runs list at #runs with the feature group expanded, `rows-{world}-side-{theme}.png`
// and one 360px light shot `rows-busy-side-360-light.png`; every member's word, dot and data-mark equal the card's, the
// live member keeps its .runs-stage strips (Plan, Build, Review, Ready), the ask and failed words take the card's ink,
// the dashed ring's centre sits within 1px of a plain dot's, and at 360px each run number and word stays visible. `run`:
// the run page head (the header's state line) of busy runs 2 (ask), 5 (failed), 6 (live) and held run 4 (after run 3),
// `rows-{world}-run{n}-{theme}.png`; its word and dot equal the card's, and its detail restates no dev state word.
// Slice 6 adds the `stops` surface: the Chat card's open stop list in the busy world, per theme at 1280px and 2x.
// `stops-busy-card-{theme}.png`: 4 lines in run order (runs 2, 4, 5, 11) with their exact texts, run 5's red "!" and its
// Resume, a mounted visible .qpanel per open line whose data-qrun is that run's seeded run id, and no footer Resume. Then
// Approve on run 4's real step card must post run 4's run id to /answer. `stops-refused-{theme}.png`: run 5's Resume is
// refused (run 6 is going) and its line shows the refusal with Resume enabled again. `stops-after-{theme}.png`: busy with
// run 4 re-seeded building lists 3 lines, runs 2, 5 and 11. SURFACE=stops runs only this surface.
// Slice 13 checks each open line's step card: no visible banner or step head, the card question's padding (16px top for
// plan and gate, 0px for clarify; 0px left) and wrapping foot, a 0px host margin, "Run N" once, the question text shown,
// and each line row at most 32.5px. `stops-kinds-card-{theme}.png` seeds run 4 at a gate stop and run 11 at a clarify
// ask; `stops-busy-card-360-light.png` is the busy list at 360px in light.
// Slice 7 adds the `line` surface: the feature's state line and need count on the Chat card head with its status block
// (`line-{world}-card-{theme}.png`) and on the feature page head (`line-{world}-page-{theme}.png`), per theme at 1280px
// and 2x, in four worlds: busy (run 6 reviewing), next (busy, run 6 not started), two (slice 1's M5b: runs 8 and 10 build)
// and acts (only run 2's stop, Ask before each run on). It checks each exact line, the chip text once per surface, no chip
// in two, the chip height and the card detail's line count. SURFACE=line runs only this surface.
// Slice 8 adds the `links` surface: in the base world, per theme at 1280px and 2x, on the Chat card and the feature page,
// real CDP input points at run 12 (mouseMoved to its dot), keeps it (focus, then Enter), moves off the list with focus
// on the body, and lets go (Escape). It checks solid [1, 7, 10] and dashed [16] while pointed and kept, no mark after
// Escape, a 3px bar shown on the marked rows, and that every row and the element after the list keep their rects in
// every phase (`results.links`, samePositions). Shots: `links-base-{card|page}-{theme}.png` and
// `links-kept-base-{card|page}-{theme}.png`. SURFACE=links runs only this surface.
// Slice 9 adds the `map` surface: the run order map (ui/public/shape/run-order-map.mjs) mounted with renderRunOrderMap on
// the served page from the card payload's `slices`, in worlds base, busy, held, change and after2 (base with run 2 done),
// `map-{world}-{theme}.png` per theme at 1280px and 2x. From real DOM rects: no link segment meets a dot or a number of a
// run it does not join; each map dot's class equals the Chat card row's (rows with a data-mark and no violet dot); base
// draws exactly its 15 links; the root is a group named "Run order", not aria-hidden; narrowed to 240px and drawn at its
// box's width (item B) it has no sideways scroll, and three Tabs never focus inside it; only live dots pulse; after2 draws nothing from run 2. R-ux-6: each rendered path is sampled with getPointAtLength,
// and a link that comes within 7px of the centre of a dot it does not join fails (`mapTooClose`). Slice 9's "links that
// share no run never run together" is retired (D5): the agreed mock's lane puts every skip link under one row on one line.
// SURFACE=map runs only this surface.
// Slice 10 adds the `order` surface: Show order on the feature page's Runs tab, in worlds base and busy, per theme at
// 1280px and 2x. Each pass reloads #feature/ID and waits for the rows' words. Closed first (`order-closed-{world}-{theme}.png`);
// a real click opens it (`order-open-{world}-{theme}.png`): Hide order, focus kept on the toggle, one map named "Run order" of 16
// runs, the toggle right-aligned, the state line unmoved, the rows below the body. Then #chat/new and back: closed on return.
// The Chat card and the Runs list carry no drawing. One 360px light shot, `order-open-busy-360-light.png`, with no page
// scroll sideways and no sideways scroll in the map's own box either (item B), then closed again after #runs and back (the slide layout keeps the
// page root). SURFACE=order runs only this surface.
// Slice 13 adds the order worlds `later` (every run done, run 17 builds on run 16 and run 18 on nothing, both change runs;
// s17: run 19 an extra run on nothing (dependsOn [])) and `still` (base with run 3 paused, run 5 failed, run 6 stopped). later: runs 17, 18 and 19 stand right of the run before
// them (run 19 exactly one column right of run 18, no link drawn into it), every path.rom-link is is-faint and strokes the resolved --line-2. still: each of those dots is its row's dot,
// never is-grey-ring. Then the agreed mock (plans/shaper-refresh/run-order-mock.html, its resting frame, Show order open)
// is shot per theme as `mock-order-{theme}.png` and put beside the app as `order-vs-mock-{base|later|still}-{theme}.png`.
// R-ux-6 (D11): in base, per theme, the real mouse points at run 3's row (`order-hover-base-{theme}.png`): run 3 and
// exactly 3→4 and 3→10 are is-lit, drawn last, 2px --ink; the other 13 are is-dim. A click keeps them after the pointer
// leaves (`order-kept-base-{theme}.png`); Escape clears every mark. The kept ring (.rom-run.is-lit::before) of a live run
// reads the same rect and opacity twice 400ms apart, its top at or below the number's bottom; the number's background is
// its nearest painted ancestor's; the page's getAnimations() holds only the live dots' pulse. The resting frame is put
// beside the mock's as `order-vs-mock-rest-{theme}.png`. Known differences from the mock: rows keep run-number order and
// the column gap is a fixed 64px (Open question 2), and (slice 16) the lane sits in the gap between rows, 6px above the
// mock's, so no number ever cuts it.
// Slice 16 adds the `waiting` surface (SURFACE=waiting): run 4 paused while run 9 builds. A real POST /api/resume (Resume on run
// 4's run page) is held for its turn: `resume-held-toast-{theme}.png` (the toast "Run 9 holds the turn"),
// `resume-menu-held-{theme}.png` (More ways to resume reads "Waiting for its turn after run 9"), `chat-resume-held-{theme}.png`
// (the chat card's Resume reads "Waiting for its turn", disabled) and `runs-group-held-{theme}.png` (the Runs list's group
// line "Waiting for its turn · Run 4", outside Needs you). A total cost limit below a seeded cost then refuses a press
// (`resume-refused-{theme}.png`, "Not resumed: the cost limit is reached") and the held resume at its turn
// (`rows-refused-{theme}.png`, the row word "not resumed: the cost limit is reached"). `rows-cannot-start-{theme}.png`
// shoots the failed world's row "cannot start · waits for run …". Every ask and failed row word's contrast against the
// computed --bg is written to run-status-rows-contrast.json; on the light page each must reach 4.5:1.
// Shaper slice 4 adds the `decisions` surface (SURFACE=decisions): one marked feature whose record holds the Effort and
// Story, an outline approval, a plan approved after 3 rounds, a requirement kept with its words, an Away approval, 2 plans
// approved without changes and a dev-moved event. Its Decisions tab is shot light and dark at 1280px and 360px
// (`decisions-{theme}-{width}.png`), and once with a stop open (`decisions-waiting-light-1280.png`). Checks: the lead, the
// group heads in order, no sideways scroll, the run under the sentence at 360px, the fold shut. With STILLS_DIR set, each
// shot is put beside its `wave6-decisions-tab-plain-*` still (`decisions-vs-still-{theme}-{width}.png`).
// Shaper slice 11 adds its case "saved before the rename": two lines saved in the old words, the tab shot light and dark
// at 1280px and 360px (`decisions-old-{theme}-{width}.png`), the Verifier row read in the new words, the lines read back.
// Shaper slice 18 adds its case "decisions-older": the two Verifier answer lines and the origin's Clarify answers saved
// with no record; the Away gap row is in Worca's group, the rest in "Decided by you", no row shows a time
// (`decisions-older-{theme}-{width}.png`, each beside its `wave6-decisions-tab-plain-*` still).
// Shaper slice 19 adds its case "decisions-fix-goal": run 3 a fix run whose saved goal is the gap goal; Show on its
// Decisions plan row and on the chat card's step log reads the new words (`decisions-fix-goal-{theme}-{width}.png`).
// Shaper slice 20 adds its case "decisions-agent-ask": run 3 an agent's answered question; its row names run 3 and its
// Show lists its own answers, the first Clarify's row stays (`decisions-agent-ask-{theme}-{width}.png`).
// Shaper slice 5 adds the `log` surface (SURFACE=log): the decisions world's record plus 24 base merges, a later round
// of changes and a finished Verifier check. Its Log tab is shot in plain wording, light and dark at 1280px and 360px
// (`log-{theme}-{width}.png`), and in technical wording at Expert with the Run logs fold opened (`log-folds-{theme}-1280.png`).
// Checks: the lead, the 20 rows, "Show all" shows the rest, no decision and no requirement id in plain wording, no sideways
// scroll, the fold shut then opened. With STILLS_DIR set, each shot is put beside its still (mocks/README.md).
// NOT part of `npm test`: it needs Chrome. A hard 20-minute cap inside.
// Shaper small runs slice 8 adds the `held-answer` surface (SURFACE=held-answer, R-po-5: G11, G12) on the held-answer world
// (runs 1 and 2 done, run 3 building, run 4's answer held behind it; nothing else needs you):
// run 4's run page (`held-answer-{theme}-{width}.png`, 1280px and 360px), its run side panel
// (`held-answer-panel-{theme}.png`) and the Runs list's feature and member rows (`held-answer-side-{theme}.png`). Checks: the
// head and every row read `Answered · continues after run 3`, the bar is still (data-still="on", data-pulse="off", the fill's
// computed transition-duration 0s, its current section Plan) with no pulsing dot, and the panel holds one receipt line in
// the `Steps` list, data-held, no buttons, and no wash or border (computed background-color and border width). From the
// some-done world, the done rows on the card, the feature page and the Runs list show their mark and title only, named
// `{title}, done` (`done-rows-{card|page|side}-{theme}.png`; card and page at 360px too, `…-{theme}-360.png`). The held
// run page's status card, with its still bar on screen (no Shaper wait fold over a held answer): `held-answer-bar-{theme}-{width}.png`.
// Shaper small runs slice 10 adds the `agents-tab` surface (SURFACE=agents-tab, R-ux-2: I1-I6) on the agents-tab world (runs 1
// to 8 done, run 9 on its review fix with one finding and two sub-agents). Expert first, per theme at 1280px and 360px: the
// run page's Overview line (`agents-line-{theme}-{width}.png`) reads "Review · fixing 1 finding · Correctness reviewer" in
// one line, links to the Agents tab and its tooltip names the run; a hover and a focus-visible shot of a.run-agents-now
// (`agents-line-hover-{theme}.png`, `agents-line-focus-{theme}.png`) with its underline drawn; the Agents tab
// (`agents-tab-{theme}-{width}.png`) holds the role rows, "Sub-agents", the sessions and the count; the run side panel at
// #chat/new/run/ID/overview (`agents-tab-panel-{theme}-{width}.png`) shows the same line, linking to the run page's tab.
// Then Simple: the tab is reachable from the bar or its More menu, with the role rows and no "Sub-agents", sessions or
// count (`agents-tab-simple-{theme}-{width}.png`). At 360px the tab bar and the line never scroll sideways. The
// agents-four world (run 9 at code review, four reviewers at once) reads "Review · Correctness reviewer and 3 more" at
// 360px: the first role name whole (.run-work-tail not cut), the whole name in the title and accessible name
// (`agents-four-{theme}-360.png`). With DEV_SHOTS_DIR set (the same surface run from a checkout of the checkpoint, whose
// shots carry the same names), each shot is put beside dev's (`agents-vs-dev-…`).
// Shaper slice 12 adds the `criteria` surface (SURFACE=criteria, H1-H6, H9): a marked feature with the flag on names the
// Shaper's items story criteria. Five cells, per theme at 1280px and 360px (`criteria-{cell}-{theme}-{width}.png`): the
// feature page's tab strip ("Story criteria", whole at 360px), the Overview card's "Story criteria" label (the H6 tip as
// its aria-description), the Start card ("Start shaping") with the Requirements step's chip (the tip again), the Ship card
// and a run stop ("keep the criterion"); no cell says "requirement". Then two flag-off cells at 1280px
// (`criteria-off-{cell}-{theme}-1280.png`): the older Start card's "Start requirements" and no "Story criteria" tab.
// Run: H=$(mktemp -d); env -u FORCE_COLOR HOME=$H VERIFY_PORT=4943 SHOTS_DIR=… node --disable-warning=ExperimentalWarning tools/verify-run-status-rows-cdp.mjs
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CAP_MS = 20 * 60 * 1000;
const CHROME_PATHS = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium-browser', '/usr/bin/chromium'];
const CHROME = process.env.CHROME_BIN || CHROME_PATHS.find((p) => existsSync(p)) || CHROME_PATHS[0];
const SANDBOX = process.env.CHROME_NO_SANDBOX === '1' || process.getuid?.() === 0 ? ['--no-sandbox', '--disable-dev-shm-usage'] : [];
if (!existsSync(CHROME)) { console.error(`no Chrome at ${CHROME} - set CHROME_BIN`); process.exit(1); }
const THEMES = ['light', 'dark'];
const WORLDS = ['base', 'busy', 'held', 'change', 'failed'].filter((w) => (!process.env.WORLD || w === process.env.WORLD) && process.env.SURFACE !== 'work' && process.env.SURFACE !== 'stops' && process.env.SURFACE !== 'line' && process.env.SURFACE !== 'links' && process.env.SURFACE !== 'map' && process.env.SURFACE !== 'order' && process.env.SURFACE !== 'waiting' && process.env.SURFACE !== 'decisions' && process.env.SURFACE !== 'log' && process.env.SURFACE !== 'held-answer' && process.env.SURFACE !== 'agents-tab' && process.env.SURFACE !== 'criteria');   // WORLD=held runs one world
const WIDE = 1280;
const NARROW = 375;
const SIDE_NARROW = 360;   // s5: the Runs list's narrow shot
const T0 = Date.now();
const log = (m) => process.stderr.write(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${m}\n`);

let chrome = null; let srv = null; let home = null; let proj = null; let profile = null; let failed = 0;
const results = { startedAt: new Date(T0).toISOString(), rows: [], shots: [], checks: [], contrast: [] };
async function shutdown(code) {
  try { if (chrome) chrome.kill('SIGKILL'); } catch {}
  try { if (srv) await new Promise((r) => srv.close(r)); } catch {}
  for (const d of [home, proj, profile]) { try { if (d) await rm(d, { recursive: true, force: true }); } catch {} }
  process.exit(code);
}
for (const sig of ['SIGINT', 'SIGTERM', 'uncaughtException', 'unhandledRejection']) {
  process.on(sig, (e) => { if (e && e.stack) console.error(e.stack); shutdown(1); });
}
setTimeout(() => { log('FAIL the 20-minute cap was reached'); shutdown(2); }, CAP_MS);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => { results.checks.push({ ok: !!ok, what }); if (ok) log(`ok   ${what}`); else { failed += 1; log(`FAIL ${what}`); } };

// ---- a sandboxed HOME and WORCA_HOME, the mock engine, the flag on, then the server in process on VERIFY_PORT (else a
// free port: never the inherited one, which is the host app's). Importing the server does not start the scheduler.
home = await mkdtemp(path.join(tmpdir(), 'worca-s4-home-'));
process.env.HOME = home; process.env.USERPROFILE = home;
process.env.WORCA_HOME = path.join(home, '.worca-cc');
process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
process.env.WORCA_MOCK = '1';
process.env.WORCA_FLAGS = 'shaperSmallRuns';
const SHOTS = process.env.SHOTS_DIR || await mkdtemp(path.join(tmpdir(), 'worca-s4-shots-'));
await mkdir(SHOTS, { recursive: true });
proj = await mkdtemp(path.join(tmpdir(), 'worca-s4-proj-'));
for (const a of [['init', '-q', '-b', 'main'], ['config', 'user.email', 'proof@worca.local'], ['config', 'user.name', 'proof']]) execFileSync('git', a, { cwd: proj });
await writeFile(path.join(proj, 'README.md'), '# run status rows proof\n');
execFileSync('git', ['add', '-A'], { cwd: proj });
execFileSync('git', ['commit', '-qm', 'init'], { cwd: proj });
const imp = (rel) => import(new URL(rel, import.meta.url).href);
const { server, runs, schedulerTick } = await imp('../ui/server.mjs');
const { projectKey } = await imp('../src/core/store.mjs');
const { writeStoreMeta, runDirForRow } = await imp('../src/core/artifacts.mjs');
const { recordShapePlan, setApproveEach } = await imp('../src/core/shape/features.mjs');
const askStore = await imp('../src/core/ask/store.mjs');
const { resolveGraph } = await imp('../src/core/workflows.mjs');
const { loadAgentRegistry } = await imp('../src/core/agent-registry.mjs');
const { buildGraphManifest } = await imp('../src/shared/graph/manifest.mjs');
const { careRunPlan } = await imp('../src/shared/shape/feature-record.mjs');
const { runRolesOf } = await imp('../src/shared/shape/requirements.mjs');
const { careRunGraph } = await imp('../src/core/shape/care-run.mjs');
const { world, SIXTEEN_RUN_STATES, SIXTEEN_RUN_LINKS } = await imp('../test/helpers/shape-sixteen-runs.mjs');
const { planStop, gateStop } = await imp('../src/shared/shape/run-stops.mjs');
const { NEW_WORDS, GOAL_SENTENCES } = await imp('../src/shared/shape/stored-words.mjs');
const { getDb } = await imp('../src/core/db.mjs');
const { recordCostDelta } = await imp('../src/core/cost-budget.mjs');
const { logMeta } = await imp('../src/shared/shape/feature-log.mjs');
const { fitPickFacts } = await imp('../src/shared/shape/pick-facts.mjs');
srv = server;
await new Promise((r, rej) => { srv.once('error', (err) => rej(new Error(`cannot listen on VERIFY_PORT ${process.env.VERIFY_PORT}: ${err.message}`))); srv.listen(Number(process.env.VERIFY_PORT || 0), '127.0.0.1', r); });
const base = `http://127.0.0.1:${srv.address().port}`;
const post = (url, body) => fetch(`${base}${url}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body) });
{ const r = await post('/api/settings', { uiLevel: 'expert' }); if (!r.ok) throw new Error(`could not pin the interface mode: HTTP ${r.status}`); }
const key = projectKey(proj);
writeStoreMeta(key, 'project', { key, name: 'Proof', path: proj });

// ---- the live runs: a run at a stop (open or held) or building, held in the server's runs map with a Care plan graph,
// so a building run says its phase word (never a generic working).
const careRun = careRunPlan('balanced', { runRoles: runRolesOf(['R-po-1']) });
const resolved = await resolveGraph(proj, 'wf_shape_slice_req', loadAgentRegistry(), undefined, { transform: (t) => careRunGraph(t, careRun) });
const stepper = { ...buildGraphManifest(resolved.template, resolved.agentsByKey, { overlays: { nodes: resolved.nodes, wires: resolved.wires } }), careRun };
const now = new Date().toISOString();
const step = (nodeId, status = 'done') => ({ key: `x:${nodeId}:1`, executionId: `x:${nodeId}:1`, nodeId, ordinal: 1, cycle: 1, status, startedAt: now, activeMs: 1000, costUsd: 0 });
const { EventEmitter } = await import('node:events');
// A stop is the plan approval's real payload (planStop): a requirement stop (an outline change) or a check stop.
const CHECK = { ok: false, passed: 3, total: 8, items: [{ id: 'tests', label: 'Names its tests', pass: false, detail: 'no test is named' }] };
const stopOf = (run, reason) => planStop(reason === 'criterion'
  ? { run, concern: { kind: 'requirement', title: 'the runner cache cannot be shared', requirements: [] }, node: 'n_refine', criteria: true }
  : reason === 'requirement' ? { run, outlineChange: 'the runner cache needs its own run', node: 'n_refine' } : { run, check: CHECK, node: 'n_refine' });
// Shaper slice 12: the first step (the Care ask) and the Requirements step of a marked run, as their asks carry them.
const CARE_EST = (costUsd) => ({ costUsd, low: costUsd * 0.8, high: costUsd * 1.2 });
const CARE_ASK = (run) => ({ id: `q${run}`, kind: 'care', care: { size: 'large',
  facts: { touches: [], requirements: 12, subsystems: ['server'], screens: true, size: 'large' },
  pick: { position: 'balanced', reason: 'Worca picks Balanced: it touches the screens and the server' },
  positions: { lean: { description: 'Lean does', estimate: CARE_EST(12) }, balanced: { description: 'Balanced does', estimate: CARE_EST(18) },
    thorough: { description: 'Thorough does', estimate: CARE_EST(24) } }, estimateCap: null,
  history: { lean: { enough: false, line: 'Lean: not enough history yet' }, balanced: { enough: false, line: 'Balanced: not enough history yet' },
    thorough: { enough: false, line: 'Thorough: not enough history yet' } }, names: {}, modelsLine: null } });
const REQ_ASK = (run) => ({ id: `q${run}`, kind: 'plan', nodeId: 'n_reqrefine', executionId: 'x:n_reqrefine:1', plan: { nodeId: 'n_reqrefine',
  port: 'requirements', file: 'requirements.md', round: 1, revisable: true, smallRuns: true, decisions: [],
  criteria: { ok: true, passed: 2, total: 2, items: [{ id: 'R-po-1', label: 'R-po-1 · The merge gate blocks a red build', pass: true, example: 'a red build' },
    { id: 'R-qa-1', label: 'R-qa-1 · The gate is tested', pass: true, example: 'a test' }],
  criteria: [{ id: 'R-po-1', text: 'The merge gate blocks a red build' }, { id: 'R-qa-1', text: 'The gate is tested' }] } } });
// s13: a gate stop is the review loop's real payload (gateStop): the Reviewer objects after its fix cycles ran out.
const GATE_ISSUES = [{ severity: 'major', title: 'The cache key misses the lockfile', role: 'Reviewer' }];
const gateOf = (run) => ({ id: `q${run}`, kind: 'gate', nodeId: 'n_review', executionId: 'x:n_review:1', issues: GATE_ISSUES,
  stop: gateStop({ run, issues: GATE_ISSUES, fixCycles: 2, nodeId: 'n_review' }) });
// s13: a plain clarify ask of the shaping run, several questions.
const clarifyOf = (run) => ({ id: `q${run}`, kind: 'clarify', nodeId: 'n_clarify', executionId: 'x:n_clarify:1', questions: [
  { id: 'cache', question: 'Which cache should the runner keep between runs?', options: ['node_modules', 'The npm cache', 'None'], recommended: 'The npm cache' },
  { id: 'scope', question: 'Should the merge gate cover draft pull requests?', options: ['Yes', 'No'], recommended: 'No' }] });
const ORDER = ['n_task', 'n_clarify', 'n_plan', 'n_roles', 'n_refine', 'n_tests', 'n_impl', 'n_review'];
const liveIds = [];
function liveRun(featureId, run, pid, how) {
  const orch = new EventEmitter();
  // slice 7: the line surface seeds busy run 6 at n_review; s13: a gate stop waits at n_review, a clarify ask at n_clarify
  const at = how.stop === 'objection' ? 'n_review' : how.stop ? 'n_refine' : how.ask === 'clarify' ? 'n_clarify' : how.at || 'n_impl';
  const pq = how.stop === 'objection' ? gateOf(run) : how.ask === 'clarify' ? clarifyOf(run) : how.ask === 'care' ? CARE_ASK(run)
    : how.ask === 'requirements' ? REQ_ASK(run)
    : how.stop ? { id: `q${run}`, kind: 'plan', nodeId: 'n_refine', executionId: 'x:n_refine:1',
      plan: { nodeId: 'n_refine', port: 'plan', file: 'plan.md', round: 1, revisable: true, check: CHECK }, stop: stopOf(run, how.stop) } : null;
  orch.state = { id: pid, status: 'running', title: how.title || `Run ${run}`, projectDir: proj, stepper,
    steps: [...ORDER.slice(0, ORDER.indexOf(at)).map((id) => step(id)), step(at, pq ? 'done' : 'start')],
    active: pq ? [] : [{ nodeId: at, executionId: `x:${at}:1` }], tokens: {}, wireDeliveries: {}, warnings: [], endReached: false,
    shaping: { approved: { file: 'plan.md' } } };
  // Slice 7 work: the review fix. Code review sent `how.fix` blocking findings back, so the Implementer runs again while
  // the bar sits on Review.
  if (how.fix) {
    const f = (i) => ({ id: `correctness-1-${i}`, severity: 'major', title: `Finding ${i}`, section: 'Code', fix: 'f', status: 'open' });
    orch.state.steps = [...ORDER.map((id) => step(id)), { ...step('n_impl', 'start'), key: 'x:n_impl:2', executionId: 'x:n_impl:2', ordinal: 2, cycle: 2 }];
    orch.state.active = [{ nodeId: 'n_impl', executionId: 'x:n_impl:2' }];
    orch.state.progressFacts = { roleReview: { nodeId: 'n_review', round: 1 }, reviews: { n_review: { pass: 1, blocking: how.fix } } };
    orch.state.roleReviews = { rounds: [{ pass: 1, round: 1, node: 'n_review', target: 'diff', plan: 'p', roles: [
      { key: 'correctness', label: 'Correctness', skipped: false, checklist: [], findings: Array.from({ length: how.fix }, (_, i) => f(i + 1)) }] }] };
    if (how.title) getDb().prepare('UPDATE pipelines SET title = ? WHERE id = ?').run(how.title, pid);
  }
  orch.getState = () => orch.state;
  orch.runShape = { slice: { feature: featureId, index: run } };
  for (const m of ['answer', 'pause', 'stop']) orch[m] = () => true;
  const id = `run-${pid}`;
  runs.set(id, { id, kind: 'run', pipelineId: pid, status: 'running', events: [], pendingQuestion: pq, projectDir: proj, startedAt: Date.now(), orch,
    title: how.title || `Run ${run}`, tags: [], heldStop: how.held ? { id: `q${run}`, after: Number.isInteger(how.after) ? how.after : 2,
      // Slice 8: the held answer is the stop's pick, so the run page draws its receipt line.
      payload: pq && pq.stop ? (pq.stop.options.find((o) => o.value === pq.stop.pick) || pq.stop.options[0]).payload : null } : null });
  liveIds.push(id);
}

/** Slice 7 work: run 9's title, long enough that its plain-wording feature row does not fit at 360px. */
const WORK_TITLE = 'Retry logic for the flaky integration runner on every pull request';
/** The four worlds: the helper's `{done, states}` plus what the world changes after (a change run, a canceled ticket). */
const SPECS = {
  base: { spec: SIXTEEN_RUN_STATES.base },
  busy: { spec: SIXTEEN_RUN_STATES.busy },
  held: { spec: { done: [1], states: { 2: { stop: 'requirement' }, 3: { pipe: 'running' }, 4: { stop: 'check', held: true, after: 3 } } } },
  change: { spec: SIXTEEN_RUN_STATES.base, then: (fx) => fx.setKind(13, 'change') },
  // Slice 8: runs 1, 3 and 11 done, nothing else going: the done rows are mark and title.
  'some-done': { spec: { done: [1, 3, 11], states: {} } },
  // Slice 8: run 4's answer held behind building run 3 and nothing else open, so the feature row names the held run.
  'held-answer': { spec: { done: [1, 2], states: { 3: { pipe: 'running' }, 4: { stop: 'check', held: true, after: 3 } } } },
  failed: { spec: { done: [1, 3, 4], states: { 2: { stop: 'requirement' }, 11: { stop: 'check' }, 5: { pipe: 'error' } } }, then: (fx) => fx.cancelTicket(14) },
  // s6 stops: busy with run 4 answered and building, so its stop line is gone.
  'stops-after': { spec: { done: SIXTEEN_RUN_STATES.busy.done, states: { ...SIXTEEN_RUN_STATES.busy.states, 4: { pipe: 'running' } } } },
  // s13 stops: busy with run 4 at a gate stop (the Reviewer objects) and run 11 at a plain clarify ask.
  'stops-kinds': { spec: { done: SIXTEEN_RUN_STATES.busy.done, states: { ...SIXTEEN_RUN_STATES.busy.states, 4: { stop: 'objection' }, 11: { ask: 'clarify' } } } },
  // s7 line: busy with run 6 reviewing; busy with run 6 not started; slice 1's M5b; only run 2's stop, Ask before each run.
  'line-busy': { spec: SIXTEEN_RUN_STATES.busy, at: { 6: 'n_review' } },
  'line-next': { spec: { done: SIXTEEN_RUN_STATES.busy.done, states: Object.fromEntries(Object.entries(SIXTEEN_RUN_STATES.busy.states).filter(([r]) => r !== '6')) } },
  'line-two': { spec: { done: [1, 2, 3, 4, 9, 11], states: { 5: { pipe: 'paused' }, 8: { pipe: 'running' }, 10: { pipe: 'running' } } } },
  'line-acts': { spec: { done: [1], states: { 2: { stop: 'requirement' } } }, then: (fx) => setApproveEach(fx.featureId, true) },
  // s12 line: run 1 (the planning run's own pipeline, the Chat card's) at the Reviewer, nothing done.
  'line-first': { spec: { done: [], states: { 1: { pipe: 'running' } } }, at: { 1: 'n_review' } },
  // s9 map: base with run 2 done, so its links are gone.
  after2: { spec: { done: [...SIXTEEN_RUN_STATES.base.done, 2], states: Object.fromEntries(Object.entries(SIXTEEN_RUN_STATES.base.states).filter(([r]) => r !== '2')) } },
  // s13 order: every run of the 16 done, run 17 a Verifier change run ([16]) and run 18 a chat change run ([]), both
  // planned: no link holds a run back, so every link is drawn faint, and 17 and 18 stand after the run before them.
  // s17: run 19 an extra run on nothing (dependsOn []), added from the chat card: it stands after run 18, no link into it.
  later: { spec: { done: SIXTEEN_RUN_LINKS.map(({ run }) => run), states: {} },
    links: [...SIXTEEN_RUN_LINKS, { run: 17, dependsOn: [16] }, { run: 18, dependsOn: [] }, { run: 19, dependsOn: [] }],
    then: (fx) => { fx.setKind(17, 'change'); fx.setKind(18, 'change'); fx.setKind(19, 'extra'); } },
  // s16 waiting: run 4 paused (its Resume is pressed for real) while run 9 builds, so the resume is held behind run 9 and
  // run 4 is the Chat card's current run (its footer Resume acts on run 4).
  waiting: { spec: { done: [1, 2, 3], states: { 4: { pipe: 'paused' }, 9: { pipe: 'running' } } } },
  // Slice 7 work: runs 1 to 8 done, run 9 on its review fix with 2 open findings; a long title, so the plain-wording
  // feature row at 360px must cut the detail.
  'work-review-fix': { spec: { done: [1, 2, 3, 4, 5, 6, 7, 8], states: { 9: { pipe: 'running', fix: 2, title: WORK_TITLE } } },
    then: (fx) => getDb().prepare('UPDATE shape_feature_slices SET title = ? WHERE feature_id = ? AND idx = ?').run(WORK_TITLE, fx.featureId, 9) },
  // Slice 10 (small runs) agents-tab: runs 1 to 8 done, run 9 on its review fix with one finding; and run 9 at code
  // review, its four code reviewers at once.
  'agents-tab': { spec: { done: [1, 2, 3, 4, 5, 6, 7, 8], states: { 9: { pipe: 'running', fix: 1, title: WORK_TITLE } } },
    then: (fx) => getDb().prepare('UPDATE shape_feature_slices SET title = ? WHERE feature_id = ? AND idx = ?').run(WORK_TITLE, fx.featureId, 9) },
  // Shaper slice 12: the criteria surface's worlds: run 2 at a requirement stop with no id; the first step asked on run 1
  // and the Requirements step on run 2; every run done, for the Ship card.
  'criteria-stop': { spec: { done: [1], states: { 2: { stop: 'criterion' } } } },
  'criteria-start': { spec: { done: [], states: { 1: { ask: 'care' }, 2: { ask: 'requirements' } } } },
  'criteria-ship': { spec: { done: SIXTEEN_RUN_LINKS.map(({ run }) => run), states: {} }, then: (fx) => {
    // The Verifier's clean check of the last run's head: with the flag on, Ship is ready only then.
    const last = fx.pipelineOf(SIXTEEN_RUN_LINKS.length);
    execFileSync('git', ['branch', '-f', `feat/${last}`], { cwd: proj });
    const o = JSON.parse(getDb().prepare('SELECT outline FROM shape_features WHERE id = ?').get(fx.featureId).outline);
    o.verify = { checks: [{ round: 1, state: 'clean', head: { index: SIXTEEN_RUN_LINKS.length, pipelineId: last },
      headSha: execFileSync('git', ['rev-parse', `feat/${last}`], { cwd: proj, encoding: 'utf8' }).trim(), result: { held: [], gaps: [] } }] };
    getDb().prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify(o), fx.featureId);
  } },
  'agents-four': { spec: { done: [1, 2, 3, 4, 5, 6, 7, 8], states: { 9: { pipe: 'running' } } }, at: { 9: 'n_review' } },
  // s13 order: base with run 3 paused, run 6 stopped and run 5 failed: each map dot is its row's dot.
  // Shaper slice 4: runs 1 to 3 done, nothing waits; and the same with run 4 stopped on a requirement.
  decisions: { spec: { done: [1, 2, 3], states: {} } },
  'decisions-waiting': { spec: { done: [1, 2, 3], states: { 4: { stop: 'requirement' } } } },
  // Shaper slice 11 (H7): a feature saved before the rename, its two old-word lines seeded by the decisions surface.
  'decisions-old': { spec: { done: [1, 2, 3], states: {} } },
  // Shaper slice 16 (R-po-3): 7 long plain picks, stored as the writer shortens them, seeded by the decisions surface.
  'decisions-long-picks': { spec: { done: [1, 2, 3], states: {} } },
  // Shaper slice 18 (R-arch-3): an older feature: its Verifier answers and Clarify answers saved with no record.
  'decisions-older': { spec: { done: [1, 2, 3], states: {} } },
  // Shaper slice 19 (R-qa-4): run 3 is a fix run whose saved goal is the gap goal, its plan approved after one revise.
  'decisions-fix-goal': { spec: { done: [1, 2, 3], states: {} } },
  // Shaper slice 20 (R-po-3): run 3 holds an agent's answered question; the origin holds Clarify answers with no record.
  'decisions-agent-ask': { spec: { done: [1, 2, 3], states: {} } },
  still: { spec: { done: SIXTEEN_RUN_STATES.base.done, states: { ...SIXTEEN_RUN_STATES.base.states, 3: { pipe: 'paused' }, 5: { pipe: 'error' }, 6: { pipe: 'stopped' } } } },
};
/** Seeds one world (cancelling the previous world's tickets and live runs) and its Chat thread; returns the routes. */
function seed(name) {
  for (const id of liveIds.splice(0)) runs.delete(id);
  const { spec, then, at = {}, links } = SPECS[name];
  const fx = world(proj, spec, links ? { links } : {});
  if (then) then(fx);
  for (const [r, how] of Object.entries(spec.states || {})) if (how.stop || (how.pipe || 'running') === 'running') liveRun(fx.featureId, Number(r), fx.pipelineOf(Number(r)), at[r] ? { ...how, at: at[r] } : how);
  const thread = askStore.createThread({ title: `Rows ${name}` });
  const cardId = askStore.newAskId('card');
  askStore.appendMessage(thread.id, { role: 'user', text: 'Plan the merge gate in small runs' });
  askStore.appendMessage(thread.id, { role: 'assistant', status: 'done', text: 'Here is the feature:',
    blocks: [{ kind: 'card', id: cardId, state: 'tracked', card: { type: 'progress', pipelineId: fx.originPipelineId, runId: `run-${fx.originPipelineId}`, projectKey: key, title: 'CI as a trusted merge gate', status: 'done' } }] });
  askStore.linkRun(thread.id, { runId: `run-${fx.originPipelineId}`, cardId, pipelineId: fx.originPipelineId, status: 'done' });
  recordShapePlan({ threadId: thread.id, cardId, title: 'CI as a trusted merge gate' });
  return { card: `#chat/${thread.id}`, pipelineOf: (n) => fx.pipelineOf(n), page: `#feature/${fx.featureId}`, side: '#runs', origin: fx.originPipelineId, featureId: fx.featureId,
    // s5: a started run's page: a live run at #running/ plus its run id, a finished one at #history/ plus key and id.
    run: (n) => (liveIds.includes(`run-${fx.pipelineOf(n)}`) ? `#running/run-${fx.pipelineOf(n)}` : `#history/${key}/${fx.pipelineOf(n)}`) };
}

// ---- chrome + cdp
profile = await mkdtemp(path.join(tmpdir(), 'worca-s4-profile-'));
chrome = spawn(CHROME, ['--headless=new', ...SANDBOX, '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  `--window-size=${WIDE},1400`, '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', 'about:blank'],
{ stdio: ['ignore', 'pipe', 'pipe'] });
let wsUrl = null; let cdpPort = null;
const deadline = Date.now() + 60_000;
while (!wsUrl && Date.now() < deadline) {
  try {
    cdpPort ||= Number(readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]) || null;
    if (!cdpPort) { await sleep(200); continue; }
    const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (page) wsUrl = page.webSocketDebuggerUrl; else await sleep(200);
  } catch { await sleep(250); }
}
if (!wsUrl) { console.error('no devtools target after 60s'); await shutdown(1); }
const ws = new WebSocket(wsUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let msgId = 0; const pending = new Map(); const errors = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id != null) { const p = pending.get(m.id); pending.delete(m.id); if (p) (m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result)); return; }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
};
function cdp(method, params = {}, ms = 15000) {
  const id = ++msgId;
  return new Promise((res, rej) => {
    const to = setTimeout(() => { pending.delete(id); rej(new Error(`CDP TIMEOUT ${method}`)); }, ms);
    pending.set(id, { res: (v) => { clearTimeout(to); res(v); }, rej: (er) => { clearTimeout(to); rej(er); } });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function ev(expr) {
  const r = await cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`EVAL: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}\n${expr}`);
  return r.result.value;
}
async function waitFor(expr, what, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await ev(expr)) return true; await sleep(150); }
  check(false, `waiting for ${what}`);
  return false;
}
async function skipWelcome() {
  const end = Date.now() + 3000;
  while (Date.now() < end) {
    const n = await ev(`(() => { let n = 0; for (const b of document.querySelectorAll('button')) {
      if (!b.offsetParent || !/^(skip|got it)$/i.test(b.textContent.trim()) || !b.closest('dialog, [role=dialog], .viewer-modal, .modal, #welcome-modal')) continue;
      b.click(); n += 1; } return n; })()`);
    await sleep(n ? 300 : 250);
  }
}
let turn = 0;
async function go(hash, theme) {
  turn += 1;
  await cdp('Page.navigate', { url: `${base}/?v=${turn}${hash}` });
  await sleep(600);
  await skipWelcome();
  await ev(`document.documentElement.dataset.theme=${JSON.stringify(theme)};0`);
}
const metrics = (width) => cdp('Emulation.setDeviceMetricsOverride', { width, height: 1400, deviceScaleFactor: 2, mobile: false });
/** A 2x shot of the visible element `sel`, clipped to its box inside the viewport (captureBeyondViewport re-lays the
 *  chat column out). The first-visit notice toast is closed first, so it covers no row. */
const MIN_SHOT_PX = 16;   // one line of text: a one-line run head (a failed run) is 19px; a folded box is 0px
async function shotOf(sel, file, block = 'start') {
  await ev("document.querySelector('.toast[data-key=\"role-defaults\"] .toast-x')?.click();0");
  await sleep(300);
  const box = await ev(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.offsetParent); if (!el) return null;
    el.scrollIntoView({ block: ${JSON.stringify(block)} }); const b = el.getBoundingClientRect();
    return { x: b.left, y: b.top, width: b.width, height: Math.min(b.height, innerHeight - b.top), text: el.innerText.trim().length }; })()`);
  if (!box) { check(false, `${file}: ${sel} is on screen`); return; }
  // A folded or empty box is no evidence: no file is written for it, and the proof fails.
  if (box.height < MIN_SHOT_PX || !box.text) { check(false, `${file}: ${sel} is at least ${MIN_SHOT_PX}px tall and has text (${Math.round(box.height)}px, ${box.text} chars), no shot written`); return; }
  await sleep(200);
  const { data } = await cdp('Page.captureScreenshot', { format: 'png',
    clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: box.width + 16, height: box.height + 16, scale: 1 } });
  const out = path.join(SHOTS, file);
  await writeFile(out, Buffer.from(data, 'base64'));
  results.shots.push(out);
}

/** The painted dot's signature, the same on every surface (all paint through paintStatusDot): its is-… classes (the
 *  pulse included) and its symbol (test/helpers/shape-surfaces.mjs dotSig). */
const SIG_SRC = `(dot) => dot ? [...dot.classList].filter((c) => c.startsWith('is-')).sort().join(' ') + '|' + (dot.dataset.symbol || '') : ''`;
/** Every numbered run row of the list under `rootSel`: run, word, data-mark, dot class and symbol, height, whether the
 *  word wraps, the word colour, and the ink tokens resolved in this theme (rgb). */
const ROWS = (rootSel) => `(() => {
  const SIG = ${SIG_SRC};
  const root = [...document.querySelectorAll(${JSON.stringify(rootSel)})].find((r) => r.offsetParent);
  if (!root) return null;
  const tone = (v) => { const p = document.createElement('span'); p.style.color = v; root.append(p); const c = getComputedStyle(p).color; p.remove(); return c; };
  const ink = { 'amber-ink-strong': tone('var(--amber-ink-strong)'), 'red-ink-strong': tone('var(--red-ink-strong)'), 'ink-2': tone('var(--ink-2)') };
  // Slice 16 (R-qa-5): the page ground as the browser computes it, from a probe painted background: var(--bg).
  const probe = document.createElement('div'); probe.style.cssText = 'background: var(--bg)'; document.body.append(probe);
  const bg = getComputedStyle(probe).backgroundColor; probe.remove();
  const rows = [...root.querySelectorAll('.run-member')].filter((li) => li.offsetParent && li.dataset.key !== 'planning').map((li) => {
    const st = li.querySelector('.run-member-state'); const dot = li.querySelector('.status-dot');
    const lh = st ? parseFloat(getComputedStyle(st).lineHeight) || 20 : 20;
    return { run: Number(li.querySelector('.run-member-num')?.textContent || 0), word: st ? st.textContent : null, mark: li.dataset.mark || null,
      dot: dot ? dot.className : '', symbol: dot ? dot.dataset.symbol || null : null, height: Math.round(li.getBoundingClientRect().height * 10) / 10,
      wrap: !!st && (st.getBoundingClientRect().height > lh + 1 || st.scrollWidth > st.clientWidth + 1),
      color: st ? getComputedStyle(st).color : null, second: !!li.querySelector('.run-member-line'), sig: SIG(dot),
      name: li.querySelector('a.run-member-title')?.getAttribute('aria-label') || null };
  });
  return { rows, ink, bg, theme: document.documentElement.dataset.theme || '' };
})()`;
/** Slice 16 (R-qa-5): the WCAG contrast of two computed rgb() colours. */
function contrastOf(fg, bgc) {
  const lum = (c) => {
    const [r, g, b] = String(c).match(/[\d.]+/g).slice(0, 3).map((v) => Number(v) / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [a, b] = [lum(fg), lum(bgc)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}
/** The checks one list must pass, for every world. */
function judgeRows(where, m, width) {
  if (!m) { check(false, `${where}: the run rows are on screen`); return null; }
  const at = (n) => m.rows.find((r) => r.run === n) || {};
  const off = m.rows.filter((r) => Math.abs(r.height - 32) > 0.5 || r.wrap || r.second);
  check(m.rows.length === 16 && off.length === 0, `${where}: 16 run rows, each one 32px line, no word wraps (off: ${JSON.stringify(off.map((r) => [r.run, r.word, r.height]))})`);
  const pulse = m.rows.filter((r) => /\bis-pulse\b/.test(r.dot) && r.mark !== 'live');
  check(pulse.length === 0, `${where}: only rows whose data-mark is live carry is-pulse (${JSON.stringify(pulse.map((r) => r.run))})`);
  const live = m.rows.filter((r) => r.mark === 'live');
  check(live.every((r) => r.word && !/^working$/i.test(r.word.trim())), `${where}: a live word is never working (${JSON.stringify(live.map((r) => [r.run, r.word]))})`);
  const sym = m.rows.filter((r) => r.symbol).map((r) => [r.mark, r.symbol]);
  check(sym.every(([mk, s]) => (mk === 'ask' && s === 'question') || (mk === 'failed' && s === 'alert')), `${where}: "?" only on an open stop, "!" only on a failed run (${JSON.stringify(sym)})`);
  for (const r of m.rows.filter((x) => x.mark === 'ask' || x.mark === 'failed')) {
    const want = r.mark === 'ask' ? m.ink['amber-ink-strong'] : m.ink['red-ink-strong'];
    check(r.color === want, `${where}: run ${r.run}'s word "${r.word}" reads ${r.mark === 'ask' ? '--amber-ink-strong' : '--red-ink-strong'} (${r.color} vs ${want})`);
    // Slice 16 (R-qa-5): on the light page the word reads at least 4.5:1 against the computed --bg.
    const ratio = contrastOf(r.color, m.bg);
    results.contrast.push({ where, run: r.run, word: r.word, mark: r.mark, color: r.color, bg: m.bg, theme: m.theme, ratio: Math.round(ratio * 100) / 100 });
    if (m.theme === 'light') check(ratio >= 4.5, `${where}: run ${r.run}'s "${r.word}" reads ${ratio.toFixed(2)}:1 on --bg ${m.bg} (at least 4.5)`);
  }
  // Slice 8: a done row has no word, so no colour to read.
  const plain = m.rows.filter((r) => r.mark && r.word != null && r.mark !== 'ask' && r.mark !== 'failed' && r.color !== m.ink['ink-2']);
  check(plain.length === 0, `${where}: every other word keeps --ink-2 (${JSON.stringify(plain.map((r) => r.run))})`);
  results.rows.push({ where, width, ink: m.ink, rows: m.rows });
  return at;
}
/** The words and marks each world must show. */
const WANT = {
  busy: (at, where) => {
    check(at(9).word === 'next' && /is-ink-ring/.test(at(9).dot), `${where}: run 9 next on the ink ring (${at(9).word}, ${at(9).dot})`);
    check(at(7).word === 'waits for run 2 (needs you), 6' && /is-grey-ring/.test(at(7).dot), `${where}: run 7 waits for run 2 (needs you), 6 (${at(7).word})`);
    check(at(5).word === 'failed' && at(5).symbol === 'alert', `${where}: run 5 failed with the "!"`);
  },
  base: (at, where) => {
    check(at(7).word === 'waits for run 2 (needs you), 6' && /is-grey-ring/.test(at(7).dot), `${where}: run 7 waits for run 2 (needs you), 6 on the grey ring (${at(7).word})`);
    check(at(12).word === 'waits for run 7, 10' && /is-grey-ring/.test(at(12).dot), `${where}: run 12 waits for run 7, 10 (${at(12).word})`);
    check(at(9).word === 'next' && /is-ink-ring/.test(at(9).dot), `${where}: run 9 next on the ink ring (${at(9).word}, ${at(9).dot})`);
    check(at(2).word === 'waiting for you' && at(2).symbol === 'question', `${where}: run 2 waiting for you with the "?"`);
  },
  held: (at, where, rows) => {
    check(at(4).word === 'Answered · continues after run 3' && /is-dashed-ring/.test(at(4).dot) && !at(4).symbol, `${where}: run 4 Answered · continues after run 3 on the dashed ring, no glyph (${at(4).word}, ${at(4).dot})`);
    check(!rows.some((r) => /^next/.test(r.word || '')), `${where}: no row reads next or next · small change run while run 4's answer is held`);
  },
  change: (at, where) => {
    check(at(13).word === 'next · small change run' && /is-ink-ring/.test(at(13).dot), `${where}: run 13 next · small change run on the ink ring (${at(13).word})`);
  },
  failed: (at, where) => {
    check(at(5).word === 'failed' && at(5).symbol === 'alert' && /is-red/.test(at(5).dot), `${where}: run 5 failed with the red "!"`);
    check(at(6).word === 'waits for run 5 (failed)', `${where}: run 6 waits for run 5 (failed) (${at(6).word})`);
    check(at(14).mark === null && !!at(14).word, `${where}: run 14 (its ticket canceled) keeps today's row, no mark (${at(14).word})`);
    for (const n of [15, 16]) check(at(n).mark === 'faint' && /is-grey-ring/.test(at(n).dot) && !!at(n).word, `${where}: run ${n} (cannot start) names why on the grey ring (${at(n).word})`);
  },
};
const SURFACES = { card: '.chat-rc-members', page: '#group-detail div.gpage-runs',
  // s5: the Runs list's expanded feature group, and the run page head.
  side: '.runs-members.srows', run: '.run-state-line' };
/** s5: the dev state words a run page head detail must not restate beside the shared word (plan D8). */
const DEV_STATE = ['needs you', 'paused', 'waiting', 'working', 'failed', 'stopped', 'running'];
const devSegs = (detail) => String(detail || '').split(' · ').map((x) => x.trim()).filter((x) => DEV_STATE.includes(x.toLowerCase()) || /^starts /i.test(x));
/** s5: the feature group's row in the Runs list, and a click on its ⌄ when it is closed. */
const groupSel = (featureId) => `.runs-item[data-row-key=${JSON.stringify(`chain:${featureId}`)}]`;
const EXPAND = (featureId) => `(() => { const it = document.querySelector(${JSON.stringify(groupSel(featureId))}); if (!it) return false;
  const b = it.querySelector(':scope > .runs-row-tail .runs-expand[data-chain-key]'); if (!b) return false;
  if (b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`;
/** s5: the 16 member rows of the expanded feature group: run, word (.runs-row-sub), data-mark, dot signature and box, its
 *  strips, the word colour, and whether the run number and the word are visible (not clipped). */
const SIDE_ROWS = (featureId) => `(() => {
  const SIG = ${SIG_SRC};
  const root = document.querySelector(${JSON.stringify(`${groupSel(featureId)} > .runs-members.srows`)});
  if (!root || !root.offsetParent) return null;
  const vw = document.documentElement.clientWidth;
  const rows = [...root.querySelectorAll(':scope > .runs-item[data-level="member"]')].map((it) => {
    const a = it.querySelector(':scope > a.runs-row'); const title = a.querySelector(':scope > .runs-row-title');
    const sub = a.querySelector(':scope > .runs-row-sub'); const dot = it.querySelector(':scope > .runs-pick > .status-dot');
    const run = Number.parseInt(title ? title.textContent : '', 10);
    const num = String(run); const tb = title.getBoundingClientRect();
    const rg = document.createRange(); const tn = [...title.childNodes].find((n) => n.nodeType === 3 && n.textContent.startsWith(num));
    let numSeen = false;
    if (tn) { rg.setStart(tn, 0); rg.setEnd(tn, num.length); const nb = rg.getBoundingClientRect(); numSeen = nb.width > 0 && nb.left >= 0 && nb.right <= Math.min(tb.right, vw) + 0.5; }
    const sb = sub ? sub.getBoundingClientRect() : null;
    const db = dot ? dot.getBoundingClientRect() : null; const ib = it.getBoundingClientRect();
    const stage = a.querySelector(':scope > .runs-stage');
    return { run, word: sub ? sub.textContent : null, name: a.getAttribute('aria-label') || a.querySelector('.runs-row-title').textContent, mark: it.dataset.mark || null, dot: dot ? dot.className : '', symbol: dot ? dot.dataset.symbol || null : null, sig: SIG(dot),
      color: sub ? getComputedStyle(sub).color : null,
      centre: db ? { x: db.left + db.width / 2 - ib.left, y: db.top + db.height / 2 - (title ? tb.top + tb.height / 2 : ib.top) } : null,
      stage: stage ? [...stage.querySelectorAll('.run-prog-mark')].map((x) => x.textContent.trim()) : null,
      numSeen, subSeen: !!sb && (!sub.textContent || (sb.width > 0 && sb.left >= 0 && sb.right <= vw + 0.5 && sub.scrollWidth <= sub.clientWidth + 1)) };
  }).filter((r) => Number.isInteger(r.run));
  return { rows };
})()`;
/** s5: the run page head as the person sees it: the header's state line (its dot, word and step), shown on every tab, and
 *  the detail of the status card under it (.rd-sheet .run-status), which repeats neither the word nor the step. */
const RUN_HEAD = `(() => {
  const SIG = ${SIG_SRC};
  const line = [...document.querySelectorAll('.run-state-line')].find((x) => x.offsetParent);
  if (!line) return null;
  const card = line.closest('.rd, .hd')?.querySelector('.rd-sheet .run-status');
  const word = line.querySelector('.run-state-word'); const step = line.querySelector('.run-state-step');
  const detail = card?.querySelector('.run-status-detail');
  const dot = line.firstElementChild;
  const said = [step && !step.hidden ? step.textContent.replace(/^ · /, '') : '', detail && !detail.hidden ? detail.textContent : ''].filter(Boolean).join(' · ');
  return { hash: location.hash, word: word ? word.textContent : null, detail: said, sig: SIG(dot), dot: dot ? dot.className : '' };
})()`;
/** Slice 7: a working word without its stage lead ("Review · fixing 1 finding" → "fixing 1 finding", "Build" → ''). */
const STAGE_WORDS = ['Plan', 'Build', 'Review', 'Ready'];
const withoutStage = (word) => { const w = String(word ?? ''); const lead = STAGE_WORDS.find((x) => w === x || w.startsWith(`${x} · `));
  return lead ? w.slice(lead.length).replace(/^ · /, '') : w; };
/** s5: the side list must say what the card says, for the same world, theme and run. */
function judgeSide(where, side, card) {
  if (!side) { check(false, `${where}: the feature group's member rows are on screen`); return; }
  const cat = (n) => card.rows.find((r) => r.run === n) || {};
  check(side.rows.length === 16, `${where}: 16 member rows (${side.rows.length})`);
  // Slice 7 (D10): beside its stage bar a working row says the card's word without its stage lead (the bar names it).
  const said = (r) => (r.stage && r.mark === 'live' ? withoutStage(cat(r.run).word) : cat(r.run).word);
  const diff = side.rows.filter((r) => r.word !== said(r) || r.sig !== cat(r.run).sig || r.mark !== cat(r.run).mark);
  check(diff.length === 0, `${where}: every member's word (a barred live one without its stage lead), dot and data-mark equal the card's (${JSON.stringify(diff.map((r) => [r.run, r.word, r.sig, r.mark, '≠', cat(r.run).word, cat(r.run).sig, cat(r.run).mark]))})`);
  const live = side.rows.filter((r) => r.mark === 'live');
  // A barred working row says only its detail, or nothing: the bar says the stage.
  check(live.every((r) => !/^working$/i.test(String(r.word || '').trim())), `${where}: a live word is never working (${JSON.stringify(live.map((r) => [r.run, r.word]))})`);
  const staged = live.filter((r) => r.stage);
  check(live.length === 0 || (staged.length > 0 && staged.every((r) => JSON.stringify(r.stage) === JSON.stringify(['Plan', 'Build', 'Review', 'Ready']))),
    `${where}: a live member keeps its .runs-stage strips with the four run-prog-mark marks (${JSON.stringify(live.map((r) => [r.run, r.stage]))})`);
  for (const mk of ['ask', 'failed']) {
    const want = (card.rows.find((r) => r.mark === mk) || {}).color;
    for (const r of side.rows.filter((x) => x.mark === mk)) check(r.color === want, `${where}: run ${r.run}'s runs-row-sub "${r.word}" takes the card's ${mk} ink (${r.color} vs ${want})`);
  }
  // The dashed ring's centre against a plain dot's centre (a done row's green dot) in the same list.
  const plain = side.rows.find((r) => r.mark === 'done' && r.centre && !r.stage);
  for (const r of side.rows.filter((x) => x.mark === 'after' && x.centre)) {
    const dx = plain ? Math.abs(r.centre.x - plain.centre.x) : Infinity; const dy = plain ? Math.abs(r.centre.y - plain.centre.y) : Infinity;
    check(dx <= 1 && dy <= 1, `${where}: run ${r.run}'s dashed ring centre is within 1px of a plain dot's centre (dx ${dx.toFixed?.(2)}, dy ${dy.toFixed?.(2)})`);
  }
  results.rows.push({ where, side: side.rows });
}
/** What a list shows when it never got its 16 marked rows: the hash, its rows, marked rows and words. */
const SEEN = (rootSel) => `(() => { const lis = [...document.querySelectorAll(${JSON.stringify(`${rootSel} .run-member`)})];
  return { hash: location.hash, rows: lis.length, marked: lis.filter((li) => li.dataset.mark).length, words: lis.slice(0, 18).map((li) => li.querySelector('.run-member-state, .run-member-line')?.textContent) }; })()`;
// 16 run rows with their marks painted (a canceled run keeps today's row: no mark), then a moment to settle.
const ready = (rootSel) => `(() => { const lis = [...document.querySelectorAll(${JSON.stringify(`${rootSel} .run-member`)})].filter((li) => li.offsetParent && li.dataset.key !== 'planning');
  return lis.length === 16 && lis.filter((li) => li.dataset.mark).length >= 15; })()`;

/** s5: open the Runs list and expand the feature group; false when its member rows never show. */
async function openSide(routes, theme, where) {
  await go(routes.side, theme);
  // A narrow #runs reopens the last opened item (the feature page) over the list: its Back returns to the list.
  await sleep(400);
  await ev(`(() => { const b = [...document.querySelectorAll('.gpage-back')].find((x) => x.offsetParent); if (b) b.click(); return !!b; })()`);
  if (!await waitFor(EXPAND(routes.featureId), `${where}: the feature group row in the Runs list`)) return false;
  return waitFor(`(() => { const r = (${SIDE_ROWS(routes.featureId)}); return !!r && r.rows.length === 16 && r.rows.filter((x) => x.mark).length >= 15; })()`, `${where}: 16 marked member rows`);
}
/** s5: the run page heads this proof shoots, per world: started runs only (a run not started has no page, plan D11). */
const RUN_SHOTS = { busy: [2, 5, 6], held: [4] };
const cardOf = new Map();   // `${world}|${theme}` → the card's rows at 1280px

await cdp('Page.enable'); await cdp('Runtime.enable');
for (const name of WORLDS) {
  const routes = seed(name);
  { const r = await fetch(`${base}/api/shape/pipelines/${encodeURIComponent(routes.origin)}/card`); const c = r.ok ? await r.json() : null;
    check(!!c && c.smallRuns === true && !!c.feature, `${name}: the planning run's card is the marked one card (HTTP ${r.status}, smallRuns ${c && c.smallRuns}, slices ${c && c.feature ? c.feature.slices.length : 0})`); }
  for (const theme of THEMES) {
    await metrics(WIDE);
    for (const surface of ['card', 'page']) {
      const where = `${name} ${surface}, ${theme}, ${WIDE}px`;
      await go(routes[surface], theme);
      if (!await waitFor(ready(SURFACES[surface]), `${where}: 16 marked run rows`)) { log(`  seen: ${JSON.stringify(await ev(SEEN(SURFACES[surface])))}`); continue; }
      await skipWelcome(); await sleep(500);
      const m = await ev(ROWS(SURFACES[surface]));
      if (surface === 'card' && m) cardOf.set(`${name}|${theme}`, m);
      const at = judgeRows(where, m, WIDE);
      if (at) WANT[name](at, where, m.rows);
      await shotOf(surface === 'card' ? '.chat-rc' : SURFACES.page, `rows-${name}-${surface}-${theme}.png`);
    }
    const card = cardOf.get(`${name}|${theme}`);
    // s5 side: the Runs list member rows.
    { const where = `${name} side, ${theme}, ${WIDE}px`;
      if (!card) check(false, `${where}: the card's rows to compare with`);
      else if (await openSide(routes, theme, where)) {
        await skipWelcome(); await sleep(500);
        judgeSide(where, await ev(SIDE_ROWS(routes.featureId)), card);
        await shotOf(`${groupSel(routes.featureId)}`, `rows-${name}-side-${theme}.png`);
      } else log(`  seen: ${JSON.stringify(await ev(`(() => ({ hash: location.hash, groups: [...document.querySelectorAll('.runs-item[data-row-key^="chain:"]')].map((x) => x.dataset.rowKey) }))()`))}`);
    }
  }
  if (name === 'busy') {
    // s5: the Runs list at 360px in light, before any run page is opened (#runs would reopen it over the list).
    await metrics(SIDE_NARROW);
    const where = `busy side, light, ${SIDE_NARROW}px`;
    if (await openSide(routes, 'light', where)) {
      await skipWelcome(); await sleep(500);
      const side = await ev(SIDE_ROWS(routes.featureId));
      // A done or detail-less working row has no word to see.
      const hid = side ? side.rows.filter((r) => !r.numSeen || (r.word && !r.subSeen)) : [];
      check(!!side && side.rows.length === 16 && hid.length === 0, `${where}: each member's run number and runs-row-sub word stay visible (${JSON.stringify(hid.map((r) => [r.run, r.word, r.numSeen, r.subSeen]))})`);
      results.rows.push({ where, width: SIDE_NARROW, side: side && side.rows });
      await shotOf(`${groupSel(routes.featureId)}`, 'rows-busy-side-360-light.png');
    }
    await metrics(WIDE);
  }
  // s5 run: the run page head of each started run this world shoots, in both themes.
  for (const n of RUN_SHOTS[name] || []) {
    for (const theme of THEMES) {
      const where = `${name} run ${n} page head, ${theme}, ${WIDE}px`;
      const want = (cardOf.get(`${name}|${theme}`)?.rows || []).find((r) => r.run === n);
      if (!want) { check(false, `${where}: the card's row to compare with`); continue; }
      await metrics(WIDE);
      await go(routes.run(n), theme);
      // The head paints dev's word first and the shared one once the groups have loaded: wait for the card's word.
      const end = Date.now() + 20000; let h = null;
      while (Date.now() < end) { h = await ev(RUN_HEAD); if (h && h.word === want.word && h.sig === want.sig) break; await sleep(200); }
      await skipWelcome(); await sleep(400);
      h = await ev(RUN_HEAD);
      if (!h) {
        check(false, `${where}: the header's state line is on screen`);
        log(`  seen: ${JSON.stringify(await ev(`(() => ({ hash: location.hash, heads: [...document.querySelectorAll('.rd-sheet .run-status')].map((x) => [x.closest('[id]')?.id, !!x.offsetParent, x.textContent.slice(0, 60)]), views: [...document.querySelectorAll('.view:not(.hidden)')].map((x) => x.id) }))()`))}`);
        continue;
      }
      check(h.word === want.word && h.sig === want.sig, `${where}: the head's word and dot equal the card's (${h.word} ${h.sig} vs ${want.word} ${want.sig}, ${h.hash})`);
      check(!/^working$/i.test(String(h.word).trim()), `${where}: a live word is never working (${h.word})`);
      const dev = devSegs(h.detail);
      check(dev.length === 0, `${where}: the step and run-status-detail restate no dev state word (needs you, paused, waiting, working, failed, stopped, running, starts …): "${h.detail}"`);
      results.rows.push({ where, head: h, card: { word: want.word, sig: want.sig, mark: want.mark } });
      await shotOf(SURFACES.run, `rows-${name}-run${n}-${theme}.png`, 'center');   // the page's sticky tabs cover a head scrolled to the top
    }
  }
  if (name === 'base') {
    // Runs 7 and 12 at 375px in light: their long waiting words stay on one line.
    await metrics(NARROW);
    for (const surface of ['card', 'page']) {
      const where = `base ${surface}, light, ${NARROW}px`;
      await go(routes[surface], 'light');
      if (!await waitFor(ready(SURFACES[surface]), `${where}: 16 marked run rows`)) continue;
      const m = await ev(ROWS(SURFACES[surface]));
      const rows = m ? m.rows.filter((r) => r.run === 7 || r.run === 12) : [];
      results.rows.push({ where, width: NARROW, ink: m && m.ink, rows });
      check(rows.length === 2 && rows.every((r) => Math.abs(r.height - 32) <= 0.5 && !r.wrap && !r.second), `${where}: runs 7 and 12 stay one 32px line (${JSON.stringify(rows.map((r) => [r.run, r.word, r.height, r.wrap]))})`);
    }
  }
}
// ---- s6 stops: the Chat card's open stop list (busy), a refused Resume, Approve on run 4, and the list after run 4.
const STOPS_ROOT = '.chat-rc ol.chat-rc-stops';
const BUSY_STOP_LINES = ['Run 2 · plan approval · holds up 7, 8, 12, 15, 16', 'Run 4 · plan approval · holds up 5, 6, 7, 12, 16',
  'Run 5 failed · holds up 6, 7, 12, 16', 'Run 11 · plan approval · holds up 13, 14, 15, 16'];
const REFUSED = 'Slice 6 is still going';
/** Every visible stop line: run, text, dot class and symbol, height, its .qpanel (visible, data-qrun), its Resume. */
const STOP_LINES = `(() => {
  const root = [...document.querySelectorAll(${JSON.stringify(STOPS_ROOT)})].find((r) => r.offsetParent);
  if (!root) return null;
  const card = root.closest('.chat-rc');
  const lines = [...root.querySelectorAll('li.chat-rc-stop')].map((li) => {
    const dot = li.querySelector('.chat-rc-stop-line .status-dot'); const q = li.querySelector('.chat-rc-stop-q .qpanel');
    const b = li.querySelector('.chat-rc-stop-resume'); const err = li.querySelector('.chat-rc-stop-err');
    // s13: what the open line's step card shows. Its own panel only (qHost > .qpanel), never a nested one.
    const qHost = li.querySelector('.chat-rc-stop-q'); const own = qHost && qHost.querySelector(':scope > .qpanel');
    const seen = (sel) => { const el = own && own.querySelector(sel); return !!el && getComputedStyle(el).display !== 'none' && !!el.offsetParent; };
    const cs = own && getComputedStyle(own); const foot = own && own.querySelector('.qpanel-foot');
    const lineRow = li.querySelector('.chat-rc-stop-line');
    const style = qHost ? { banner: seen('.qpanel-head'), head: seen('.step-head'), kind: own ? own.dataset.kind || null : null,
      pad: cs ? { top: cs.paddingTop, left: cs.paddingLeft } : null, foot: foot ? getComputedStyle(foot).flexWrap : null,
      margin: getComputedStyle(qHost).marginTop,
      runs: (li.innerText.match(new RegExp('\\\\bRun ' + li.dataset.run + '\\\\b', 'g')) || []).length,
      asked: [...li.querySelectorAll('.qtext')].some((t) => !!t.offsetParent) } : null;
    return { run: Number(li.dataset.run), text: li.querySelector('.chat-rc-stop-text')?.textContent || '', dot: dot ? dot.className : '',
      symbol: dot ? dot.dataset.symbol || null : null, height: Math.round(li.getBoundingClientRect().height * 10) / 10,
      lineHeight: lineRow ? Math.round(lineRow.getBoundingClientRect().height * 10) / 10 : null, inner: li.innerText, style,
      title: li.querySelector('.chat-rc-stop-text')?.title || '',
      qpanel: q ? { visible: !!q.offsetParent && !q.classList.contains('hidden'), qrun: q.dataset.qrun || null } : null,
      resume: b ? { label: b.getAttribute('aria-label'), visible: !!b.offsetParent, disabled: b.disabled } : null,
      err: err && !err.hidden ? err.textContent : '' };
  });
  return { lines, footerResume: !!card.querySelector('.chat-rc-factions [data-act="feature-resume"]') };
})()`;
/** Records each /answer request's body in the page, so the proof reads which run an Approve names. */
const TAP_ANSWERS = `(() => { if (window.__answers) return 0; window.__answers = []; const f = window.fetch;
  window.fetch = (u, o) => { try { if (/[/]answer$/.test(String(u).split('?')[0])) window.__answers.push({ url: String(u), body: o && o.body ? JSON.parse(o.body) : null }); } catch {} return f(u, o); }; return 0; })()`;
const LINE_MAX_PX = 32.5;   // slice 6: a .chat-rc-stop-line row is one line
/** s13 (R-ux-5): each open line's step card draws as the card question, each fact once. A plan or gate panel has the
 *  card's 16px top padding; a clarify or form panel has 0px (its .qblock carries it), as the card question's does. */
function judgeStopStyle(where, l) {
  const s = l.style;
  if (!s) return;
  const top = s.kind === 'clarify' || s.kind === 'form' ? '0px' : '16px';
  check(s.banner === false, `${where}: run ${l.run}'s line shows no .qpanel-head banner`);
  check(s.head === false, `${where}: run ${l.run}'s line shows no .step-head`);
  check(!!s.pad && s.pad.top === top && s.pad.left === '0px', `${where}: run ${l.run}'s ${s.kind} panel has the card's padding, ${top} top and 0px left (${JSON.stringify(s.pad)})`);
  check(s.foot === null || s.foot === 'wrap', `${where}: run ${l.run}'s foot wraps (${s.foot})`);
  check(s.margin === '0px', `${where}: run ${l.run}'s question host adds no top margin (${s.margin})`);
  check(s.runs === 1, `${where}: run ${l.run}'s line reads "Run ${l.run}" once (${s.runs})`);
  check(s.asked === true, `${where}: run ${l.run}'s question text is visible`);
  check(!/ready for your approval/.test(l.inner) && !/\bShape \d+\/\d+/.test(l.inner), `${where}: run ${l.run}'s line has no "ready for your approval" and no "Shape N/M"`);
}
async function stopsShot(routes, theme, file, want, width = WIDE) {
  await metrics(width);
  await go(routes.card, theme);
  const where = `stops ${file}`;
  if (!await waitFor(`(() => { const m = (${STOP_LINES}); return !!m && m.lines.length === ${want.length}; })()`, `${where}: ${want.length} stop lines`)) {
    log(`  seen: ${JSON.stringify(await ev(STOP_LINES))}`); return null;
  }
  await skipWelcome(); await sleep(500);
  const m = await ev(STOP_LINES);
  check(JSON.stringify(m.lines.map((l) => l.text)) === JSON.stringify(want), `${where}: the lines in run order read ${JSON.stringify(want)} (${JSON.stringify(m.lines.map((l) => l.text))})`);
  check(!m.footerResume, `${where}: the footer has no second Resume (feature-resume)`);
  for (const l of m.lines.filter((x) => x.symbol !== 'alert')) {
    const runId = `run-${routes.pipelineOf(l.run)}`;
    check(!!l.qpanel && l.qpanel.visible && l.qpanel.qrun === runId, `${where}: run ${l.run}'s line holds a mounted, visible .qpanel with data-qrun ${runId} (${JSON.stringify(l.qpanel)})`);
    judgeStopStyle(where, l);
  }
  // R-qa-9: each row is one line at 1280px and at 360px; a long text ellipsises and keeps the whole line as its tooltip.
  for (const l of m.lines) {
    check(l.lineHeight !== null && l.lineHeight <= LINE_MAX_PX, `${where}: run ${l.run}'s .chat-rc-stop-line is one line, at most ${LINE_MAX_PX}px (${l.lineHeight}px)`);
    check(l.title === l.text, `${where}: run ${l.run}'s line text is its own tooltip (${JSON.stringify(l.title)})`);
  }
  results.rows.push({ where, theme, stops: m.lines });
  return m;
}
if ((!process.env.WORLD && !process.env.SURFACE) || process.env.SURFACE === 'stops') {
  for (const theme of THEMES) {
    const routes = seed('busy');
    const m = await stopsShot(routes, theme, `stops-busy-card-${theme}.png`, BUSY_STOP_LINES);
    if (m) {
      const five = m.lines.find((l) => l.run === 5) || {};
      check(/\bis-red\b/.test(five.dot) && five.symbol === 'alert' && !!five.resume && five.resume.visible && five.resume.label === 'Resume run 5',
        `stops busy ${theme}: run 5's dot is red with the "!" and its Resume is visible (${five.dot}, ${JSON.stringify(five.resume)})`);
      check(m.lines.filter((l) => l.resume).length === 1, `stops busy ${theme}: one Resume in the list`);
      await shotOf(STOPS_ROOT, `stops-busy-card-${theme}.png`);
      // Run 5's Resume is refused: run 6 is going. The refusal shows on its line and Resume comes back.
      await ev(`document.querySelector(${JSON.stringify(`${STOPS_ROOT} li[data-run="5"] .chat-rc-stop-resume`)}).click();0`);
      if (await waitFor(`(() => { const m = (${STOP_LINES}); const l = m && m.lines.find((x) => x.run === 5); return !!l && l.err.includes(${JSON.stringify(REFUSED)}) && !l.resume.disabled; })()`, `stops refused ${theme}: run 5's line shows "${REFUSED}…" with Resume enabled`)) {
        const l = (await ev(STOP_LINES)).lines.find((x) => x.run === 5);
        check(true, `stops refused ${theme}: "${l.err}"`);
        results.rows.push({ where: `stops refused ${theme}`, line: l });
        await shotOf(STOPS_ROOT, `stops-refused-${theme}.png`);
      }
      // Approve on run 4's real mounted step card: the request must name run 4 (a refusal from the mock is fine).
      await ev(TAP_ANSWERS);
      // A check stop is drawn from the shared description: its other button builds the plan as it is (an approve).
      const LI4 = JSON.stringify(`${STOPS_ROOT} li[data-run="4"]`);
      const clicked = await ev(`(() => { const li = document.querySelector(${LI4});
        const b = li && [...li.querySelectorAll('.qpanel .stopa-other')].find((x) => x.offsetParent && !x.disabled);
        if (!b) return null; const t = b.textContent.trim(); b.click(); return t; })()`);
      check(!!clicked, `stops approve ${theme}: run 4's step card has a Build-as-is button (${clicked})`);
      const want4 = `run-${routes.pipelineOf(4)}`;
      if (clicked && await waitFor('(window.__answers || []).length > 0', `stops approve ${theme}: an /answer request`)) {
        const sent = await ev('window.__answers');
        results.rows.push({ where: `stops approve ${theme}`, answers: sent });
        check(sent.length >= 1 && sent.every((a) => a.body && a.body.runId === want4), `stops approve ${theme}: the Approve posts run 4's run id ${want4} (pipeline ${routes.pipelineOf(4)}) (${JSON.stringify(sent.map((a) => a.body && a.body.runId))})`);
      }
    }
    // Run 4 answered and building: three lines remain, runs 2, 5 and 11.
    const after = seed('stops-after');
    const a = await stopsShot(after, theme, `stops-after-${theme}.png`, [BUSY_STOP_LINES[0], BUSY_STOP_LINES[2], BUSY_STOP_LINES[3]]);
    if (a) {
      check(JSON.stringify(a.lines.map((l) => l.run)) === '[2,5,11]', `stops after ${theme}: runs 2, 5 and 11 (${JSON.stringify(a.lines.map((l) => l.run))})`);
      await shotOf(STOPS_ROOT, `stops-after-${theme}.png`);
    }
    // s13: run 4 at a gate stop and run 11 at a clarify ask pass the same style checks as the plan stops.
    const kinds = seed('stops-kinds');
    const k = await stopsShot(kinds, theme, `stops-kinds-card-${theme}.png`, [BUSY_STOP_LINES[0], 'Run 4 · gate · holds up 5, 6, 7, 12, 16',
      BUSY_STOP_LINES[2], 'Run 11 · questions · holds up 13, 14, 15, 16']);
    if (k) await shotOf(STOPS_ROOT, `stops-kinds-card-${theme}.png`);
  }
  // s13: the busy list at 360px in light: each line stays one line and reads its run once.
  const narrow = await stopsShot(seed('busy'), 'light', 'stops-busy-card-360-light.png', BUSY_STOP_LINES, SIDE_NARROW);
  if (narrow) await shotOf(STOPS_ROOT, 'stops-busy-card-360-light.png');
  await metrics(WIDE);
}

// ---- s7 line: the feature's state line and need count, on the Chat card head and status, and on the feature page head.
const LINE_WORLDS = {
  busy: { line: 'Run 6 of 16 · Review', done: '2 of 16 runs done', chip: '4 need you' },
  next: { line: 'next: run 9', done: '2 of 16 runs done', chip: '4 need you' },
  two: { line: 'Run 8 of 16 · Build, run 10 · Build', done: '6 of 16 runs done', chip: '' },
  acts: { line: 'Nothing can go on until you act', done: '1 of 16 runs done', chip: '1 needs you' },
  first: { line: 'Run 1 of 16 · Review', done: '0 of 16 runs done', chip: '' },
};
const CHIP_PX = 18;   // the design system's one chip
/** Each surface's head and status: the state line, the [data-need] chips, the count of "need you" in head and status,
 *  the chip height, and the detail's line count (its height over its computed lineHeight). */
const LINE_SURFACES = {
  card: { root: '.chat-rc', head: '.ask-rc-head', status: '.chat-rc-status', detail: '.chat-rc-status .run-status-detail' },
  page: { root: '#group-detail .gpage', head: '.gpage-head', status: '.gpage-card .run-status', detail: '.gpage-card .run-status-detail' },
};
const LINE_READ = (sf) => `(() => {
  const root = [...document.querySelectorAll(${JSON.stringify(sf.root)})].find((x) => x.offsetParent);
  if (!root) return null;
  const head = root.querySelector(${JSON.stringify(sf.head)}); const status = root.querySelector(${JSON.stringify(sf.status)});
  const detail = root.querySelector(${JSON.stringify(sf.detail)});
  const chips = head ? [...head.querySelectorAll('[data-need]')] : [];
  const lh = detail ? parseFloat(getComputedStyle(detail).lineHeight) || 0 : 0;
  const text = (head ? head.textContent : '') + ' ' + (status ? status.textContent : '');
  return { detail: detail ? detail.textContent : null, chips: chips.map((c) => c.textContent), needs: (text.match(/need(s)? you/g) || []).length,
    chipHeight: chips[0] ? Math.round(chips[0].getBoundingClientRect().height * 10) / 10 : null,
    lineHeight: lh, lines: detail && lh ? Math.round(detail.getBoundingClientRect().height / lh) : null,
    detailWidth: detail ? Math.round(detail.getBoundingClientRect().width) : null };
})()`;
/** A 2x shot of the union of the visible boxes of `sels` (the head and its status block). */
async function shotUnion(rootSel, sels, file) {
  await ev("document.querySelector('.toast[data-key=\"role-defaults\"] .toast-x')?.click();0");
  await sleep(300);
  // The chat column scrolls itself after a paint: scroll, let it settle, then measure again right before the capture.
  const measure = (scroll) => ev(`(() => { const root = [...document.querySelectorAll(${JSON.stringify(rootSel)})].find((x) => x.offsetParent); if (!root) return null;
    const els = ${JSON.stringify(sels)}.map((s) => root.querySelector(s)).filter((x) => x && x.offsetParent); if (!els.length) return null;
    if (${scroll}) {
      // Freeze the scrolling ancestors' own scroll calls (the chat sticks to its end on each repaint), then centre the head.
      for (let a = els[0].parentElement; a; a = a.parentElement) {
        if (a.scrollHeight <= a.clientHeight || a.__frozen) continue;
        const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
        Object.defineProperty(a, 'scrollTop', { configurable: true, get() { return d.get.call(this); }, set() {} });
        a.scrollTo = () => {}; a.scrollBy = () => {}; a.__frozen = true;
      }
      els[0].scrollIntoView({ block: 'center' });
    }
    const bs = els.map((e) => e.getBoundingClientRect());
    const x = Math.min(...bs.map((b) => b.left)), y = Math.min(...bs.map((b) => b.top));
    return { x, y, width: Math.max(...bs.map((b) => b.right)) - x, height: Math.min(Math.max(...bs.map((b) => b.bottom)), innerHeight) - y }; })()`);
  await measure(true);
  await sleep(600);
  const box = await measure(false);
  if (!box || box.height < MIN_SHOT_PX) { check(false, `${file}: ${sels.join(' + ')} on screen`); return; }
  const { data } = await cdp('Page.captureScreenshot', { format: 'png',
    clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: box.width + 16, height: box.height + 16, scale: 1 } });
  const out = path.join(SHOTS, file);
  await writeFile(out, Buffer.from(data, 'base64'));
  results.shots.push(out);
}
if ((!process.env.WORLD && !process.env.SURFACE) || process.env.SURFACE === 'line') {
  for (const [name, want] of Object.entries(LINE_WORLDS)) {
    const routes = seed(`line-${name}`);
    for (const theme of THEMES) {
      await metrics(WIDE);
      for (const surface of ['card', 'page']) {
        const sf = LINE_SURFACES[surface];
        const where = `line ${name} ${surface}, ${theme}, ${WIDE}px`;
        const line = surface === 'card' ? `${want.line} · ${want.done}` : want.line;
        await go(routes[surface], theme);
        // The line follows the live snapshots and the feature fetch: wait for its exact text.
        if (!await waitFor(`(() => { const m = (${LINE_READ(sf)}); return !!m && m.detail === ${JSON.stringify(line)}; })()`, `${where}: the line reads "${line}"`)) {
          log(`  seen: ${JSON.stringify(await ev(LINE_READ(sf)))}`); continue;
        }
        await skipWelcome(); await sleep(500);
        const m = await ev(LINE_READ(sf));
        results.rows.push({ where, line: m });
        check(m.detail === line, `${where}: the line reads "${line}" (${m.detail})`);
        if (want.chip) {
          check(JSON.stringify(m.chips) === JSON.stringify([want.chip]) && m.needs === 1, `${where}: the head shows "${want.chip}" once, need you said once (${JSON.stringify(m.chips)}, ${m.needs})`);
          check(Math.abs(m.chipHeight - CHIP_PX) <= 0.5, `${where}: the chip is ${CHIP_PX}px tall (${m.chipHeight})`);
        } else check(m.chips.length === 0 && m.needs === 0, `${where}: no need chip at zero stop lines (${JSON.stringify(m.chips)})`);
        if (surface === 'card') {
          const ok = m.lines === 1;
          if (name === 'busy') check(ok, `${where}: the card detail is 1 line at the card's normal width (${m.lines} lines of ${m.lineHeight}px line-height, ${m.detailWidth}px wide)`);
          else if (!ok) log(`  note ${where}: the card detail takes ${m.lines} lines at ${m.detailWidth}px`);
          // s12: run 1 runs in the card's own pipeline; its row reads the same word as the other surfaces.
          if (name === 'first') {
            const r1 = ((await ev(ROWS('.chat-rc-members'))) || { rows: [] }).rows.find((r) => r.run === 1);
            check(!!r1 && r1.word === 'Review', `${where}: the card's run 1 row reads "Review" (${r1 ? r1.word : 'no row'})`);
          }
        }
        await shotUnion(sf.root, [sf.head, sf.status], `line-${name}-${surface}-${theme}.png`);
      }
    }
  }
}

// ---- s8 links: pointing at run 12, keeping it with Enter, letting go with Escape; nothing moves.
/** Rects of every run row and of the element after the list, rounded to 0.01px, plus the marks and the kept row. */
const LINKS_READ = (rootSel) => `(() => {
  const host = [...document.querySelectorAll(${JSON.stringify(rootSel)})].find((r) => r.offsetParent);
  if (!host) return null;
  const r2 = (v) => Math.round(v * 100) / 100;
  const rect = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { x: r2(b.left), y: r2(b.top), w: r2(b.width), h: r2(b.height) }; };
  const num = (li) => Number(li.querySelector('.run-member-num')?.textContent || 0);
  const rows = [...host.querySelectorAll('.run-member')].map((li) => ({ run: num(li), ...rect(li) }));
  const marked = (sel) => [...host.querySelectorAll(sel)].map(num).sort((a, b) => a - b);
  const bars = [...host.querySelectorAll('.run-member[data-link]')].map((li) => { const cs = getComputedStyle(li, '::before'); return { run: num(li), width: cs.width, opacity: cs.opacity }; });
  return { rows, after: rect(host.nextElementSibling), solid: marked('[data-link="on"]'), dashed: marked('[data-link="by"]'), kept: marked('[data-link-kept]'),
    current: marked('.run-member[aria-current="true"]'), bars, bodyFocused: document.activeElement === document.body };
})()`;
const pressKey = (keyName, code, vk, text) => [['keyDown', text], ['keyUp', undefined]].reduce((p, [type, t]) => p.then(() => cdp('Input.dispatchKeyEvent',
  { type, key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...(t ? { text: t } : {}) })), Promise.resolve());
const posOf = (m) => JSON.stringify({ rows: m.rows, after: m.after });
if ((!process.env.WORLD && !process.env.SURFACE) || process.env.SURFACE === 'links') {
  const routes = seed('base');
  results.links = [];
  for (const theme of THEMES) {
    await metrics(WIDE);
    for (const surface of ['card', 'page']) {
      const sel = SURFACES[surface];
      const where = `links base ${surface}, ${theme}, ${WIDE}px`;
      await go(routes[surface], theme);
      if (!await waitFor(`(() => [...document.querySelectorAll(${JSON.stringify(`${sel} .run-member[data-run]`)})].filter((li) => li.offsetParent).length === 16)()`, `${where}: 16 link rows`)) continue;
      await skipWelcome(); await sleep(500);
      await ev("document.querySelector('.toast[data-key=\"role-defaults\"] .toast-x')?.click();0");
      await ev(`(() => { const li = [...document.querySelectorAll(${JSON.stringify(`${sel} .run-member[data-run="12"]`)})].find((x) => x.offsetParent); li.scrollIntoView({ block: 'center' }); return 0; })()`);
      await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
      await sleep(300);
      const before = await ev(LINKS_READ(sel));
      // 1. point: the mouse on run 12's dot
      const dot = await ev(`(() => { const d = [...document.querySelectorAll(${JSON.stringify(`${sel} .run-member[data-run="12"] .status-dot`)})].find((x) => x.offsetParent);
        const b = d.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
      await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dot.x, y: dot.y });
      await sleep(300);
      const pointed = await ev(LINKS_READ(sel));
      await shotOf(surface === 'card' ? '.chat-rc' : sel, `links-base-${surface}-${theme}.png`, 'center');
      // 2. keep: focus run 12, Enter, then the mouse off the list and the focus on the body
      await ev(`(() => { [...document.querySelectorAll(${JSON.stringify(`${sel} .run-member[data-run="12"]`)})].find((x) => x.offsetParent).focus({ preventScroll: true }); return 0; })()`);
      await pressKey('Enter', 'Enter', 13, '\r');
      await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
      await ev('(() => { document.activeElement?.blur(); document.body.focus(); return 0; })()');
      await sleep(300);
      const kept = await ev(LINKS_READ(sel));
      check(await ev('document.activeElement === document.body'), `${where}: the focus is on the body before the kept shot`);
      await shotOf(surface === 'card' ? '.chat-rc' : sel, `links-kept-base-${surface}-${theme}.png`, 'center');
      // 3. let go: Escape with the focus still on the body
      await pressKey('Escape', 'Escape', 27);
      await sleep(300);
      const released = await ev(LINKS_READ(sel));
      const phases = { before, pointed, kept, released };
      const samePositions = [pointed, kept, released].every((m) => !!m && posOf(m) === posOf(before));
      const solid = pointed && pointed.solid; const dashed = pointed && pointed.dashed;
      results.links.push({ surface, theme, phases, solid, dashed, samePositions });
      const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      check(eq(pointed.solid, [1, 7, 10]) && eq(pointed.dashed, [16]) && pointed.kept.length === 0, `${where}: pointed at 12, solid [1, 7, 10] and dashed [16], nothing kept (${JSON.stringify([pointed.solid, pointed.dashed, pointed.kept])})`);
      check(pointed.bars.length === 4 && pointed.bars.every((b) => b.width === '3px' && b.opacity === '1'), `${where}: each marked row shows its 3px ::before bar (${JSON.stringify(pointed.bars)})`);
      check(eq(kept.solid, [1, 7, 10]) && eq(kept.dashed, [16]) && eq(kept.kept, [12]) && eq(kept.current, [12]) && kept.bodyFocused,
        `${where}: kept with Enter, the marks stay with the focus on the body (${JSON.stringify([kept.solid, kept.dashed, kept.kept, kept.current, kept.bodyFocused])})`);
      check(released.solid.length + released.dashed.length + released.kept.length + released.current.length === 0, `${where}: Escape on the body lets go of every mark`);
      check(samePositions, `${where}: every row and the element after the list keep their rects before, pointed, kept and released`);
    }
  }
}

// ---- s9 map: the run order map mounted on the served page from each world's real card payload.
const MAP_WORLDS = ['base', 'busy', 'held', 'change', 'after2'];
const MAP_NARROW = 240;   // item B: the host width at which the map, drawn at its measured width, still fits
const MAP_BASE_PAIRS = [[2, 7], [2, 8], [3, 4], [3, 10], [4, 5], [5, 6], [6, 7], [7, 12], [8, 15], [9, 16], [10, 12], [12, 16], [13, 14], [14, 15], [15, 16]];
/** Mounts the map in a fixed host (a button before it, for the Tab check) over the page; resolves to the run count. */
const MAP_MOUNT = (slices) => `(async () => {
  document.getElementById('rom-host')?.remove();
  const { renderRunOrderMap } = await import('/shape/run-order-map.mjs');
  const host = document.createElement('div');
  host.id = 'rom-host';
  host.style.cssText = 'position:absolute;left:0;top:0;z-index:2147483647;padding:16px;background:var(--panel);color:var(--ink)';
  const before = document.createElement('button');
  before.type = 'button'; before.id = 'rom-before'; before.className = 'btn btn-sm'; before.textContent = 'Before the map';
  host.append(before, renderRunOrderMap(document, ${JSON.stringify(slices)}));
  document.body.append(host);
  return host.querySelectorAll('.rom-run').length;
})()`;
/** Item B: draws the mounted map again at the width its box measures now, as the feature page does on a resize. */
const MAP_REFIT = (slices) => `(async () => {
  const { renderRunOrderMap } = await import('/shape/run-order-map.mjs');
  const old = document.querySelector('#rom-host .rom');
  const width = old.clientWidth;
  old.replaceWith(renderRunOrderMap(document, ${JSON.stringify(slices)}, { width }));
  return width;
})()`;
/** R-ux-6: a rendered path's points in client px, sampled along it with getPointAtLength (curves included). */
const SAMPLE_PATH = 'const len = p.getTotalLength(); const points = []; for (let k = 0; k <= 160; k += 1) { const q = p.getPointAtLength(len * k / 160); points.push([q.x + sb.left, q.y + sb.top]); }';
/** The mounted map: its links (points in px, sampled along each rendered path, plus the svg's client offset) and every
 *  run's dot and number rects, dot class and data-mark, read from the real layout. */
const MAP_READ = `(() => {
  const host = document.getElementById('rom-host'); const root = host && host.querySelector('.rom');
  if (!root) return null;
  const sb = root.querySelector('svg.rom-links').getBoundingClientRect();
  const rect = (el) => { const b = el.getBoundingClientRect(); return { x0: b.left, y0: b.top, x1: b.right, y1: b.bottom }; };
  const links = [...root.querySelectorAll('path.rom-link')].map((p) => {
    ${SAMPLE_PATH}
    return { from: Number(p.dataset.from), to: Number(p.dataset.to), points, d: p.getAttribute('d') };
  });
  const runs = [...root.querySelectorAll('.rom-run')].map((r) => {
    const dot = r.querySelector('.rom-run .status-dot'); const n = r.querySelector('.rom-n');
    return { run: Number(r.dataset.run), mark: r.dataset.mark || null, dot: dot.className, dotBox: rect(dot), nBox: n ? rect(n) : null };
  });
  return { ariaHidden: root.getAttribute('aria-hidden'), role: root.getAttribute('role'), label: root.getAttribute('aria-label'),
    tabindex: root.getAttribute('tabindex'), links, runs };
})()`;
/** R-ux-6: every (link, run) pair where the sampled link comes within 7px of the centre of a dot it does not join, and
 *  (slice 16, direction d8776dd9f) every sampled link point inside any run's number box (`.nBox`, its own ends' included),
 *  the unit test's rule: the lane runs in the gap between rows. */
function mapTooClose(m) {
  const out = [];
  const near = (q, a, b) => {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]]; const len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / len)) : 0;
    return Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy);
  };
  for (const l of m.links) {
    for (const r of m.runs) {
      if (r.run === l.from || r.run === l.to) continue;
      const c = [(r.dotBox.x0 + r.dotBox.x1) / 2, (r.dotBox.y0 + r.dotBox.y1) / 2];
      let d = Infinity;
      for (let i = 1; i < l.points.length; i += 1) d = Math.min(d, near(c, l.points[i - 1], l.points[i]));
      if (d < 7) out.push(`${l.from}→${l.to} passes ${d.toFixed(1)}px from run ${r.run}'s dot`);
    }
    for (const r of m.runs) {
      const b = r.nBox;
      if (b && l.points.some(([x, y]) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1)) out.push(`${l.from}→${l.to} meets run ${r.run}'s number`);
    }
  }
  return out;
}
if ((!process.env.WORLD && !process.env.SURFACE) || process.env.SURFACE === 'map') {
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  for (const name of MAP_WORLDS) {
    const routes = seed(name);
    const r = await fetch(`${base}/api/shape/pipelines/${encodeURIComponent(routes.origin)}/card`);
    const c = r.ok ? await r.json() : null;
    const slices = c && c.feature ? c.feature.slices : null;
    check(Array.isArray(slices) && slices.length === 16, `map ${name}: the card payload carries the 16 slices (HTTP ${r.status})`);
    if (!slices) continue;
    for (const theme of THEMES) {
      const where = `map ${name}, ${theme}, ${WIDE}px`;
      await metrics(WIDE);
      await go(routes.card, theme);
      // The Chat card's own rows: each run's .chat-rc-members .status-dot class and data-mark, the map's reference.
      if (!await waitFor(ready('.chat-rc-members'), `${where}: the card's 16 marked run rows`)) continue;
      await skipWelcome(); await sleep(500);
      const card = await ev(ROWS('.chat-rc-members'));
      const count = await ev(MAP_MOUNT(slices));
      check(count === 16, `${where}: the map draws 16 runs (${count})`);
      await sleep(400);
      const m = await ev(MAP_READ);
      if (!m) { check(false, `${where}: the map is on the page`); continue; }
      const pairs = m.links.map((l) => [l.from, l.to]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      results.rows.push({ where, map: { pairs, runs: m.runs.map((x) => [x.run, x.mark, x.dot]) } });
      check(m.ariaHidden === null && m.role === 'group' && m.label === 'Run order' && m.tabindex === '-1',
        `${where}: the root is a group named "Run order", not aria-hidden, with tabindex -1 (${m.ariaHidden}, ${m.role}, ${m.label}, ${m.tabindex})`);
      const unparsed = m.links.filter((l) => l.points.length < 2);
      check(unparsed.length === 0, `${where}: every path.rom-link d parses into at least 2 points (${JSON.stringify(unparsed.map((l) => l.d))})`);
      const cross = mapTooClose(m);
      check(cross.length === 0, `${where}: no rendered path.rom-link comes within 7px of the centre of a .rom-run .status-dot it does not join, nor meets any .rom-n number (${JSON.stringify(cross)})`);
      const rowOf = (n) => (card?.rows || []).find((x) => x.run === n);
      const compared = m.runs.filter((x) => { const row = rowOf(x.run); return row && row.mark && !/\bis-violet\b/.test(row.dot); });
      const diff = compared.filter((x) => x.dot !== rowOf(x.run).dot);
      check(compared.length > 0 && diff.length === 0, `${where}: each map dot's class equals the card row's dot class (${compared.length} compared; ${JSON.stringify(diff.map((x) => [x.run, x.dot, '≠', rowOf(x.run).dot]))})`);
      const pulse = m.runs.filter((x) => /\bis-pulse\b/.test(x.dot) !== (x.mark === 'live'));
      check(pulse.length === 0, `${where}: only data-mark="live" dots carry is-pulse (${JSON.stringify(pulse.map((x) => [x.run, x.mark]))})`);
      if (name === 'base') check(JSON.stringify(pairs) === JSON.stringify(MAP_BASE_PAIRS), `${where}: the links are exactly the 15 base pairs (${JSON.stringify(pairs)})`);
      if (name === 'after2') check(await ev(`document.querySelectorAll('#rom-host path.rom-link[data-from="2"]').length`) === 0 && !m.links.some((l) => l.from === 2), `${where}: run 2 is done, so no data-from="2" link`);
      await shotOf('#rom-host', `map-${name}-${theme}.png`);
      // Narrowed to MAP_NARROW and drawn at its box's width, the map has no sideways scroll, and Tab from the button
      // before it never lands inside it.
      await ev(`(() => { const h = document.getElementById('rom-host'); h.style.width = '${MAP_NARROW}px'; h.style.boxSizing = 'border-box'; return 0; })()`);
      await sleep(200);
      await ev(MAP_REFIT(slices));
      await sleep(200);
      const scroll = await ev(`(() => { const r = document.querySelector('#rom-host .rom'); return { sw: r.scrollWidth, cw: r.clientWidth }; })()`);
      check(scroll.sw <= scroll.cw, `${where}: narrowed to ${MAP_NARROW}px the map fits with no sideways scroll (scrollWidth ${scroll.sw} <= clientWidth ${scroll.cw})`);
      await ev(`document.getElementById('rom-before').focus();0`);
      const inside = [];
      for (let i = 0; i < 3; i += 1) {
        await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
        await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
        await sleep(100);
        inside.push(await ev(`(() => { const a = document.activeElement; return !!a && !!a.closest('.rom'); })()`));
      }
      check(!inside.some(Boolean), `${where}: three Tab presses from the button before the map never focus inside .rom (${JSON.stringify(inside)})`);
      await ev(`document.getElementById('rom-host')?.remove();0`);
    }
  }
}

// ---- s10 order: Show order on the feature page's Runs tab, closed first, opened by a real click, closed on return.
const ORDER_WORLDS = ['base', 'busy', 'later', 'still'];
/** s13: the run count each order world draws (later adds runs 17 and 18 to the 16; s17: and run 19 an extra run on
 *  nothing (dependsOn [])). */
const ORDER_RUNS = { later: 19 };
/** s13: the open Show order map on the feature page, as MAP_READ reads it, plus each path's classes and stroke, the
 *  resolved --line-2 and --ink-3 strokes in this theme, and each feature page row's dot class. */
const ORDER_MAP_READ = `(() => {
  const gp = [...document.querySelectorAll('#group-detail .gpage')].find((x) => x.offsetParent);
  const root = gp && gp.querySelector('.rom');
  if (!root) return null;
  const sb = root.querySelector('svg.rom-links').getBoundingClientRect();
  const rect = (el) => { const b = el.getBoundingClientRect(); return { x0: b.left, y0: b.top, x1: b.right, y1: b.bottom }; };
  const tone = (v) => { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.style.stroke = v; root.querySelector('svg.rom-links').append(p); const c = getComputedStyle(p).stroke; p.remove(); return c; };
  const links = [...root.querySelectorAll('path.rom-link')].map((p) => {
    ${SAMPLE_PATH}
    return { from: Number(p.dataset.from), to: Number(p.dataset.to), points, cls: [...p.classList].join(' '), stroke: getComputedStyle(p).stroke };
  });
  const runs = [...root.querySelectorAll('.rom-run')].map((r) => {
    const dot = r.querySelector('.status-dot'); const n = r.querySelector('.rom-n');
    return { run: Number(r.dataset.run), mark: r.dataset.mark || null, dot: dot.className, dotBox: rect(dot), nBox: rect(n) };
  });
  const rows = [...gp.querySelectorAll('.gpage-runs .run-member')].filter((li) => li.offsetParent && li.dataset.key !== 'planning')
    .map((li) => ({ run: Number(li.querySelector('.run-member-num')?.textContent || 0), dot: li.querySelector('.status-dot')?.className || '' }));
  return { links, runs, rows, line2: tone('var(--line-2)'), ink3: tone('var(--ink-3)'), hint: gp.querySelector('.gpage-order-hint')?.textContent || '' };
})()`;
/** s13: the agreed mock's Show order at its resting frame (run 1 done, run 2 asks, run 3 builds), opened in this theme. */
const MOCK_URL = new URL('../plans/shaper-refresh/run-order-mock.html', import.meta.url).href;
async function mockShot(theme) {
  await cdp('Page.navigate', { url: `${MOCK_URL}?t=${theme}` });
  await sleep(900);
  await ev(`document.documentElement.dataset.theme=${JSON.stringify(theme)};0`);
  const opened = await ev(`(() => { const t = document.getElementById('page-order'); if (!t) return false; t.click(); return t.getAttribute('aria-expanded') === 'true'; })()`);
  check(opened, `mock, ${theme}: #page-order opens the mock's Show order`);
  await sleep(400);
  await shotOf('.screen.page', `mock-order-${theme}.png`);
}
/** s13: one page with the app's open Show order (left) and the mock's (right), shot as order-vs-mock-{world}-{theme}.png
 *  (R-ux-6: `pair` names another output, as order-vs-mock-rest-{theme}.png for the resting frame). */
async function sideBySide(name, theme, pair = name) {
  const app = path.join(SHOTS, `order-open-${name}-${theme}.png`);
  const mock = path.join(SHOTS, `mock-order-${theme}.png`);
  if (!existsSync(app) || !existsSync(mock)) { check(false, `order-vs-mock-${pair}-${theme}.png: both halves were shot`); return; }
  const src = (f) => `data:image/png;base64,${readFileSync(f).toString('base64')}`;
  await metrics(WIDE);   // the pair page is wide, whatever width the app's shot was taken at
  await cdp('Page.navigate', { url: 'about:blank' });
  await sleep(300);
  await ev(`(() => { document.documentElement.dataset.theme = ${JSON.stringify(theme)};
    document.body.style.cssText = 'margin:0;padding:16px;background:${theme === 'dark' ? '#1b1b1a' : '#fff'};font:13px system-ui;color:${theme === 'dark' ? '#eee' : '#222'}';
    document.body.innerHTML = '<div id="pair" style="display:flex;gap:24px;align-items:flex-start">'
      + '<figure style="margin:0"><figcaption>App · ${name}</figcaption><img style="width:640px"></figure>'
      + '<figure style="margin:0"><figcaption>Mock · resting frame</figcaption><img style="width:640px"></figure></div>';
    const [a, m] = document.querySelectorAll('#pair img'); a.src = ${JSON.stringify(src(app))}; m.src = ${JSON.stringify(src(mock))};
    return 0; })()`);
  await waitFor(`[...document.querySelectorAll('#pair img')].every((i) => i.complete && i.naturalWidth > 0)`, `order-vs-mock-${pair}-${theme}: both images loaded`);
  await shotOf('#pair', `order-vs-mock-${pair}-${theme}.png`);
}
const ORDER_NARROW = 360;
/** s17: scroll the open map's own box to its right end, so the shot shows the last runs (19 in later). Since item B the
 *  map fits its box, so this moves nothing; it stays a harmless safety net. */
const ROM_TO_END = `(() => { const r = document.querySelector('#group-detail .rom'); if (r) r.scrollLeft = r.scrollWidth; return r ? r.scrollLeft : null; })()`;
/** The feature page's Show order block: the toggle, the body, the map, and the rects the checks compare. */
const ORDER_READ = `(() => {
  const gp = [...document.querySelectorAll('#group-detail .gpage')].find((x) => x.offsetParent);
  if (!gp) return null;
  const t = gp.querySelector('.gpage-order-toggle'); const body = gp.querySelector('.gpage-order-body');
  const panel = gp.querySelector('.gpage-panel[data-tab="runs"]');
  const rect = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left, y: b.top, r: b.right, b: b.bottom }; };
  const roms = gp.querySelectorAll('.rom');
  const first = [...gp.querySelectorAll('.gpage-runs .run-member')].find((li) => li.offsetParent);
  const pr = panel ? panel.getBoundingClientRect().right - parseFloat(getComputedStyle(panel).paddingRight || '0') : null;
  return { text: t ? t.textContent : null, expanded: t ? t.getAttribute('aria-expanded') : null, bodyHidden: body ? body.hidden : null,
    roms: roms.length, romHidden: roms[0] ? roms[0].getAttribute('aria-hidden') : null,
    romRole: roms[0] ? roms[0].getAttribute('role') : null, romName: roms[0] ? roms[0].getAttribute('aria-label') : null, runs: roms[0] ? roms[0].querySelectorAll('.rom-run').length : 0,
    focused: !!t && document.activeElement === t, toggle: rect(t), panelRight: pr, state: rect(gp.querySelector('.gpage-card .run-status')),
    body: rect(body), first: rect(first),
    romScroll: roms[0] ? { sw: roms[0].scrollWidth, cw: roms[0].clientWidth } : null,
    docScroll: { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth } };
})()`;
/** A fresh mount of the feature page: navigate, reload, then wait for a member row with its word (the feature view). */
async function freshOrderPage(routes, theme, where) {
  await go(routes.page, theme);
  await cdp('Page.reload');
  await sleep(900);
  await skipWelcome();
  await ev(`document.documentElement.dataset.theme=${JSON.stringify(theme)};0`);
  const ok = await waitFor(`(() => [...document.querySelectorAll('#group-detail div.gpage-runs .run-member')].some((li) => li.offsetParent
    && (li.querySelector('.run-member-state')?.textContent || '').trim()))()`, `${where}: a member row with its word (the feature view landed)`);
  if (ok) { await sleep(500); await ev("document.querySelector('.toast[data-key=\"role-defaults\"] .toast-x')?.click();0"); await sleep(200); }
  return ok;
}
/** Real CDP input: the mouse moves to the visible toggle's centre, presses and releases. */
async function clickToggle() {
  const p = await ev(`(() => { const t = [...document.querySelectorAll('#group-detail .gpage-order-toggle')].find((x) => x.offsetParent); if (!t) return null;
    const b = t.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  if (!p) return false;
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
  await sleep(400);
  return true;
}
const scrollToToggle = () => ev(`(() => { const t = [...document.querySelectorAll('#group-detail .gpage-order-toggle')].find((x) => x.offsetParent); if (t) t.scrollIntoView({ block: 'center' }); return !!t; })()`);
/** Drawings and Show order toggles inside `sel`'s visible element (null when it is not on screen). */
const NO_DRAWING = (sel) => `(() => { const h = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.offsetParent); if (!h) return null;
  return { roms: h.querySelectorAll('.rom, .rom-run').length, toggles: h.querySelectorAll('.gpage-order-toggle').length
    + [...h.querySelectorAll('button')].filter((b) => /^(Show|Hide) order$/.test(b.textContent.trim())).length }; })()`;
/** Leaves the open page for `away` by hash, comes back, and answers whether Show order reads closed with no map. */
async function returnClosed(routes, away) {
  await ev(`location.hash = ${JSON.stringify(away)};0`);
  await sleep(900);
  await ev(`location.hash = ${JSON.stringify(routes.page)};0`);
  await waitFor(`[...document.querySelectorAll('#group-detail .gpage-order-toggle')].some((x) => x.offsetParent)`, `the toggle after ${away} and back`);
  await sleep(400);
  const back = await ev(ORDER_READ);
  results.order.push({ away, back });
  return !!back && back.expanded === 'false' && back.roms === 0;
}
// ---- R-ux-6 (D11): pointing at and keeping run 3's row marks the open map; the marks and the ring are still.
/** The open map's marks: lit runs, lit and dimmed links, whether the lit paths are the last children, their strokes. */
const MARKS_READ = `(() => {
  const gp = [...document.querySelectorAll('#group-detail .gpage')].find((x) => x.offsetParent);
  const root = gp && gp.querySelector('.rom');
  if (!root) return null;
  const key = (p) => p.dataset.from + '→' + p.dataset.to;
  const kids = [...root.querySelector('svg.rom-links').children];
  const lit = kids.filter((p) => p.classList.contains('is-lit'));
  const dim = kids.filter((p) => p.classList.contains('is-dim'));
  const tone = (v) => { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.style.stroke = v; root.querySelector('svg.rom-links').append(p); const c = getComputedStyle(p).stroke; p.remove(); return c; };
  return { runs: [...root.querySelectorAll('.rom-run.is-lit')].map((r) => Number(r.dataset.run)), lit: lit.map(key).sort(), dim: dim.length,
    litLast: kids.slice(kids.length - lit.length).every((p) => p.classList.contains('is-lit')),
    litStroke: lit.map((p) => [getComputedStyle(p).stroke, getComputedStyle(p).strokeWidth]), dimOpacity: dim.map((p) => getComputedStyle(p).opacity),
    ink: tone('var(--ink)'), marked: root.querySelectorAll('.is-lit, .is-dim').length };
})()`;
/** Run n's ring (.rom-run.is-lit::before, centred on the 0×0 run box) and number: rect, opacity, border, background. */
const RING_READ = (n) => `(() => {
  const gp = [...document.querySelectorAll('#group-detail .gpage')].find((x) => x.offsetParent);
  const r = gp && gp.querySelector('.rom .rom-run[data-run="${n}"]');
  if (!r) return null;
  const b = r.getBoundingClientRect(); const cs = getComputedStyle(r, '::before');
  const w = parseFloat(cs.width); const h = parseFloat(cs.height);
  const num = r.querySelector('.rom-n'); const nb = num.getBoundingClientRect();
  let behind = null;
  for (let a = r.parentElement; a && !behind; a = a.parentElement) { const c = getComputedStyle(a).backgroundColor; if (c && c !== 'transparent' && !/^rgba\\(.*,\\s*0\\)$/.test(c)) behind = c; }
  return { mark: r.dataset.mark || null, ring: { x: b.left - w / 2, y: b.top - h / 2, w, h, opacity: cs.opacity, content: cs.content, border: cs.borderTopWidth + ' ' + cs.borderTopStyle },
    dot: getComputedStyle(r.querySelector('.status-dot')).opacity, nBottom: nb.bottom, bg: getComputedStyle(num).backgroundColor, behind };
})()`;
/** The feature page's running animations: only the live dots' pulse may be among them. */
const ANIMS_READ = `(() => {
  const gp = [...document.querySelectorAll('#group-detail .gpage')].find((x) => x.offsetParent);
  const all = document.getAnimations();
  return { all: all.length, gp: !!gp, inside: all.filter((a) => { const t = a.effect && a.effect.target; return !!t && !!gp && gp.contains(t); })
    .map((a) => ({ name: a.animationName || a.transitionProperty || a.constructor.name, cls: String(a.effect.target.className?.baseVal ?? a.effect.target.className), pseudo: a.effect.pseudoElement || null })) };
})()`;
/** Run n's row number, in view: the Show order block stays at the top (where shotOf puts it, so a shot never scrolls the
 *  pointer onto another row); a row below the fold is scrolled to the centre instead. */
const rowPoint = (n) => ev(`(() => { const gp = [...document.querySelectorAll('#group-detail .gpage')].find((x) => x.offsetParent);
  const t = gp && gp.querySelector('.gpage-runs .run-member[data-run="${n}"] .run-member-num'); if (!t) return null;
  gp.querySelector('.gpage-order')?.scrollIntoView({ block: 'start' });
  if (t.getBoundingClientRect().bottom > innerHeight) t.scrollIntoView({ block: 'center' });
  const b = t.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
const mouseTo = (p) => cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
async function mouseClick(p) {
  await mouseTo(p);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
}
async function pressEscape() {
  for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
}
const THREE_MARKS = { runs: [3], lit: ['3→10', '3→4'], dim: 13 };
const marksOk = (m) => !!m && JSON.stringify([m.runs, m.lit, m.dim]) === JSON.stringify([THREE_MARKS.runs, THREE_MARKS.lit, THREE_MARKS.dim]) && m.litLast
  && m.litStroke.every(([c, w]) => c === m.ink && w === '2px') && m.dimOpacity.every((o) => o === '0.18');
async function orderMarks(theme, where) {
  const away = { x: 4, y: 4 };
  const p3 = await rowPoint(3);
  if (!p3) { check(false, `${where}: run 3's row is on screen`); return; }
  // 1. the real pointer on run 3's row
  await mouseTo(p3); await sleep(300);
  const hover = await ev(MARKS_READ);
  results.order.push({ where, hover });
  check(marksOk(hover), `${where}: pointing at run 3's row: .rom-run[data-run="3"] and exactly 3→4 and 3→10 are is-lit (last children, 2px --ink), the other 13 is-dim at .18 (${JSON.stringify(hover)})`);
  await shotOf('#group-detail .gpage-order', `order-hover-base-${theme}.png`);
  const still = await ev(MARKS_READ);
  check(marksOk(still), `${where}: the hover shot still shows run 3's marks (${JSON.stringify(still && [still.runs, still.lit, still.dim])})`);
  // 2. a click keeps them after the pointer leaves
  await mouseClick(await rowPoint(3) || p3); await sleep(200);
  await mouseTo(away); await sleep(300);
  const kept = await ev(MARKS_READ);
  results.order.push({ where, kept });
  check(marksOk(kept), `${where}: kept run 3 keeps the same marks after the pointer leaves (${JSON.stringify(kept)})`);
  const ring = await ev(RING_READ(3));
  check(!!ring && ring.ring.w === 22 && ring.ring.h === 22 && ring.ring.border === '2px solid', `${where}: run 3's ring is 22px with a 2px solid border (${JSON.stringify(ring && ring.ring)})`);
  check(!!ring && ring.ring.y >= ring.nBottom - 0.5, `${where}: the ring's top ${ring && ring.ring.y} is at or below the number's bottom ${ring && ring.nBottom}`);
  check(!!ring && !!ring.behind && ring.bg === ring.behind, `${where}: the number's background ${ring && ring.bg} is its nearest painted ancestor's ${ring && ring.behind}`);
  await shotOf('#group-detail .gpage-order', `order-kept-base-${theme}.png`);
  const anims = await ev(ANIMS_READ);
  const inside = anims ? anims.inside : [];
  const other = inside.filter((a) => a.name !== 'wr-pulse' || !/\bstatus-dot\b/.test(a.cls) || a.pseudo);
  const pulses = inside.filter((a) => a.name === 'wr-pulse').length;
  check(pulses > 0 && other.length === 0, `${where}: getAnimations() on the feature page holds the live dots' wr-pulse (${pulses}) and nothing else (${JSON.stringify(other)}; ${JSON.stringify(anims && [anims.all, anims.gp])})`);
  // 3. the ring on a live run stays still while its dot pulses: two reads 400ms apart
  const live = (await ev(ORDER_MAP_READ))?.runs.find((r) => r.mark === 'live')?.run;
  if (live == null) check(false, `${where}: a live run to ring`);
  else {
    if (live !== 3) { await mouseClick(await rowPoint(live)); await sleep(200); await mouseTo(away); await sleep(300); }
    const a = await ev(RING_READ(live)); await sleep(400); const b = await ev(RING_READ(live));
    check(!!a && !!b && a.mark === 'live' && JSON.stringify(a.ring) === JSON.stringify(b.ring), `${where}: live run ${live}'s kept ring reads the same rect and opacity 400ms apart (${JSON.stringify([a && a.ring, b && b.ring, a && a.dot, b && b.dot])})`);
  }
  // 4. Escape lets go: no mark is left
  await pressEscape(); await sleep(300);
  const gone = await ev(MARKS_READ);
  check(!!gone && gone.marked === 0, `${where}: Escape leaves 0 is-lit and 0 is-dim in the map (${gone && gone.marked})`);
}
const closedOk = (m) => !!m && m.text === 'Show order' && m.expanded === 'false' && m.bodyHidden === true && m.roms === 0;
if ((!process.env.WORLD && !process.env.SURFACE) || process.env.SURFACE === 'order') {
  results.order = [];
  for (const name of ORDER_WORLDS) {
    const routes = seed(name);
    for (const theme of THEMES) {
      const where = `order ${name}, ${theme}, ${WIDE}px`;
      await metrics(WIDE);
      if (!await freshOrderPage(routes, theme, where)) continue;
      // 1. closed on the first open of the Runs tab
      await scrollToToggle();
      const closed = await ev(ORDER_READ);
      check(closedOk(closed), `${where}: first open reads Show order, aria-expanded="false", a hidden body and 0 .rom (${JSON.stringify(closed && [closed.text, closed.expanded, closed.bodyHidden, closed.roms])})`);
      await shotOf('#group-detail .gpage-panel[data-tab="runs"]', `order-closed-${name}-${theme}.png`);
      // 2. a real click opens it; nothing above the toggle moves
      await scrollToToggle();
      const before = await ev(ORDER_READ);
      await clickToggle();
      const open = await ev(ORDER_READ);
      results.order.push({ where, closed, before, open });
      if (!open) { check(false, `${where}: the feature page is on screen after the click`); continue; }
      check(open.text === 'Hide order' && open.expanded === 'true' && open.bodyHidden === false, `${where}: the click reads Hide order with aria-expanded="true" and the body shown (${JSON.stringify([open.text, open.expanded, open.bodyHidden])})`);
      const want = ORDER_RUNS[name] || 16;
      check(open.roms === 1 && open.romHidden === null && open.romRole === 'group' && open.romName === 'Run order' && open.runs === want,
        `${where}: one .rom, a group named "Run order" and not aria-hidden, with ${want} .rom-run, 16 outside later (${open.roms}, ${open.romHidden}, ${open.romRole}, ${open.romName}, ${open.runs})`);
      check(open.focused, `${where}: activeElement is still the .gpage-order-toggle after the click`);
      check(!!open.toggle && open.panelRight != null && Math.abs(open.toggle.r - open.panelRight) <= 1, `${where}: the toggle's right edge sits within 1px of the Runs panel's (${open.toggle && open.toggle.r} vs ${open.panelRight})`);
      check(!!before && !!before.state && !!open.state && Math.abs(before.state.y - open.state.y) < 0.5 && Math.abs(before.state.b - open.state.b) < 0.5, `${where}: the state line keeps its rect (${JSON.stringify([before && before.state, open.state])})`);
      check(!!open.first && !!open.body && open.first.y >= open.body.b - 0.5, `${where}: the first run row sits below the open body (${open.first && open.first.y} >= ${open.body && open.body.b})`);
      // s13: faint links once none holds a run back, later runs after the run before them, the row's dot on still runs.
      const om = await ev(ORDER_MAP_READ);
      if (!om) check(false, `${where}: the open map is readable`);
      else {
        results.order.push({ where, map: { links: om.links.map((l) => [l.from, l.to, l.cls, l.stroke]), runs: om.runs.map((x) => [x.run, x.dot]), line2: om.line2 } });
        const cross = mapTooClose(om);
        check(cross.length === 0, `${where}: no rendered path.rom-link comes within 7px of the centre of a dot it does not join (${JSON.stringify(cross)})`);
        check(om.hint.includes('every link is drawn faint') && !/are not drawn/.test(om.hint), `${where}: the hint reads the s13 words (${om.hint})`);
        const faint = om.links.filter((l) => /\bis-faint\b/.test(l.cls));
        if (name === 'later') {
          const x = (n) => { const r = om.runs.find((q) => q.run === n); return r ? (r.dotBox.x0 + r.dotBox.x1) / 2 : NaN; };
          check(x(17) > x(16), `${where}: run 17's dot stands right of run 16's (${x(17)} > ${x(16)})`);
          check(x(18) > x(17), `${where}: run 18 (buildsOn []) stands right of run 17, the run before it (${x(18)} > ${x(17)})`);
          check(x(18) > x(1), `${where}: run 18 is not in the first column (${x(18)} > ${x(1)})`);
          // s17: run 19 (an extra run, buildsOn []) stands exactly one column right of run 18, never in the first column.
          check(x(19) > x(18) && Math.abs((x(19) - x(18)) - (x(18) - x(17))) <= 1, `${where}: run 19 (extra, buildsOn []) stands one column right of run 18 (${x(19) - x(18)} vs ${x(18) - x(17)})`);
          check(x(19) > x(1), `${where}: run 19 is not in the first column (${x(19)} > ${x(1)})`);
          check(!om.links.some((l) => l.to === 19), `${where}: no link is drawn into run 19 (${JSON.stringify(om.links.filter((l) => l.to === 19).map((l) => [l.from, l.to]))})`);
          check(om.links.length === 19 && faint.length === om.links.length, `${where}: every one of the 19 path.rom-link has is-faint (${faint.length} of ${om.links.length})`);
          const off = om.links.filter((l) => l.stroke !== om.line2);
          check(om.line2 && om.line2 !== om.ink3 && off.length === 0, `${where}: each faint stroke is the resolved --line-2 ${om.line2} (${JSON.stringify(off.map((l) => [l.from, l.to, l.stroke]))})`);
        } else {
          check(faint.length === 0 && om.links.length > 0, `${where}: a link holds a run back, so no path is is-faint (${faint.length} of ${om.links.length})`);
        }
        if (name === 'still') {
          const diff = [3, 5, 6].map((n) => [n, om.runs.find((q) => q.run === n)?.dot, om.rows.find((q) => q.run === n)?.dot]).filter(([, a, b]) => !a || a !== b);
          check(diff.length === 0, `${where}: runs 3, 5 and 6 each carry their feature page row's .status-dot class (${JSON.stringify(diff)})`);
          const ring = [3, 5, 6].filter((n) => /\bis-grey-ring\b/.test(om.runs.find((q) => q.run === n)?.dot || ''));
          check(ring.length === 0, `${where}: none of runs 3, 5 and 6 is is-grey-ring (${JSON.stringify(ring)})`);
        }
      }
      if (name === 'later') await ev(ROM_TO_END);   // s17: run 19 stands past the box's right edge; show it in the shot
      await shotOf('#group-detail .gpage-panel[data-tab="runs"]', `order-open-${name}-${theme}.png`);
      if (name === 'base') await orderMarks(theme, where);
      // 3. another view and back: closed on return. Side by side (split, 1280px) #runs keeps this page open beside the
      // list, so it is no return; #chat/new is. The slide layout's #runs return is checked in the 360px pass below.
      check(await returnClosed(routes, '#chat/new'), `${where}: closed again on return from #chat/new`);
      // 4. no drawing on the Chat card or the Runs list (the s10 worlds: their readiness waits on 16 marked rows)
      if (!['base', 'busy'].includes(name)) continue;
      await go(routes.card, theme);
      if (await waitFor(ready('.chat-rc-members'), `${where}: the card's 16 marked run rows`)) {
        const card = await ev(NO_DRAWING('.chat-rc'));
        check(!!card && card.roms === 0 && card.toggles === 0, `${where}: no drawing and no Show order on the Chat card (.chat-rc) (${JSON.stringify(card)})`);
      }
      if (await openSide(routes, theme, `${where} side`)) {
        const list = await ev(NO_DRAWING('#runs-list'));
        check(!!list && list.roms === 0 && list.toggles === 0, `${where}: no drawing and no Show order in the Runs list (${JSON.stringify(list)})`);
      }
    }
  }
  // 5. one 360px light shot of busy, open: neither the page nor the map's own box scrolls sideways (item B)
  {
    const routes = seed('busy');
    const where = `order busy, light, ${ORDER_NARROW}px`;
    await metrics(ORDER_NARROW);
    if (await freshOrderPage(routes, 'light', where)) {
      await scrollToToggle();
      await clickToggle();
      const m = await ev(ORDER_READ);
      results.order.push({ where, open: m });
      check(!!m && m.expanded === 'true' && m.roms === 1 && m.runs === 16, `${where}: open with the 16-run map (${JSON.stringify(m && [m.expanded, m.roms, m.runs])})`);
      check(!!m && m.docScroll.sw <= m.docScroll.cw, `${where}: the document has no horizontal scroll (scrollWidth ${m && m.docScroll.sw} <= ${m && m.docScroll.cw})`);
      check(!!m && !!m.romScroll && m.romScroll.sw <= m.romScroll.cw, `${where}: the map fits its own box with no sideways scroll (item B; scrollWidth ${m && m.romScroll && m.romScroll.sw} <= clientWidth ${m && m.romScroll && m.romScroll.cw})`);
      await shotOf('#group-detail .gpage-panel[data-tab="runs"]', 'order-open-busy-360-light.png');
      // The slide layout: #runs is the list itself, the page root is kept for the way back, and the toggle is closed again.
      check(await returnClosed(routes, '#runs'), `${where}: closed again after #runs and back (slide layout)`);
    }
    await metrics(WIDE);
  }
  // 5b. s17: one 360px light shot of later, open: the map is one column wider (run 19 after run 18); the page still has no
  // sideways scroll and neither does the map's own box (item B).
  {
    const routes = seed('later');
    const where = `order later, light, ${ORDER_NARROW}px`;
    await metrics(ORDER_NARROW);
    if (await freshOrderPage(routes, 'light', where)) {
      await scrollToToggle();
      await clickToggle();
      const m = await ev(ORDER_READ);
      results.order.push({ where, open: m });
      check(!!m && m.expanded === 'true' && m.roms === 1 && m.runs === ORDER_RUNS.later, `${where}: open with the ${ORDER_RUNS.later}-run map (${JSON.stringify(m && [m.expanded, m.roms, m.runs])})`);
      check(!!m && m.docScroll.sw <= m.docScroll.cw, `${where}: the document has no horizontal scroll (scrollWidth ${m && m.docScroll.sw} <= ${m && m.docScroll.cw})`);
      check(!!m && !!m.romScroll && m.romScroll.sw <= m.romScroll.cw, `${where}: the map fits its own box with no sideways scroll (item B; scrollWidth ${m && m.romScroll && m.romScroll.sw} <= clientWidth ${m && m.romScroll && m.romScroll.cw})`);
      await ev(ROM_TO_END);
      await shotOf('#group-detail .gpage-panel[data-tab="runs"]', 'order-open-later-360-light.png');
    }
    await metrics(WIDE);
  }
  // 6. s13: the agreed mock beside the app, per theme. base compares layout, dots and link tokens with the mock's resting
  // frame; later and still draw states the mock does not (faint links, runs after run 16, stopped dots), so there the
  // mock half is the token and spacing reference only.
  for (const theme of THEMES) {
    await metrics(WIDE);
    await mockShot(theme);
    for (const name of ['base', 'later', 'still']) await sideBySide(name, theme);
    await sideBySide('base', theme, 'rest');   // R-ux-6: the app at rest (nothing pointed) beside the mock's resting frame
  }
  log('  order vs mock, known differences: rows in run-number order and a fixed 64px column gap (Open question 2); the lane sits in the gap between rows, 6px above the mock\'s, clear of every number');
}

// ---- s16 waiting: a run held for its turn reads that it waits; a refused press and a refusal at the turn say why.
const TOASTS = `[...document.querySelectorAll('#toasts .toast')].map((t) => ({ title: t.querySelector('.tt')?.textContent || '', detail: t.querySelector('.td')?.textContent || '' }))`;
const VISIBLE = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.offsetParent)`;
const clearToasts = () => ev(`(() => { for (const x of document.querySelectorAll('#toasts .toast .toast-x')) x.click(); return 0; })()`);
/** Press run 4's Resume on its saved run page: a real POST /api/resume. → the toasts shown after it */
async function pressFour(routes, theme, where) {
  await go(routes.run(4), theme);
  if (!await waitFor(`(() => { const b = ${VISIBLE('.hd-resume')}; return !!b && !b.disabled; })()`, `${where}: run 4's Resume`)) {
    log(`  api: ${JSON.stringify(await ev(`fetch('/api/history/${key}/${routes.pipelineOf(4)}').then((r) => r.json()).then((d) => ({ resumable: d.state && d.state.resumable, status: d.state && d.state.status, keys: Object.keys(d) }))`))}`);
    log(`  seen: ${JSON.stringify(await ev(`({ hash: location.hash, resume: [...document.querySelectorAll('.hd-resume')].map((b) => [!!b.offsetParent, b.hidden, b.disabled, b.title]), head: document.querySelector('#hist-detail')?.innerText.slice(0, 300) })`))}`);
    return null;
  }
  await skipWelcome(); await clearToasts();
  await sleep(1500);   // the run's slice info loads with the page: only then is the press a Shaper one (D6)
  await ev(`(() => { const f = window.fetch; window.__resumed = []; window.fetch = async (...a) => { const r = await f(...a);
    if (String(a[0]).includes('/api/resume')) r.clone().text().then((t) => window.__resumed.push([r.status, t])); return r; }; return 0; })()`);
  await ev(`(${VISIBLE('.hd-resume')}).click(), 0`);
  if (!await waitFor(`${TOASTS}.length > 0`, `${where}: a toast after the press`)) log(`  resume answered: ${JSON.stringify(await ev('window.__resumed'))}`);
  return ev(TOASTS);
}
const memberWord = (n) => `(() => { const li = [...document.querySelectorAll('.chat-rc-members .run-member')].find((x) => x.offsetParent && x.querySelector('.run-member-num')?.textContent === '${n}'); return li ? li.querySelector('.run-member-state')?.textContent || '' : null; })()`;
if ((!process.env.WORLD && !process.env.SURFACE) || process.env.SURFACE === 'waiting') {
  const routes = seed('waiting');
  // Run 4 can be resumed: a resume point and its run dir, as a real paused run has (artifacts.mjs readPipelineByKey).
  { const four = routes.pipelineOf(4);
    getDb().prepare('UPDATE pipelines SET resume_point = ? WHERE id = ?').run(JSON.stringify({ version: 2 }), four);
    await mkdir(await runDirForRow(getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get(four)), { recursive: true });
    const r = await post('/api/projects', { name: 'Proof', path: proj });   // a run resumes only in an onboarded project
    check(r.ok || r.status === 409, `waiting: the proof project is onboarded (HTTP ${r.status})`); }
  for (const theme of THEMES) {
    await metrics(WIDE);
    const where = `waiting, ${theme}, ${WIDE}px`;
    const toasts = await pressFour(routes, theme, where);
    check(!!toasts && toasts.some((t) => t.title === 'Waiting for its turn' && t.detail === 'Run 9 holds the turn'), `${where}: the held press says "Run 9 holds the turn" (${JSON.stringify(toasts)})`);
    await shotOf('#toasts .toast', `resume-held-toast-${theme}.png`);
    // More ways to resume, opened by its real button.
    await waitFor(`(() => { const b = ${VISIBLE('.hd-resume-more')}; return !!b; })()`, `${where}: More ways to resume`);
    await clearToasts();
    await sleep(800);   // the feature frame clears the slice info; the page paints the menu note once it reloads
    await ev(`(${VISIBLE('.hd-resume-more')}).click(), 0`);
    await waitFor(`(() => { const m = ${VISIBLE('.hd-resume-menu')}; return !!m && m.querySelector('.resume-on-saved small').textContent === 'Waiting for its turn after run 9'; })()`, `${where}: More ways to resume reads "Waiting for its turn after run 9"`);
    await shotOf('.hd-resume-menu', `resume-menu-held-${theme}.png`);
    await ev(`(${VISIBLE('.hd-resume-more')})?.click(), 0`);
    // The chat card's Resume (it acts on run 4): disabled, with its reason; Stop is still there.
    await go(routes.card, theme);
    const foot = `(() => { const b = [...document.querySelectorAll('.chat-rc-foot [data-model-action="resume"]')].find((x) => x.offsetParent); return b ? [b.textContent, b.disabled, b.title] : null; })()`;
    await waitFor(`(() => { const f = ${foot}; return !!f && f[0] === 'Waiting for its turn'; })()`, `${where}: the chat card's Resume reads "Waiting for its turn"`);
    const f = await ev(foot);
    check(!!f && f[0] === 'Waiting for its turn' && f[1] === true && f[2] === 'Goes on after run 9', `${where}: the chat card's Resume is disabled with "Goes on after run 9" (${JSON.stringify(f)})`);
    await skipWelcome();
    await shotOf('.chat-rc', `chat-resume-held-${theme}.png`);
    // The Runs list: the group line says it waits, once, and the group is not under Needs you.
    await go(routes.side, theme);
    await sleep(400);
    await ev(`(() => { const b = [...document.querySelectorAll('.gpage-back')].find((x) => x.offsetParent); if (b) b.click(); return 0; })()`);
    const sub = `(() => { const it = document.querySelector(${JSON.stringify(groupSel(routes.featureId))}); if (!it) return null;
      return { sub: it.querySelector(':scope > a.runs-row > .runs-row-sub')?.textContent || '', section: it.closest('.runs-sec')?.dataset.section || '' }; })()`;
    if (!await waitFor(`(() => { const r = ${sub}; return !!r && /waiting for its turn/i.test(r.sub); })()`, `${where}: the group line says it waits`)) {
      log(`  seen: ${JSON.stringify(await ev(`(() => ({ hash: location.hash, row: ${sub}, keys: [...document.querySelectorAll('.runs-item[data-row-key]')].map((x) => x.dataset.rowKey).slice(0, 12) }))()`))}`);
    }
    const g = await ev(sub);
    check(!!g && g.sub === 'Waiting for its turn · Run 4' && !/paused/i.test(g.sub) && g.section !== 'needs', `${where}: the Runs list group line reads "Waiting for its turn · Run 4", outside Needs you (${JSON.stringify(g)})`);
    await shotOf(groupSel(routes.featureId), `runs-group-held-${theme}.png`);
  }
  // The cost limit: a total limit below a cost seeded on the planning run (its cost ledger), set through the settings API.
  recordCostDelta({ pipelineId: routes.origin, amountUsd: 5 });
  { const r = await post('/api/settings', { totalCostLimitUsd: 1 }); check(r.ok, `waiting: the total cost limit is set (HTTP ${r.status})`); }
  for (const theme of THEMES) {
    await metrics(WIDE);
    const where = `waiting refused, ${theme}, ${WIDE}px`;
    const toasts = await pressFour(routes, theme, where);
    check(!!toasts && toasts.some((t) => t.title === 'Could not resume the run' && t.detail === 'Not resumed: the cost limit is reached'), `${where}: the refused press says "Not resumed: the cost limit is reached" (${JSON.stringify(toasts)})`);
    await shotOf('#toasts .toast', `resume-refused-${theme}.png`);
  }
  // Run 9 finishes: the held resume's turn comes, and the cost limit refuses it there.
  const nine = `run-${routes.pipelineOf(9)}`;
  runs.delete(nine); liveIds.splice(liveIds.indexOf(nine), 1);
  getDb().prepare("UPDATE pipelines SET status = 'done' WHERE id = ?").run(routes.pipelineOf(9));
  await schedulerTick();
  await sleep(1000);
  for (const theme of THEMES) {
    await metrics(WIDE);
    const where = `waiting refused at its turn, ${theme}, ${WIDE}px`;
    await go(routes.card, theme);
    await waitFor(`${memberWord(4)} === 'not resumed: the cost limit is reached'`, `${where}: run 4's row says why`);
    check(await ev(memberWord(4)) === 'not resumed: the cost limit is reached', `${where}: run 4's row reads "not resumed: the cost limit is reached" (${await ev(memberWord(4))})`);
    await skipWelcome();
    await shotOf('.chat-rc-members', `rows-refused-${theme}.png`);
  }
  { const r = await post('/api/settings', { totalCostLimitUsd: null }); check(r.ok, `waiting: the total cost limit is cleared (HTTP ${r.status})`); }
  // A run that cannot start names the run that can never finish, with its cause.
  const failedRoutes = seed('failed');
  for (const theme of THEMES) {
    await metrics(WIDE);
    const where = `cannot start, ${theme}, ${WIDE}px`;
    await go(failedRoutes.card, theme);
    if (!await waitFor(ready(SURFACES.card), `${where}: 16 marked run rows`)) continue;
    const words = [await ev(memberWord(15)), await ev(memberWord(16))];
    check(Array.isArray(words) && words.every((w) => /^cannot start · waits for run /.test(w || '')), `${where}: runs 15 and 16 read "cannot start · waits for run …" (${JSON.stringify(words)})`);
    await skipWelcome();
    await shotOf('.chat-rc-members', `rows-cannot-start-${theme}.png`);
  }
}

// ---- Shaper slice 4 (D1-D6, D8): the Decisions tab, drawn from the feature's record.
const DECISIONS_NARROW = 360;
const STILLS_DIR = process.env.STILLS_DIR || '';
/** The record of a decisions world: the audit rows each run writes, with their D7 meta, a minute apart. */
function seedDecisions(routes) {
  let minute = 0;
  const row = (pid, text, meta, actor = 'proof') => getDb().prepare('INSERT INTO pipeline_events (pipeline_id, ts, text, actor, meta) VALUES (?, ?, ?, ?, ?)')
    .run(pid, new Date(Date.UTC(2026, 10, 28, 9, minute++)).toISOString(), text, actor, JSON.stringify(logMeta(meta)));
  const you = (source, run, facts = null) => ({ kind: 'decision', by: 'you', source, run, ...(facts ? { facts } : {}) });
  const away = (source, run, facts = null) => ({ kind: 'decision', by: 'away', source, run, ...(facts ? { facts } : {}) });
  const [one, two, three] = [1, 2, 3].map((n) => routes.pipelineOf(n));
  // Real run titles, so a row's run reads "Run 2 · Merge gate on main" (the fixture's own titles are "Run N").
  const TITLES = ['Merge gate on main', 'Cache the test runner', 'Red build blocks the merge'];
  const outline = JSON.parse(getDb().prepare('SELECT outline FROM shape_features WHERE id = ?').get(routes.featureId).outline);
  outline.slices = outline.slices.map((x, i) => (i < 3 ? { ...x, title: TITLES[i] } : x));
  getDb().prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify(outline), routes.featureId);
  TITLES.forEach((t, i) => getDb().prepare('UPDATE shape_feature_slices SET title = ? WHERE feature_id = ? AND idx = ?').run(t, routes.featureId, i + 1));
  // The Start step's Effort and its story, as Start saves them on the planning run (shape_stats.care, .story).
  const stats = JSON.parse(getDb().prepare('SELECT shape_stats FROM pipelines WHERE id = ?').get(one).shape_stats || '{}');
  getDb().prepare('UPDATE pipelines SET shape_stats = ? WHERE id = ?').run(JSON.stringify({ ...stats,
    care: { position: 'balanced', chosenBy: 'default', worcaPick: 'balanced', reason: 'A gate on one branch.',
      facts: { touches: [], requirements: 2, subsystems: [], screens: false, size: null }, at: new Date().toISOString() },
    story: { revision: 1, size: 'large', register: 'plain', parts: [
      { id: 'who', text: 'Everyone who merges to main.', by: 'refiner' }, { id: 'what', text: 'A red build blocks the merge.', by: 'person' }],
    removed: [] } }), one);
  row(one, "Effort **balanced** · Worca's pick **balanced** by proof.", you('care', 1));
  row(one, 'Slice outline **approve** (round 1) by proof.', you('outline', 1, { decision: 'approve' }));
  // Shaper slice 13 (R-po-3): the criteria picks, as the writer saves them: the audit line, and each pick's words in the facts.
  row(one, 'Approval plan-n_reqrefine-1: 1 decision(s) recorded.', you('requirement-picks', 1, { count: 1, picks: [
    { id: 'd-1', choice: 'managers', question: 'Who can merge on red?', label: 'Release managers only', others: ['Every maintainer', 'Nobody'] }] }));
  row(one, 'Plan approval **approve** by proof.', you('plan', 1, { decision: 'approve' }));
  for (let i = 0; i < 3; i += 1) row(two, 'Plan approval **revise** by proof.', you('plan', 2, { decision: 'revise' }));
  row(two, 'Plan approval **approve** by proof.', you('plan', 2, { decision: 'approve' }));
  row(two, 'Base `main` moved: merged into `feat/run-2` (3 commits).', { kind: 'event', by: 'worca', source: 'base', run: 2 }, null);
  row(three, 'Plan approval **approve** by proof.', you('plan', 3, { decision: 'approve' }));
  row(three, 'Run 3: keep · decided by you', you('stop', 3, { option: 'keep', short: 'keep', ask: 'concern', plan: 'approve',
    reason: 'requirement', ids: ['R-po-1'], text: 'The red-build merge gate' }));
  row(three, 'Plan approval **revise** by night-mode.', away('plan', 3, { decision: 'revise' }), 'night-mode');
  row(three, 'Plan approval **approve** by night-mode.', away('plan', 3, { decision: 'approve' }), 'night-mode');
}
/** One page with the app's shot (left) and the still (right), shot as `out`; skipped without STILLS_DIR. */
async function besideStill(appFile, still, out, theme) {
  if (!STILLS_DIR) { log(`skip ${out}: no STILLS_DIR for the wave6-decisions-tab-plain stills`); return; }
  const app = path.join(SHOTS, appFile);
  const mock = path.join(STILLS_DIR, still);
  if (!existsSync(mock)) { log(`skip ${out}: no still ${still} in STILLS_DIR`); return; }
  if (!existsSync(app)) { check(false, `${out}: ${appFile} exists`); return; }
  const src = (f) => `data:image/png;base64,${readFileSync(f).toString('base64')}`;
  await metrics(WIDE);   // the pair page is wide, whatever width the app's shot was taken at
  await cdp('Page.navigate', { url: 'about:blank' });
  await sleep(300);
  await ev(`(() => { document.body.style.cssText = 'margin:0;padding:16px;background:${theme === 'dark' ? '#1b1b1a' : '#fff'};font:13px system-ui;color:${theme === 'dark' ? '#eee' : '#222'}';
    document.body.innerHTML = '<div id="pair" style="display:flex;gap:24px;align-items:flex-start">'
      + '<figure style="margin:0"><figcaption>App</figcaption><img style="max-width:640px"></figure>'
      + '<figure style="margin:0"><figcaption>Still · ${still}</figcaption><img style="max-width:640px"></figure></div>';
    const [a, m] = document.querySelectorAll('#pair img'); a.src = ${JSON.stringify(src(app))}; m.src = ${JSON.stringify(src(mock))};
    return 0; })()`);
  await waitFor(`[...document.querySelectorAll('#pair img')].every((i) => i.complete && i.naturalWidth > 0)`, `${out}: both images loaded`);
  await shotOf('#pair', out);
}

if ((!process.env.WORLD && !process.env.SURFACE) || process.env.SURFACE === 'decisions') {
  const LEAD = 'Every choice made while this feature was built. Nothing here needs you.';
  const HEADS = ['Decided for you by Worca', 'Decided by you'];
  /** The tab's measure: the lead, the heads in order, sideways scroll, the kept row's sentence and run boxes, any cut
   *  sentence, the fold. */
  const DECISIONS_MEASURE = `(() => {
    const tab = [...document.querySelectorAll('.gpage-decisions')].find((x) => x.offsetParent);
    if (!tab) return null;
    const box = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; };
    const kept = [...tab.querySelectorAll('ul.plan-checks > li')].find((li) => /^Kept /.test(li.querySelector('.plan-check-label')?.textContent || ''));
    const fold = tab.querySelector(':scope > .plan-check-line');
    const cut = [...tab.querySelectorAll('ul.plan-checks > li .plan-check-label')].filter((l) => l.scrollWidth > l.clientWidth).map((l) => l.textContent);
    return { lead: tab.querySelector('p.shape-decisions-lead')?.textContent || '',
      heads: [...tab.querySelectorAll('h3.shape-decisions-head')].map((h) => h.firstChild?.textContent || ''),
      tab: { sw: tab.scrollWidth, cw: tab.clientWidth }, page: { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth },
      label: box(kept?.querySelector('.plan-check-label')), note: box(kept?.querySelector('.plan-check-detail')), cut,
      text: tab.textContent, fold: fold ? { expanded: fold.getAttribute('aria-expanded'), text: fold.querySelector('.plan-fold-text')?.textContent || '' } : null };
  })()`;
  // The stills are in plain wording: the proof reads the tab as a plain-wording lead (no requirement id on screen).
  const lead = await fetch(`${base}/api/answerer`, { method: 'PUT', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ lead: 'product' }) });
  check(lead.ok, `decisions: the answerer lead is set to product, plain wording (${lead.status})`);
  const routes = seed('decisions');
  seedDecisions(routes);
  for (const theme of THEMES) {
    for (const width of [WIDE, DECISIONS_NARROW]) {
      await metrics(width);
      const where = `decisions, ${theme}, ${width}px`;
      await go(`${routes.page}/decisions`, theme);
      if (!await waitFor(`(() => { const t = [...document.querySelectorAll('.gpage-decisions')].find((x) => x.offsetParent); return !!t && !!t.querySelector('h3.shape-decisions-head'); })()`, `${where}: the Decisions tab`)) continue;
      const m = await ev(DECISIONS_MEASURE);
      check(!!m && m.lead.trim() === LEAD, `${where}: the lead reads "${LEAD}" (${m && m.lead})`);
      check(!!m && JSON.stringify(m.heads.map((h) => h.replace(/ · \d+$/, ''))) === JSON.stringify(HEADS), `${where}: Decided for you by Worca, then Decided by you (${m && JSON.stringify(m.heads)})`);
      check(!!m && m.tab.sw <= m.tab.cw && m.page.sw <= m.page.cw, `${where}: no sideways scroll (tab ${m && m.tab.sw}/${m && m.tab.cw}, page ${m && m.page.sw}/${m && m.page.cw})`);
      check(!!m && !/moved|decided by you/.test(m.text) && m.text.includes('Kept the red-build merge gate'), `${where}: no event and no audit shorthand; the kept requirement reads in its words (${m && m.text.slice(0, 400)})`);
      check(!!m && !/\bR-[a-z]+-\d+\b/.test(m.text), `${where}: plain wording, no requirement id on screen`);
      check(!!m && m.cut.length === 0, `${where}: no sentence is cut (${m && JSON.stringify(m.cut)})`);
      check(!!m && !!m.fold && m.fold.expanded === 'false' && m.fold.text === '2 plans approved without changes', `${where}: the fold "2 plans approved without changes" is shut, aria-expanded false (${m && JSON.stringify(m.fold)})`);
      if (width === DECISIONS_NARROW) {
        check(!!m && !!m.label && !!m.note && m.note.top >= m.label.bottom - 0.5, `${where}: the run sits under the sentence (.plan-check-label bottom ${m && m.label && m.label.bottom}, run top ${m && m.note && m.note.top})`);
      } else {
        check(!!m && !!m.label && !!m.note && m.note.top < m.label.bottom, `${where}: the run sits beside the sentence`);
      }
      await shotOf('.gpage-decisions', `decisions-${theme}-${width}.png`);
      await besideStill(`decisions-${theme}-${width}.png`, `wave6-decisions-tab-plain-${width === DECISIONS_NARROW ? `narrow-${theme}` : theme}.png`, `decisions-vs-still-${theme}-${width}.png`, theme);
      // Slice 13 (R-po-3): the criteria pick is its own row; its Show lists the other answers.
      await go(`${routes.page}/decisions`, theme);   // besideStill left the page
      if (!await waitFor(`(() => { const t = [...document.querySelectorAll('.gpage-decisions')].find((x) => x.offsetParent); return !!t && !!t.querySelector('h3.shape-decisions-head'); })()`, `${where}: the Decisions tab again`)) continue;
      const PICK_ROW = `[...[...document.querySelectorAll('.gpage-decisions')].find((x) => x.offsetParent).querySelectorAll('ul.plan-checks > li')].find((li) => (li.querySelector('.plan-check-label')?.textContent || '').startsWith('Who can merge on red?'))`;
      const pickText = await ev(`(() => { const li = ${PICK_ROW}; return li ? li.querySelector('.plan-check-label').textContent : null; })()`);
      check(pickText === 'Who can merge on red? Release managers only', `${where}: the pick reads "Who can merge on red? Release managers only" (${pickText})`);
      await ev(`(() => { const li = ${PICK_ROW}; const b = li && li.querySelector('.chat-rc-log-show'); if (b) b.click(); return !!b; })()`);
      await sleep(300);
      const shown = await ev(`(() => { const li = ${PICK_ROW}; if (!li) return null; const d = li.querySelector('.chat-rc-log-detail');
        return { expanded: li.querySelector('.chat-rc-log-show')?.getAttribute('aria-expanded'), hidden: !d || d.hidden,
          answers: d ? [...d.querySelectorAll('li')].map((x) => x.textContent) : [] }; })()`);
      check(!!shown && shown.expanded === 'true' && !shown.hidden, `${where}: the pick's Show opens, aria-expanded 'true' (${JSON.stringify(shown)})`);
      check(!!shown && JSON.stringify(shown.answers) === JSON.stringify(['Every maintainer', 'Nobody']), `${where}: the Show lists the other answers (${shown && JSON.stringify(shown.answers)})`);
      await shotOf('.gpage-decisions', `decisions-picks-show-${theme}-${width}.png`);
      await besideStill(`decisions-picks-show-${theme}-${width}.png`, `D-decisions-show-open-${width === DECISIONS_NARROW ? '420-' : ''}${theme}.png`, `decisions-picks-show-vs-still-${theme}-${width}.png`, theme);
    }
  }
  // One stop open: the second sentence links to it.
  const waiting = seed('decisions-waiting');
  seedDecisions(waiting);
  await metrics(WIDE);
  { const where = `decisions waiting, light, ${WIDE}px`;
    await go(`${waiting.page}/decisions`, 'light');
    if (await waitFor(`(() => { const a = document.querySelector('.gpage-decisions p.shape-decisions-lead a'); return !!a && a.offsetParent !== null; })()`, `${where}: the waiting link`)) {
      const text = await ev(`document.querySelector('.gpage-decisions p.shape-decisions-lead a').textContent`);
      check(text === '1 decision is waiting for you', `${where}: the link reads "1 decision is waiting for you" (${text})`);
      await shotOf('.gpage-decisions', 'decisions-waiting-light-1280.png');
    } }
  // Shaper slice 16 (R-po-3): long picks. 7 picks in plain wording pass the record's cap untrimmed; they are seeded as
  // the writer stores them (fitPickFacts with the record's own measure), and every pick draws its row.
  { const longs = seed('decisions-long-picks');
    const wide = (what, end = '') => `${what} ${'and more of it '.repeat(20)}`.slice(0, 200 - end.length) + end;
    const picks = Array.from({ length: 7 }, (_, i) => ({ id: `d-${i + 1}`, choice: 'a',
      question: wide(`Question ${i + 1}`, '?'), label: wide('The answer'), others: [wide('Another answer'), wide('A third answer')],
      plainQuestion: wide(`Plain question ${i + 1}`, '?'), plainLabel: wide('Plain answer'), plainOthers: [wide('Plain other'), wide('Plain third')] }));
    const record = (facts) => logMeta({ kind: 'decision', by: 'you', source: 'requirement-picks', run: 1, facts });
    const facts = fitPickFacts({ count: 7, picks }, (f) => JSON.stringify(record(f)).length <= 4096);
    check(facts.picks.length === 7 && JSON.stringify(record(facts)).length <= 4096, `decisions long picks: 7 picks stored within 4096 characters (${JSON.stringify(record(facts)).length})`);
    getDb().prepare('INSERT INTO pipeline_events (pipeline_id, ts, text, actor, meta) VALUES (?, ?, ?, ?, ?)')
      .run(longs.pipelineOf(1), new Date(Date.UTC(2026, 10, 28, 9, 0)).toISOString(), 'Approval plan-n_reqrefine-1: 7 decision(s) recorded.', 'proof', JSON.stringify(record(facts)));
    for (const theme of THEMES) {
      for (const width of [WIDE, DECISIONS_NARROW]) {
        await metrics(width);
        const where = `decisions long picks, ${theme}, ${width}px`;
        await go(`${longs.page}/decisions`, theme);
        if (!await waitFor(`(() => { const t = [...document.querySelectorAll('.gpage-decisions')].find((x) => x.offsetParent); return !!t && !!t.querySelector('h3.shape-decisions-head'); })()`, `${where}: the Decisions tab`)) continue;
        const m = await ev(DECISIONS_MEASURE);
        const rows = await ev(`[...[...document.querySelectorAll('.gpage-decisions')].find((x) => x.offsetParent).querySelectorAll('ul.plan-checks > li .plan-check-label')]
          .map((l) => l.textContent).filter((t) => t.startsWith('Plain question '))`);
        check(Array.isArray(rows) && rows.length === 7, `${where}: all 7 pick rows are drawn (${rows && rows.length})`);
        check(Array.isArray(rows) && rows.every((t, i) => t === `${facts.picks[i].plainQuestion}: ${facts.picks[i].plainLabel}`), `${where}: each row reads its shortened question, then its answer (${JSON.stringify(rows && rows[0])})`);
        check(!!m && m.tab.sw <= m.tab.cw && m.page.sw <= m.page.cw, `${where}: no sideways scroll`);
        await shotOf('.gpage-decisions', `decisions-long-picks-${theme}-${width}.png`);
        await besideStill(`decisions-long-picks-${theme}-${width}.png`, `wave6-decisions-tab-plain-${width === DECISIONS_NARROW ? `narrow-${theme}` : theme}.png`, `decisions-long-picks-vs-still-${theme}-${width}.png`, theme);
      }
    } }
  // Shaper slice 18 (R-arch-3): an older feature. Its two Verifier answer lines are saved with no record (meta NULL) and
  // its origin run holds the Clarify answers; the tab draws the Away gap row in Worca's group, the Verifier summary and
  // "2 questions were answered" in "Decided by you", and no time. The saved rows read back byte-equal.
  { const older = seed('decisions-older');
    const OLDER_LINES = ['Verifier: Gap R-po-1 → fix · decided by Away mode', 'Verifier: 1 fix run · 1 changed requirement · decided by you'];
    const threePid = older.pipelineOf(3);
    const ins = getDb().prepare('INSERT INTO pipeline_events (pipeline_id, ts, text, actor) VALUES (?, ?, ?, ?)');
    const ids = [ins.run(threePid, new Date(Date.UTC(2026, 10, 28, 9, 0)).toISOString(), OLDER_LINES[0], 'night-mode').lastInsertRowid,
      ins.run(threePid, new Date(Date.UTC(2026, 10, 28, 9, 1)).toISOString(), OLDER_LINES[1], 'proof').lastInsertRowid];
    const CLARIFY_ROW = [JSON.stringify({ questions: [{ id: 'q1', question: 'Who can merge on red?' }, { id: 'q2', question: 'Where does the gate run?' }] }),
      JSON.stringify({ answers: [{ id: 'q1', choice: 'Release managers only' }, { id: 'q2', choice: 'On main only' }] })];
    getDb().prepare('INSERT INTO clarify (pipeline_id, questions, answers) VALUES (?, ?, ?)').run(older.origin, ...CLARIFY_ROW);
    const GROUP_ROWS = `(() => { const t = [...document.querySelectorAll('.gpage-decisions')].find((x) => x.offsetParent); if (!t) return null;
      return Object.fromEntries([...t.querySelectorAll('ul.plan-checks[aria-label]')].map((u) => [u.getAttribute('aria-label'),
        [...u.querySelectorAll(':scope > li .plan-check-label')].map((l) => l.textContent)])); })()`;
    for (const theme of THEMES) {
      for (const width of [WIDE, DECISIONS_NARROW]) {
        await metrics(width);
        const where = `decisions-older, ${theme}, ${width}px`;
        await go(`${older.page}/decisions`, theme);
        if (!await waitFor(`(() => { const t = [...document.querySelectorAll('.gpage-decisions')].find((x) => x.offsetParent); return !!t && !!t.querySelector('h3.shape-decisions-head'); })()`, `${where}: the Decisions tab`)) continue;
        const m = await ev(DECISIONS_MEASURE);
        const groups = await ev(GROUP_ROWS) || {};
        const worca = groups[HEADS[0]] || [];
        const you = groups[HEADS[1]] || [];
        check(JSON.stringify(worca) === JSON.stringify(['A gap the Verifier found gets a fix run']), `${where}: Decided for you by Worca holds only the Away gap row (${JSON.stringify(worca)})`);
        check(you.includes('2 questions were answered'), `${where}: Decided by you holds "2 questions were answered" (${JSON.stringify(you)})`);
        check(you.includes("The Verifier's gaps were answered: 1 fix run, 1 changed criterion"), `${where}: Decided by you holds the Verifier summary in "1 changed criterion"`);
        check(!!m && !/\d{1,2}:\d{2}/.test(m.text), `${where}: no row shows a time (${m && m.text.slice(0, 400)})`);
        check(!!m && m.tab.sw <= m.tab.cw && m.page.sw <= m.page.cw, `${where}: no sideways scroll`);
        check(!!m && m.cut.length === 0, `${where}: no sentence is cut (${m && JSON.stringify(m.cut)})`);
        await shotOf('.gpage-decisions', `decisions-older-${theme}-${width}.png`);
        await besideStill(`decisions-older-${theme}-${width}.png`, `wave6-decisions-tab-plain-${width === DECISIONS_NARROW ? `narrow-${theme}` : theme}.png`, `decisions-older-vs-still-${theme}-${width}.png`, theme);
      }
    }
    const saved = getDb().prepare('SELECT text, meta FROM pipeline_events WHERE id IN (?, ?) ORDER BY id').all(...ids);
    check(JSON.stringify(saved) === JSON.stringify(OLDER_LINES.map((text) => ({ text, meta: null }))), `decisions-older: the saved lines read back byte-equal, still with no record (${JSON.stringify(saved)})`);
    const row = getDb().prepare('SELECT questions, answers FROM clarify WHERE pipeline_id = ?').get(older.origin);
    check(!!row && row.questions === CLARIFY_ROW[0] && row.answers === CLARIFY_ROW[1], 'decisions-older: the clarify row reads back byte-equal');
  }
  // Shaper slice 19 (R-qa-4): a fix run's goal. Run 3's saved goal is the gap goal Worca writes (verifier.mjs gapGoal),
  // in the old words; its plan was approved after one revise. Show on the Decisions plan row and on the chat card's step
  // log line reads the new words; nothing outside the fence says "requirement"; the saved goal reads back byte-equal.
  { const fixGoal = seed('decisions-fix-goal');
    const GAP_GOAL = `${GOAL_SENTENCES[0].old}\n\n${GOAL_SENTENCES[1].old}\n\n\`\`\`text\nR-po-2: A red build blocks the merge\nWhat is missing: the gate skips forks\n\`\`\``;
    const o = JSON.parse(getDb().prepare('SELECT outline FROM shape_features WHERE id = ?').get(fixGoal.featureId).outline);
    o.slices[2] = { ...o.slices[2], goal: GAP_GOAL };
    getDb().prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify(o), fixGoal.featureId);
    const threePid = fixGoal.pipelineOf(3);
    const ins = getDb().prepare('INSERT INTO pipeline_events (pipeline_id, ts, text, actor, meta) VALUES (?, ?, ?, ?, ?)');
    const plan = (decision) => JSON.stringify(logMeta({ kind: 'decision', by: 'you', source: 'plan', run: 3, facts: { decision } }));
    ins.run(threePid, new Date(Date.UTC(2026, 10, 28, 9, 0)).toISOString(), 'Plan approval **revise** by proof.', 'proof', plan('revise'));
    ins.run(threePid, new Date(Date.UTC(2026, 10, 28, 9, 1)).toISOString(), 'Plan approval **approve** by proof.', 'proof', plan('approve'));
    const NEW_LEAD = 'the criterion holds in its own run';
    const NEW_BLOCK = 'The criterion and what is missing';
    /** Clicks Show on the first visible row under `rootSel` whose detail holds a goal, and reads what it opened. */
    const SHOW_GOAL = (rootSel, rowSel) => `(() => {
      const root = [...document.querySelectorAll(${JSON.stringify(rootSel)})].find((x) => x.offsetParent); if (!root) return null;
      const li = [...root.querySelectorAll(${JSON.stringify(rowSel)})].find((x) => [...x.querySelectorAll('.chat-rc-log-detail li')].some((d) => d.textContent.startsWith('Goal: ')));
      if (!li) return null;
      const b = li.querySelector('.chat-rc-log-show'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click();
      const d = li.querySelector('.chat-rc-log-detail');
      return { expanded: b ? b.getAttribute('aria-expanded') : null, hidden: !d || d.hidden,
        goal: [...d.querySelectorAll('li')].map((x) => x.textContent).find((t) => t.startsWith('Goal: ')) || '' };
    })()`;
    const judge = (where, g) => {
      check(!!g && g.expanded === 'true' && !g.hidden, `${where}: Show opens the goal, aria-expanded 'true' (${JSON.stringify(g)})`);
      const text = (g && g.goal) || '';
      check(text.includes(NEW_LEAD) && text.includes(NEW_BLOCK), `${where}: the goal reads "${NEW_LEAD}" and "${NEW_BLOCK}" (${text.slice(0, 240)})`);
      const at = text.indexOf('```');
      check(!/requirement/i.test(at < 0 ? text : text.slice(0, at)), `${where}: no "requirement" outside the fence (${text.slice(0, 240)})`);
    };
    for (const theme of THEMES) {
      for (const width of [WIDE, DECISIONS_NARROW]) {
        await metrics(width);
        const where = `decisions-fix-goal, ${theme}, ${width}px`;
        await go(`${fixGoal.page}/decisions`, theme);
        if (!await waitFor(`(() => { const t = [...document.querySelectorAll('.gpage-decisions')].find((x) => x.offsetParent); return !!t && !!t.querySelector('h3.shape-decisions-head'); })()`, `${where}: the Decisions tab`)) continue;
        const row = await ev(SHOW_GOAL('.gpage-decisions', 'li.shape-feature-decision'));
        judge(`${where}, Decisions plan row`, row);
        const m = await ev(DECISIONS_MEASURE);
        check(!!m && m.tab.sw <= m.tab.cw && m.page.sw <= m.page.cw, `${where}: no sideways scroll`);
        await shotOf('.gpage-decisions', `decisions-fix-goal-${theme}-${width}.png`);
        await besideStill(`decisions-fix-goal-${theme}-${width}.png`, `wave6-decisions-tab-plain-${width === DECISIONS_NARROW ? `narrow-${theme}` : theme}.png`, `decisions-fix-goal-vs-still-${theme}-${width}.png`, theme);
        // The step log: the chat card's "Plan approved" line for run 3 (the same paintFeatureLog node the feature view uses).
        await go(fixGoal.card, theme);
        if (!await waitFor(`(() => { const r = [...document.querySelectorAll('.chat-rc-log')].find((x) => x.offsetParent); return !!r && [...r.querySelectorAll('.chat-rc-log-detail li')].some((d) => d.textContent.startsWith('Goal: ')); })()`, `${where}: the step log line with a goal`)) continue;
        const line = await ev(SHOW_GOAL('.chat-rc-log', 'li.chat-rc-log-row'));
        judge(`${where}, step log`, line);
        await shotOf('.chat-rc-log', `decisions-fix-goal-log-${theme}-${width}.png`);
      }
    }
    const back = JSON.parse(getDb().prepare('SELECT outline FROM shape_features WHERE id = ?').get(fixGoal.featureId).outline);
    check(back.slices[2].goal === GAP_GOAL, `decisions-fix-goal: the saved goal reads back byte-equal (${JSON.stringify(back.slices[2].goal)})`);
  }
  // Shaper slice 20 (R-po-3): an agent's answered question on a later run. The origin run holds the Clarify answers
  // with no record; run 3 holds an agent's "answer(s) received" line with its clarify-sourced record and the saved
  // step_questions row. The agent's row names run 3 and its Show lists its own answers; the first Clarify's row stays
  // on the whole feature. The saved rows read back byte-equal.
  { const ask = seed('decisions-agent-ask');
    const CLARIFY_ROW = [JSON.stringify({ questions: [{ id: 'q1', question: 'Who can merge on red?' }, { id: 'q2', question: 'Where does the gate run?' }] }),
      JSON.stringify({ answers: [{ id: 'q1', choice: 'Release managers only' }, { id: 'q2', choice: 'On main only' }] })];
    getDb().prepare('INSERT INTO clarify (pipeline_id, questions, answers) VALUES (?, ?, ?)').run(ask.origin, ...CLARIFY_ROW);
    const threePid = ask.pipelineOf(3);
    const ASK_LINE = 'Implementation: 2 answer(s) received by proof (round 1).';
    const ASK_META = JSON.stringify(logMeta({ kind: 'decision', by: 'you', source: 'clarify', facts: { answers: 2 } }));
    const askId = getDb().prepare('INSERT INTO pipeline_events (pipeline_id, ts, text, actor, meta) VALUES (?, ?, ?, ?, ?)')
      .run(threePid, new Date(Date.UTC(2026, 10, 28, 9, 0)).toISOString(), ASK_LINE, 'proof', ASK_META).lastInsertRowid;
    const STEP_ROW = [JSON.stringify({ questions: [{ id: 'a1', question: 'Which list?' }, { id: 'a2', question: 'How often?' }] }),
      JSON.stringify({ answers: [{ id: 'a1', question: 'Which list?', choice: 'All of them' }, { id: 'a2', question: 'How often?', choice: 'Every hour' }], answeredBy: 'proof' })];
    getDb().prepare('INSERT INTO step_questions (pipeline_id, step_key, round, node_id, agent_key, questions, answers) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(threePid, 'x:n_impl:1', 1, 'n_impl', 'implementer', ...STEP_ROW);
    const ASKED = ['Which list? → All of them', 'How often? → Every hour'];
    /** The visible tab's "2 questions were answered" rows: the run label beside each, and what its Show opens. */
    const ASK_ROWS = `(() => {
      const t = [...document.querySelectorAll('.gpage-decisions')].find((x) => x.offsetParent); if (!t) return null;
      return [...t.querySelectorAll('ul.plan-checks > li')].filter((li) => li.querySelector('.plan-check-label')?.textContent === '2 questions were answered')
        .map((li) => { const b = li.querySelector('.chat-rc-log-show'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click();
          const d = li.querySelector('.chat-rc-log-detail');
          return { note: li.querySelector('.plan-check-detail')?.textContent || '', expanded: b ? b.getAttribute('aria-expanded') : null,
            hidden: !d || d.hidden, lines: d ? [...d.querySelectorAll('li')].map((x) => x.textContent) : [] }; });
    })()`;
    for (const theme of THEMES) {
      for (const width of [WIDE, DECISIONS_NARROW]) {
        await metrics(width);
        const where = `decisions-agent-ask, ${theme}, ${width}px`;
        await go(`${ask.page}/decisions`, theme);
        if (!await waitFor(`(() => { const t = [...document.querySelectorAll('.gpage-decisions')].find((x) => x.offsetParent); return !!t && !!t.querySelector('h3.shape-decisions-head'); })()`, `${where}: the Decisions tab`)) continue;
        const rows = await ev(ASK_ROWS) || [];
        await sleep(300);
        const opened = await ev(ASK_ROWS) || [];
        const agent = opened.find((r) => r.note.includes('Run 3 · '));
        const first = opened.find((r) => r.note.includes('the whole feature'));
        check(rows.length === 2 && opened.length === 2, `${where}: two "2 questions were answered" rows (${JSON.stringify(opened)})`);
        check(!!agent, `${where}: the agent's row names "Run 3 · …" (${JSON.stringify(opened.map((r) => r.note))})`);
        check(!!agent && agent.expanded === 'true' && !agent.hidden && JSON.stringify(agent.lines) === JSON.stringify(ASKED),
          `${where}: the agent's Show lists its own answers, not the Clarify's (${agent && JSON.stringify(agent.lines)})`);
        check(!!first && first.lines.some((x) => x.startsWith('Who can merge on red?')), `${where}: the first Clarify's row stays on the whole feature with its lines (${first && JSON.stringify(first.lines)})`);
        const m = await ev(DECISIONS_MEASURE);
        check(!!m && m.tab.sw <= m.tab.cw && m.page.sw <= m.page.cw, `${where}: no sideways scroll`);
        check(!!m && m.cut.length === 0, `${where}: no sentence is cut (${m && JSON.stringify(m.cut)})`);
        await shotOf('.gpage-decisions', `decisions-agent-ask-${theme}-${width}.png`);
        await besideStill(`decisions-agent-ask-${theme}-${width}.png`, `wave6-decisions-tab-plain-${width === DECISIONS_NARROW ? `narrow-${theme}` : theme}.png`, `decisions-agent-ask-vs-still-${theme}-${width}.png`, theme);
      }
    }
    const event = getDb().prepare('SELECT text, meta FROM pipeline_events WHERE id = ?').get(askId);
    check(!!event && event.text === ASK_LINE && event.meta === ASK_META, `decisions-agent-ask: the agent's line and record read back byte-equal (${JSON.stringify(event)})`);
    const row = getDb().prepare('SELECT questions, answers FROM clarify WHERE pipeline_id = ?').get(ask.origin);
    check(!!row && row.questions === CLARIFY_ROW[0] && row.answers === CLARIFY_ROW[1], 'decisions-agent-ask: the clarify row reads back byte-equal');
    const step = getDb().prepare('SELECT questions, answers FROM step_questions WHERE pipeline_id = ?').all(threePid);
    check(step.length === 1 && step[0].questions === STEP_ROW[0] && step[0].answers === STEP_ROW[1], 'decisions-agent-ask: the step_questions row reads back byte-equal');
  }
  // Shaper slice 11 (H7): saved before the rename. A marked feature holds the two lines the app saved in the old words:
  // an approval line with no record and the Verifier's answer line with its record. The tab reads the approval as today
  // and the Verifier row in the new words; the saved lines read back byte-equal. With DEV_SHOTS_DIR set (the same case
  // run on a checkout of the checkpoint), each shot is put beside dev's (`decisions-old-vs-dev-…`).
  { const OLD_LINES = ['Requirements approval **approve** by ann.', 'Verifier: 1 fix run · 1 changed requirement · decided by you'];
    const old = seed('decisions-old');
    const [onePid, threePid] = [old.pipelineOf(1), old.pipelineOf(3)];
    const ins = getDb().prepare('INSERT INTO pipeline_events (pipeline_id, ts, text, actor, meta) VALUES (?, ?, ?, ?, ?)');
    const ids = [ins.run(onePid, new Date(Date.UTC(2026, 10, 28, 9, 0)).toISOString(), OLD_LINES[0], 'ann', null).lastInsertRowid,
      ins.run(threePid, new Date(Date.UTC(2026, 10, 28, 9, 1)).toISOString(), OLD_LINES[1], 'proof',
      JSON.stringify(logMeta({ kind: 'decision', by: 'you', source: 'verifier', facts: { round: 1 } }))).lastInsertRowid];
    const DEV_SHOTS_DIR = process.env.DEV_SHOTS_DIR || '';
    const shots = [];
    for (const theme of THEMES) {
      for (const width of [WIDE, DECISIONS_NARROW]) {
        await metrics(width);
        const where = `decisions saved before the rename, ${theme}, ${width}px`;
        await go(`${old.page}/decisions`, theme);
        if (!await waitFor(`(() => { const t = [...document.querySelectorAll('.gpage-decisions')].find((x) => x.offsetParent); return !!t && !!t.querySelector('h3.shape-decisions-head'); })()`, `${where}: the Decisions tab`)) continue;
        const m = await ev(DECISIONS_MEASURE);
        check(!!m && m.text.includes('The requirements were agreed'), `${where}: the older approval line draws "The requirements were agreed" (${m && m.text.slice(0, 400)})`);
        check(!!m && m.text.includes('1 changed criterion') && !m.text.includes('1 changed requirement'), `${where}: the Verifier row reads "1 changed criterion"`);
        check(!!m && m.tab.sw <= m.tab.cw && m.page.sw <= m.page.cw, `${where}: no sideways scroll`);
        check(!!m && m.cut.length === 0, `${where}: no sentence is cut (${m && JSON.stringify(m.cut)})`);
        const file = `decisions-old-${theme}-${width}.png`;
        await shotOf('.gpage-decisions', file);
        shots.push([file, theme]);
      }
    }
    const saved = getDb().prepare('SELECT text FROM pipeline_events WHERE id IN (?, ?) ORDER BY id').all(...ids).map((r) => r.text);
    check(JSON.stringify(saved) === JSON.stringify(OLD_LINES), `decisions saved before the rename: the saved lines read back byte-equal (${JSON.stringify(saved)})`);
    for (const [file, theme] of shots) {
      const dev = path.join(DEV_SHOTS_DIR, file);
      if (!DEV_SHOTS_DIR || !existsSync(dev)) { log(`skip decisions-old-vs-dev-${file}: no dev shot`); continue; }
      const src = (f) => `data:image/png;base64,${readFileSync(f).toString('base64')}`;
      await metrics(WIDE);
      await cdp('Page.navigate', { url: 'about:blank' });
      await sleep(300);
      await ev(`(() => { document.body.style.cssText = 'margin:0;padding:16px;background:${theme === 'dark' ? '#1b1b1a' : '#fff'};font:13px system-ui;color:${theme === 'dark' ? '#eee' : '#222'}';
        document.body.innerHTML = '<div id="pair" style="display:flex;gap:24px;align-items:flex-start">'
          + '<figure style="margin:0"><figcaption>App</figcaption><img style="max-width:640px"></figure>'
          + '<figure style="margin:0"><figcaption>Dev</figcaption><img style="max-width:640px"></figure></div>';
        const [a, d] = document.querySelectorAll('#pair img'); a.src = ${JSON.stringify(src(path.join(SHOTS, file)))}; d.src = ${JSON.stringify(src(dev))};
        return 0; })()`);
      await waitFor(`[...document.querySelectorAll('#pair img')].every((i) => i.complete && i.naturalWidth > 0)`, `decisions-old-vs-dev-${file}: both images loaded`);
      await shotOf('#pair', `decisions-old-vs-dev-${file}`);
    } }
}

if ((!process.env.WORLD && !process.env.SURFACE) || process.env.SURFACE === 'log') {
  const LOG_LEAD = 'What happened while this feature was built, the newest first. Nothing here needs you.';
  const LOG_NARROW = 360;
  const routes = seed('decisions');
  seedDecisions(routes);
  // The events the Log draws: 24 base merges (so the list is capped at 20), a later round of changes on run 2 and a
  // finished Verifier check, each with its stored time.
  for (let i = 0; i < 24; i += 1) {
    getDb().prepare('INSERT INTO pipeline_events (pipeline_id, ts, text, actor, meta) VALUES (?, ?, ?, ?, ?)').run(routes.pipelineOf(2),
      new Date(Date.UTC(2026, 10, 28, 10, i)).toISOString(), 'Base `main` moved: merged into `feat/run-2` (2 commits).', null,
      JSON.stringify(logMeta({ kind: 'event', by: 'worca', source: 'base', run: 2 })));
  }
  // Shaper slice 17 (R-arch-4): a feature saved before the rename holds the Prototype step's no-screens skip line in the
  // old words, recorded newer than the merges so the cap keeps it. The Log tab (the feature page's step log, the same
  // node) draws it in the new words; the saved row reads back byte-equal afterwards.
  const OLD_SKIP = 'Prototype skipped · no screen requirements.';
  const NEW_SKIP = 'Prototype skipped · no criteria with a screen';
  const skipId = getDb().prepare('INSERT INTO pipeline_events (pipeline_id, ts, text, actor, meta) VALUES (?, ?, ?, ?, ?)').run(routes.pipelineOf(1),
    new Date(Date.UTC(2026, 10, 28, 10, 30)).toISOString(), OLD_SKIP, null,
    JSON.stringify(logMeta({ kind: 'event', by: 'worca', source: 'prototype', run: 1 }))).lastInsertRowid;
  const two = getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get(routes.pipelineOf(2));
  const round = { ...two, id: `${two.id}r2`, branch: JSON.stringify({ roundOf: { pipelineId: two.id, round: 2, request: 'Keep the cache between runs' } }),
    status: 'done', started_at: new Date(Date.UTC(2026, 10, 28, 11, 0)).toISOString() };
  getDb().prepare(`INSERT INTO pipelines (${Object.keys(round).join(', ')}) VALUES (${Object.keys(round).map(() => '?').join(', ')})`).run(...Object.values(round));
  getDb().prepare('UPDATE pipelines SET finished_at = ? WHERE id = ?').run(new Date(Date.UTC(2026, 10, 28, 12, 0)).toISOString(), routes.pipelineOf(3));
  const outline = JSON.parse(getDb().prepare('SELECT outline FROM shape_features WHERE id = ?').get(routes.featureId).outline);
  outline.verify = { checks: [{ round: 1, state: 'clean', pipelineId: routes.pipelineOf(3), result: { held: ['R-po-1', 'R-po-2'], gaps: [] }, gapRuns: [] }] };
  getDb().prepare('UPDATE shape_features SET outline = ? WHERE id = ?').run(JSON.stringify(outline), routes.featureId);
  /** The tab's measure: the lead, the rows, the Show all button, the fold, sideways scroll and the text. */
  const LOG_MEASURE = `(() => {
    const tab = [...document.querySelectorAll('.shape-feature-logtab')].find((x) => x.offsetParent);
    if (!tab) return null;
    const fold = tab.querySelector(':scope > button.plan-check-line');
    const all = tab.querySelector(':scope > button.shape-log-all');
    return { lead: tab.querySelector('p.shape-log-lead')?.textContent || '', rows: tab.querySelectorAll('ol.shape-log-list > li').length,
      all: all ? all.textContent : null, tab: { sw: tab.scrollWidth, cw: tab.clientWidth },
      page: { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth },
      gpageLogs: !!document.querySelector('#group-detail ul.gpage-logs:not([hidden])'),
      fold: fold ? { expanded: fold.getAttribute('aria-expanded'), text: fold.querySelector('.plan-fold-text')?.textContent || '' } : null,
      text: tab.textContent,
      steplog: [...document.querySelectorAll('#group-detail .gpage-steplog')].find((x) => x.offsetParent)?.textContent ?? null };
  })()`;
  const READY = `(() => { const t = [...document.querySelectorAll('.shape-feature-logtab')].find((x) => x.offsetParent); return !!t && t.querySelectorAll('ol.shape-log-list > li').length > 0; })()`;
  const setLead = async (lead) => {
    const r = await fetch(`${base}/api/answerer`, { method: 'PUT', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ lead }) });
    check(r.ok, `log: the answerer lead is set to ${lead} (${r.status})`);
  };
  const common = (where, m) => {
    check(!!m && m.lead.trim() === LOG_LEAD, `${where}: the lead reads "${LOG_LEAD}" (${m && m.lead})`);
    check(!!m && m.tab.sw <= m.tab.cw && m.page.sw <= m.page.cw, `${where}: no sideways scroll, scrollWidth (tab ${m && m.tab.sw}/${m && m.tab.cw}, page ${m && m.page.sw}/${m && m.page.cw})`);
    check(!!m && !m.gpageLogs, `${where}: no separate runs list`);
    check(!!m && !/approved|Decided|Kept the|Effort is/.test(m.text), `${where}: no decision on the Log (${m && m.text.slice(0, 300)})`);
    check(!!m && m.text.includes(NEW_SKIP) && !m.text.includes('no screen requirements'), `${where}: the old skip line reads "${NEW_SKIP}" on the Log tab`);
    check(!!m && typeof m.steplog === 'string' && m.steplog.includes(NEW_SKIP) && !m.steplog.includes('no screen requirements'),
      `${where}: the feature page's step log (.gpage-steplog) reads "${NEW_SKIP}"`);
  };
  // The stills are in plain wording: the tab is read as a plain-wording lead (no requirement id on screen).
  await setLead('product');
  const STILL = { light: { [WIDE]: 'wave6-log-tab-plain-light.png', [LOG_NARROW]: 'D-E-log-quiet-plain-420-light.png' },
    dark: { [WIDE]: 'wave6-log-tab-plain-dark.png', [LOG_NARROW]: 'wave6-log-tab-plain-narrow-dark.png' } };
  for (const theme of THEMES) {
    for (const width of [WIDE, LOG_NARROW]) {
      await metrics(width);
      const where = `log plain, ${theme}, ${width}px`;
      await go(`${routes.page}/logs`, theme);
      if (!await waitFor(READY, `${where}: the Log tab`)) continue;
      await sleep(800);   // the reader's lead arrives after the first paint
      let m = await ev(LOG_MEASURE);
      common(where, m);
      check(!!m && m.rows === 20 && /^Show all \d+$/.test(m.all || '') && Number(m.all.replace(/\D/g, '')) > 20, `${where}: 20 rows (LOG_CAP) and "Show all" (${m && m.rows}, ${m && m.all})`);
      check(!!m && !/\bR-[a-z]+-\d+\b/.test(m.text), `${where}: plain wording, no requirement id on screen`);
      check(!!m && m.text.includes('The project changed meanwhile;'), `${where}: the base merge reads plainly`);
      check(!!m && !m.fold && !/Run logs/.test(m.text), `${where}: no Run logs fold in plain wording`);
      await shotOf('.shape-feature-logtab', `log-${theme}-${width}.png`);
      await besideStill(`log-${theme}-${width}.png`, STILL[theme][width], `log-vs-still-${theme}-${width}.png`, theme);
      if (theme === 'light' && width === WIDE) {
        const total = Number((m.all || '').replace(/\D/g, ''));
        await go(`${routes.page}/logs`, theme);   // besideStill left the page
        if (!await waitFor(READY, `${where}: the Log tab again`)) continue;
        await ev(`[...document.querySelectorAll('.shape-feature-logtab')].find((x) => x.offsetParent).querySelector('button.shape-log-all').click()`);
        await sleep(300);
        m = await ev(LOG_MEASURE);
        const focus = await ev(`(() => { const li = document.activeElement && document.activeElement.closest('ol.shape-log-list > li'); return li ? [...li.parentElement.children].indexOf(li) : -1; })()`);
        check(!!m && m.rows === total && m.all === null && focus === 20, `${where}: Show all shows all ${total} rows, goes, and focuses the 21st (${m && m.rows}, ${m && m.all}, focus ${focus})`);
      }
    }
  }
  // Technical wording at Expert: the closed Run logs fold, then opened.
  await setLead('architect');
  for (const theme of THEMES) {
    await metrics(WIDE);
    const where = `log technical, ${theme}, ${WIDE}px`;
    await go(`${routes.page}/logs`, theme);
    if (!await waitFor(READY, `${where}: the Log tab`)) continue;
    await sleep(800);
    let m = await ev(LOG_MEASURE);
    common(where, m);
    check(!!m && !!m.fold && m.fold.expanded === 'false' && /^Run logs · \d+ runs?$/.test(m.fold.text), `${where}: the Run logs fold is shut, aria-expanded 'false' (${m && JSON.stringify(m.fold)})`);
    await ev(`[...document.querySelectorAll('.shape-feature-logtab')].find((x) => x.offsetParent).querySelector(':scope > button.plan-check-line').click()`);
    await sleep(300);
    m = await ev(LOG_MEASURE);
    check(!!m && !!m.fold && m.fold.expanded === 'true', `${where}: the fold opens, aria-expanded 'true'`);
    await shotOf('.shape-feature-logtab', `log-folds-${theme}-1280.png`);
    await besideStill(`log-folds-${theme}-1280.png`, `E-log-folds-open-${theme}.png`, `log-folds-vs-still-${theme}-1280.png`, theme);
  }
  const savedSkip = getDb().prepare('SELECT text FROM pipeline_events WHERE id = ?').get(skipId)?.text;
  check(savedSkip === OLD_SKIP, `log: the saved skip row reads back byte-equal after the page drew it (${JSON.stringify(savedSkip)})`);
}

// ---- Shaper small runs slice 7 (G3, G4, G6): the work surface. Run 9 on its review fix: the Runs list's feature row
// reads `Run 9 · Review · fixing 2 findings` as one split line, its barred member row `fixing 2 findings` alone (the
// bar names the stage), the Chat card row `Review · fixing 2 findings` and the run page head `Review` with the step.
// Light and dark at 1280px and 360px, Expert: `work-review-fix-{theme}-{width}.png` (the Runs list group),
// `work-review-fix-card-{theme}-{width}.png`, `work-review-fix-run-{theme}-{width}.png`. Then plain wording at 360px
// (`work-review-fix-plain-{theme}-360.png`): the run's long title leads, and the detail is cut first.
const WORK_LINE = 'Review · fixing 2 findings';
const RUNS_LAST = 'worca-cc.runs.last';   // app.js RUNS_LAST_KEY: the Runs list's last opened item
const ROW_GAP_PX = 12;   // a Runs list row's gap between its title and the next box, with a little slack
/** Every visible split line under `rootSel`: its parts' scroll and client widths, its height and line height. */
const WORK_SPLITS = (rootSel) => `(() => {
  const root = [...document.querySelectorAll(${JSON.stringify(rootSel)})].find((x) => x.offsetParent);
  if (!root) return null;
  const box = (e) => (e ? { sw: e.scrollWidth, cw: e.clientWidth, text: e.textContent } : null);
  return [...root.querySelectorAll('.run-work-line')].filter((l) => l.offsetParent).map((l) => ({
    text: l.textContent, title: l.title, lead: box(l.querySelector('.run-work-lead')), stage: box(l.querySelector('.run-work-stage')),
    detail: box(l.querySelector('.run-work-detail')), line: box(l),
    height: l.getBoundingClientRect().height, lineHeight: parseFloat(getComputedStyle(l).lineHeight) || 0 }));
})()`;
/** The work surface's reads in the open Runs list: the feature row's line and run 9's barred member row. */
const WORK_SIDE = (featureId) => `(() => {
  const it = document.querySelector(${JSON.stringify(groupSel(featureId))});
  if (!it || !it.offsetParent) return null;
  const sub = it.querySelector(':scope > a.runs-row > .runs-row-sub');
  const row = [...it.querySelectorAll('.runs-item[data-level="member"]')].find((x) => /^9 · /.test(x.querySelector(':scope > a.runs-row > .runs-row-title')?.textContent || ''));
  const a = row && row.querySelector(':scope > a.runs-row'); const ms = a && a.querySelector(':scope > .runs-row-sub'); const title = a && a.querySelector(':scope > .runs-row-title');
  // The row's free width on the title's line: the row's right edge less the right edge of its last box on that line.
  const tb = title && title.getBoundingClientRect();
  const onLine = a ? [...a.children].filter((c) => { const b = c.getBoundingClientRect(); return tb && b.width && Math.abs(b.top - tb.top) < tb.height; }) : [];
  const free = a && onLine.length ? a.getBoundingClientRect().right - Math.max(...onLine.map((c) => c.getBoundingClientRect().right)) : 0;
  return { feature: sub ? sub.textContent : null, split: !!sub && sub.classList.contains('run-work-line'),
    member: ms ? ms.textContent : null, memberTitle: ms ? ms.title : null, bar: !!(a && a.querySelector(':scope > .runs-stage')),
    titleCut: !!title && title.scrollWidth > title.clientWidth + 1, free: Math.round(free) };
})()`;
/** The checks every split line at a narrow width must pass: lead (a run number) and stage whole, one line box, and the
 *  detail cut first when the line does not fit. */
function judgeSplits(where, splits, { plain = false } = {}) {
  if (!splits || !splits.length) { check(false, `${where}: a .run-work-line on screen`); return; }
  for (const s of splits) {
    const w = `${where}: "${s.text}"`;
    check(!!s.stage && s.stage.sw <= s.stage.cw, `${w}: the run-work-stage is whole (scrollWidth ${s.stage && s.stage.sw} <= clientWidth ${s.stage && s.stage.cw})`);
    if (s.lead && !plain) check(s.lead.sw <= s.lead.cw, `${w}: the run-work-lead run number is whole (${s.lead.sw} <= ${s.lead.cw})`);
    check(s.lineHeight > 0 && s.height <= s.lineHeight + 1, `${w}: one line box (height ${s.height} vs lineHeight ${s.lineHeight})`);
    const over = s.line.sw > s.line.cw || (s.detail && s.detail.sw > s.detail.cw);
    if (over) check(!!s.detail && s.detail.sw > s.detail.cw, `${w}: it does not fit, so the run-work-detail is cut first (scrollWidth ${s.detail && s.detail.sw} > clientWidth ${s.detail && s.detail.cw})`);
    check(s.title.includes(s.text.replace(/^Working · /, '')), `${w}: its title holds the whole line ("${s.title}")`);
  }
}
if ((!process.env.WORLD && !process.env.SURFACE) || process.env.SURFACE === 'work') {
  const routes = seed('work-review-fix');
  const passes = [...THEMES.flatMap((theme) => [WIDE, SIDE_NARROW].map((width) => ({ theme, width, plain: false }))),
    ...THEMES.map((theme) => ({ theme, width: SIDE_NARROW, plain: true }))];
  for (const { theme, width, plain } of passes) {
    if (plain) {
      const r = await fetch(`${base}/api/answerer`, { method: 'PUT', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ lead: 'product' }) });
      check(r.ok, `work: the answerer lead is set to product, plain wording (${r.status})`);
    }
    await metrics(width);
    const tag = `${plain ? 'plain-' : ''}${theme}-${width}`;
    const where = `work review fix${plain ? ' plain' : ''}, ${theme}, ${width}px`;
    // The Runs list: the feature row and run 9's barred member row. A narrow #runs reopens the last opened run over the
    // list, so the remembered item is dropped first.
    await ev(`(() => { try { localStorage.removeItem(${JSON.stringify(RUNS_LAST)}); } catch {} return 0; })()`);   // about:blank has no storage
    if (await openSide(routes, theme, where)) {
      const wantFeature = plain ? `${WORK_TITLE} · ${WORK_LINE}` : `Run 9 · ${WORK_LINE}`;
      await waitFor(`(() => { const m = (${WORK_SIDE(routes.featureId)}); return !!m && m.feature === ${JSON.stringify(wantFeature)}; })()`, `${where}: the feature row reads "${wantFeature}"`);
      await skipWelcome(); await sleep(400);
      const m = await ev(WORK_SIDE(routes.featureId));
      results.rows.push({ where, work: m });
      check(!!m && m.feature === wantFeature && m.split, `${where}: the feature row is the split line "${wantFeature}" (${m && m.feature})`);
      check(!!m && m.bar && m.member === 'fixing 2 findings', `${where}: beside its stage bar run 9's member row reads "fixing 2 findings" alone (${m && m.member})`);
      check(!!m && m.memberTitle === WORK_LINE, `${where}: the member row's title keeps "${WORK_LINE}" (${m && m.memberTitle})`);
      if (width === SIDE_NARROW) {
        const splits = await ev(WORK_SPLITS(groupSel(routes.featureId)));
        results.rows.push({ where, splits });
        judgeSplits(where, splits, { plain });
        if (plain) check(!!splits && splits.some((s) => s.detail && s.detail.sw > s.detail.cw), `${where}: the long title leaves no room, so the detail is cut (${JSON.stringify(splits && splits.map((s) => s.detail))})`);
        // Free width beyond the row's own gap (8px) would mean the title is cut early.
        check(!!m && (!m.titleCut || m.free <= ROW_GAP_PX), `${where}: run 9's title is not cut while its row has free width (cut ${m && m.titleCut}, free ${m && m.free}px)`);
      }
      await shotOf(groupSel(routes.featureId), plain ? `work-review-fix-plain-${theme}-${width}.png` : `work-review-fix-${theme}-${width}.png`);
    }
    if (plain) continue;
    // The Chat card's run 9 row: no bar, so the stage leads.
    await go(routes.card, theme);
    if (await waitFor(`(() => { const m = (${ROWS(SURFACES.card)}); return !!m && (m.rows.find((r) => r.run === 9) || {}).word === ${JSON.stringify(WORK_LINE)}; })()`, `${where} card: run 9 reads "${WORK_LINE}"`)) {
      await skipWelcome(); await sleep(400);
      if (width === SIDE_NARROW) judgeSplits(`${where} card`, await ev(WORK_SPLITS(SURFACES.card)));
      await shotOf('.chat-rc', `work-review-fix-card-${tag}.png`);
    }
    // The run page head: Review, with the step; the Refine line keeps its sentence from the same count.
    await go(`#running/run-${routes.pipelineOf(9)}`, theme);
    if (await waitFor(`(() => { const l = [...document.querySelectorAll('.run-state-line')].find((x) => x.offsetParent); return !!l && l.dataset.text === ${JSON.stringify(WORK_LINE)}; })()`, `${where} run page: the head reads "${WORK_LINE}"`)) {
      await skipWelcome(); await sleep(400);
      const h = await ev(`(() => { const l = [...document.querySelectorAll('.run-state-line')].find((x) => x.offsetParent);
        const r = [...document.querySelectorAll('.run-role-refine')].find((x) => x.offsetParent);
        return { word: l.querySelector('.run-state-word').textContent, refine: r ? r.textContent : null,
          agents: [...document.querySelectorAll('.run-agents .plan-check-row')].filter((x) => x.offsetParent).map((x) => x.querySelector('.plan-check-detail').textContent) }; })()`);
      results.rows.push({ where: `${where} run page`, head: h });
      check(h.word === 'Review', `${where} run page: the head's word is Review (${h.word})`);
      check(h.refine === 'Fixing 2 findings from Correctness', `${where} run page: the Refine line reads "Fixing 2 findings from Correctness" (${h.refine})`);
      check(!h.agents.includes('building'), `${where} run page: no Agents row reads building (${JSON.stringify(h.agents)})`);
      await shotOf(SURFACES.run, `work-review-fix-run-${tag}.png`, 'center');
    }
  }
  await fetch(`${base}/api/answerer`, { method: 'PUT', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ lead: null }) });
  await metrics(WIDE);
}

// ---- Slice 8 (R-po-5: G11, G12): a held answer says so. Run 4's run page, side panel and rows in the held world; the
// done rows of the some-done world.
const HELD_WORD = 'Answered · continues after run 3';
/** The held run page (or side panel) under `rootSel`: the head, the bar, the fill's computed transition and the panel. */
const HELD_PAGE = (rootSel) => `(() => {
  const root = [...document.querySelectorAll(${JSON.stringify(rootSel)})].find((x) => x.offsetParent);
  if (!root) return null;
  const line = root.querySelector('.run-state-line'); const bar = root.querySelector('.rd-sheet .run-status .run-prog');
  const cur = bar ? bar.querySelector('.run-prog-sec.is-current') : null;
  const fill = cur ? cur.querySelector('.run-prog-fill') : bar ? bar.querySelector('.run-prog-fill') : null;
  const q = root.querySelector('.rd-questions .qpanel');
  const cs = q ? getComputedStyle(q) : null;
  const probe = document.createElement('div'); probe.style.cssText = 'background: var(--amber-wash)'; document.body.append(probe);
  const wash = getComputedStyle(probe).backgroundColor; probe.remove();
  return { word: line ? line.querySelector('.run-state-word')?.textContent : null, text: line ? line.dataset.text : null,
    pulseDots: root.querySelectorAll('.rd-sheet .status-dot.is-pulse, .run-state-line .status-dot.is-pulse').length,
    pulse: bar ? bar.dataset.pulse : null, still: bar ? bar.dataset.still ?? null : null, stage: cur ? cur.dataset.stage : null,
    barShown: !!bar && !bar.hidden && !!bar.offsetParent && bar.getBoundingClientRect().height > 0,
    fold: root.querySelector('.rd-glance')?.dataset.shaperWait ?? null,
    barWhy: bar ? { hidden: bar.hidden, parentHidden: !!bar.closest('[hidden]'), h: bar.getBoundingClientRect().height, display: getComputedStyle(bar).display } : 'no .run-prog in .rd-sheet .run-status',
    transitionDuration: fill ? getComputedStyle(fill).transitionDuration : null,
    held: q ? q.dataset.held ?? null : null, backgroundColor: cs ? cs.backgroundColor : null, wash,
    borderWidth: cs ? cs.borderTopWidth : null, padding: cs ? cs.paddingTop : null,
    rows: q ? [...q.querySelectorAll('li.chat-rc-log-row')].map((li) => li.textContent.trim()) : [],
    list: q && q.querySelector('ol.chat-rc-log') ? q.querySelector('ol.chat-rc-log').getAttribute('aria-label') : null,
    frame: q ? q.querySelectorAll('.qpanel-head, .step-head, .qopt, button').length : -1, children: q ? q.children.length : -1,
    ovState: [...root.querySelectorAll('.rd-ov-state')].map((x) => x.textContent.trim()).join(' | '),
    questionsAbove: /questions above/i.test(root.innerText || '') };
})()`;
function judgeHeldPage(where, h) {
  if (!h) { check(false, `${where}: the held run page is on screen`); return; }
  results.rows.push({ where, held: h });
  check(h.word === HELD_WORD && h.text === HELD_WORD, `${where}: the head reads "${HELD_WORD}" once (${h.word} | ${h.text})`);
  check(h.barShown, `${where}: the still bar is on screen, no Shaper wait fold over it (${JSON.stringify(h.barWhy)}, fold ${h.fold})`);
  check(h.pulseDots === 0 && h.pulse === 'off' && h.still === 'on', `${where}: no pulse, the bar data-still="on" (dots ${h.pulseDots}, pulse ${h.pulse}, still ${h.still})`);
  check(h.stage === 'plan', `${where}: the bar's current section is Plan, where run 4 stopped (${h.stage})`);
  check(/^0s(, 0s)*$/.test(String(h.transitionDuration)), `${where}: the fill's computed transition-duration is 0s (${h.transitionDuration})`);
  check(h.held === '' && h.children === 1 && h.frame === 0 && h.rows.length === 1 && h.list === 'Steps',
    `${where}: the panel is one receipt line in the Steps list, data-held, no frame (${JSON.stringify([h.held, h.children, h.frame, h.rows, h.list])})`);
  check(h.rows.length === 1 && !/\bkeep\b|decided by you/.test(h.rows[0]), `${where}: the receipt is a full sentence (${h.rows[0]})`);
  check(h.backgroundColor !== h.wash && /^rgba\(0, 0, 0, 0\)$|transparent/.test(String(h.backgroundColor)) && h.borderWidth === '0px' && h.padding === '0px',
    `${where}: the panel has no wash, border or padding (background-color ${h.backgroundColor}, border ${h.borderWidth}, padding ${h.padding})`);
  check(!/questions above/i.test(h.ovState) && !h.questionsAbove,
    `${where}: no "Parked … questions above" line on the page (.rd-ov-state "${h.ovState}")`);
}
if ((!process.env.WORLD && !process.env.SURFACE) || process.env.SURFACE === 'held-answer') {
  const routes = seed('held-answer');
  const runId = `run-${routes.pipelineOf(4)}`;
  for (const theme of THEMES) {
    for (const width of [WIDE, SIDE_NARROW]) {
      await metrics(width);
      const where = `held-answer run 4 page, ${theme}, ${width}px`;
      await go(routes.run(4), theme);
      await waitFor(`(() => { const h = (${HELD_PAGE('#run-detail')}); return !!h && h.word === ${JSON.stringify(HELD_WORD)} && h.held === ''; })()`, `${where}: the held head and receipt`);
      await skipWelcome(); await sleep(500);
      judgeHeldPage(where, await ev(HELD_PAGE('#run-detail')));
      await shotOf('#run-detail', `held-answer-${theme}-${width}.png`);
      await shotOf('#run-detail .rd-sheet', `held-answer-bar-${theme}-${width}.png`);
    }
    await metrics(WIDE);
    // The run side panel (Chat › the run): the same receipt and still bar.
    { const where = `held-answer side panel, ${theme}, ${WIDE}px`;
      const root = '[data-chat-panel] .crp-host > .rd';
      await go(`#chat/new/run/${runId}`, theme);
      await waitFor(`(() => { const h = (${HELD_PAGE(root)}); return !!h && h.held === ''; })()`, `${where}: the held receipt`);
      await skipWelcome(); await sleep(500);
      judgeHeldPage(where, await ev(HELD_PAGE(root)));
      await shotOf(root, `held-answer-panel-${theme}.png`); }
    // Slice 8 (requirements-1-1): the panel at 360px too.
    { await metrics(SIDE_NARROW);
      const where = `held-answer side panel, ${theme}, ${SIDE_NARROW}px`;
      const root = '[data-chat-panel] .crp-host > .rd';
      await go(`#chat/new/run/${runId}`, theme);
      await waitFor(`(() => { const h = (${HELD_PAGE(root)}); return !!h && h.held === ''; })()`, `${where}: the held receipt`);
      await skipWelcome(); await sleep(500);
      judgeHeldPage(where, await ev(HELD_PAGE(root)));
      await shotOf(root, `held-answer-panel-${theme}-${SIDE_NARROW}.png`);
      await metrics(WIDE); }
    // The Runs list: the feature row names run 4 and its held words; run 4's member row says them on the dashed ring.
    { const where = `held-answer side, ${theme}, ${WIDE}px`;
      if (await openSide(routes, theme, where)) {
        await skipWelcome(); await sleep(500);
        const side = await ev(SIDE_ROWS(routes.featureId));
        const line = await ev(`(() => document.querySelector(${JSON.stringify(`${groupSel(routes.featureId)} > a.runs-row > .runs-row-sub`)})?.textContent ?? null)()`);
        const four = side ? side.rows.find((r) => r.run === 4) : null;
        results.rows.push({ where, line, four });
        check(line === `Run 4 · ${HELD_WORD}`, `${where}: the feature row reads "Run 4 · ${HELD_WORD}" (${line})`);
        check(!!four && four.word === HELD_WORD && /is-dashed-ring/.test(four.dot) && !/is-pulse/.test(four.dot), `${where}: run 4's member row (${four && four.word}, ${four && four.dot})`);
        await shotOf(groupSel(routes.featureId), `held-answer-side-${theme}.png`);
      }
    }
  }
  // Done rows: mark and title only, named "{title}, done", on the card, the feature page and the Runs list.
  const done = seed('some-done');
  for (const theme of THEMES) {
    for (const width of [WIDE, SIDE_NARROW]) for (const surface of ['card', 'page']) {
      await metrics(width);
      const where = `done rows ${surface}, ${theme}, ${width}px`;
      await go(done[surface], theme);
      if (!await waitFor(ready(SURFACES[surface]), `${where}: 16 marked run rows`)) continue;
      await skipWelcome(); await sleep(500);
      const m = await ev(ROWS(SURFACES[surface]));
      const rows = m ? m.rows.filter((r) => r.mark === 'done') : [];
      results.rows.push({ where, rows });
      check(rows.length === 3 && rows.every((r) => r.word == null && /, done$/.test(String(r.name)) && /is-green/.test(r.dot)),
        `${where}: runs 1, 3 and 11 show their green mark and title, no word, named "…, done" (${JSON.stringify(rows.map((r) => [r.run, r.word, r.name]))})`);
      await shotOf(surface === 'card' ? '.chat-rc' : SURFACES.page, width === WIDE ? `done-rows-${surface}-${theme}.png` : `done-rows-${surface}-${theme}-${width}.png`);
    }
    await metrics(WIDE);
    { const where = `done rows side, ${theme}, ${WIDE}px`;
      if (await openSide(done, theme, where)) {
        await skipWelcome(); await sleep(500);
        const side = await ev(SIDE_ROWS(done.featureId));
        const rows = side ? side.rows.filter((r) => r.mark === 'done') : [];
        results.rows.push({ where, rows });
        check(rows.length === 3 && rows.every((r) => r.word == null && /, done$/.test(String(r.name))),
          `${where}: runs 1, 3 and 11 show their mark and title, no word, named "…, done" (${JSON.stringify(rows.map((r) => [r.run, r.word, r.name]))})`);
        await shotOf(groupSel(done.featureId), `done-rows-side-${theme}.png`);
      }
    }
  }
}

// Shaper small runs slice 10 (R-ux-2, I1-I6): a flag-started run's Agents tab and the one linking line.
if ((!process.env.WORLD && !process.env.SURFACE) || process.env.SURFACE === 'agents-tab') {
  const LINE = 'Review · fixing 1 finding · Correctness reviewer';
  const FOUR = 'Review · Correctness reviewer and 3 more';
  const DEV_SHOTS_DIR = process.env.DEV_SHOTS_DIR || '';
  const setLevel = async (uiLevel) => { const r = await post('/api/settings', { uiLevel }); check(r.ok, `the interface mode is ${uiLevel} (HTTP ${r.status})`); };
  /** Queues the app's shot beside dev's shot of the same name; the pairs are drawn after the checks (a pair page
   *  replaces the app's page). */
  const devPairs = [];
  const besideDev = async (file, theme) => { devPairs.push([file, theme]); };
  /** The app's shot beside dev's shot of the same name; skipped without DEV_SHOTS_DIR. */
  const drawDevPair = async (file, theme) => {
    if (!DEV_SHOTS_DIR) { log(`skip agents-vs-dev-${file}: no DEV_SHOTS_DIR`); return; }
    const dev = path.join(DEV_SHOTS_DIR, file);
    const app = path.join(SHOTS, file);
    if (!existsSync(dev) || !existsSync(app)) { log(`skip agents-vs-dev-${file}: no pair`); return; }
    const src = (f) => `data:image/png;base64,${readFileSync(f).toString('base64')}`;
    await metrics(WIDE);
    await cdp('Page.navigate', { url: 'about:blank' });
    await sleep(300);
    await ev(`(() => { document.body.style.cssText = 'margin:0;padding:16px;background:${theme === 'dark' ? '#1b1b1a' : '#fff'};font:13px system-ui;color:${theme === 'dark' ? '#eee' : '#222'}';
      document.body.innerHTML = '<div id="pair" style="display:flex;gap:24px;align-items:flex-start">'
        + '<figure style="margin:0"><figcaption>App</figcaption><img style="max-width:640px"></figure>'
        + '<figure style="margin:0"><figcaption>Dev</figcaption><img style="max-width:640px"></figure></div>';
      const [a, d] = document.querySelectorAll('#pair img'); a.src = ${JSON.stringify(src(app))}; d.src = ${JSON.stringify(src(dev))};
      return 0; })()`);
    await waitFor(`[...document.querySelectorAll('#pair img')].every((i) => i.complete && i.naturalWidth > 0)`, `agents-vs-dev-${file}: both images loaded`);
    await shotOf('#pair', `agents-vs-dev-${file}`);
  };
  /** The screen's line, its Agents tab and the tab bar, as drawn. */
  const AGENTS_READ = (root) => `(() => {
    const screen = document.querySelector(${JSON.stringify(root)});
    if (!screen) return null;
    const shown = (el) => !!el && !!el.offsetParent && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden';
    const a = [...screen.querySelectorAll('a.run-agents-now')].find(shown) || null;
    const tail = a && a.querySelector('.run-work-tail');
    const tab = screen.querySelector('.rd-tab[data-sec="agents"]');
    const bar = screen.querySelector('.rd-tabs');
    const sec = screen.querySelector('.rd-sec[data-sec="agents"]');
    const badge = tab && tab.querySelector('.rd-tab-badge');
    return {
      lines: [...screen.querySelectorAll('a.run-agents-now')].filter(shown).length,
      line: a && { text: a.textContent, href: a.getAttribute('href'), title: a.getAttribute('title'), aria: a.getAttribute('aria-label'),
        sw: a.scrollWidth, cw: a.clientWidth, tailText: tail ? tail.textContent : '', tailSw: tail ? tail.scrollWidth : 0, tailCw: tail ? tail.clientWidth : 0 },
      tab: tab && { level: tab.dataset.minLevel || '', hidden: tab.hidden, onBar: shown(tab), folded: tab.hasAttribute('data-overflow'),
        active: tab.classList.contains('active'), badge: shown(badge) ? badge.textContent : null },
      bar: bar && { sw: bar.scrollWidth, cw: bar.clientWidth },
      rows: sec ? [...sec.querySelectorAll('.run-agents .plan-check-row')].filter(shown).length : 0,
      title: sec ? shown(sec.querySelector('.run-agents-sessions-title')) : false,
      sessions: sec ? shown(sec.querySelector('.rd-run-subagents')) : false,
    };
  })()`;
  const OPEN_TAB = (root) => `(() => { const t = document.querySelector(${JSON.stringify(`${root} .rd-tab[data-sec="agents"]`)}); if (!t) return false; t.click(); return true; })()`;
  const judgeLine = (where, m, want, runId) => {
    results.rows.push({ where, m });
    check(!!m && m.lines === 1 && m.line && m.line.text === want, `${where}: one line reads "${want}" (${m && m.line && m.line.text})`);
    check(!!m && !!m.line && String(m.line.href).endsWith(`#running/${runId}/details/agents`), `${where}: the line links to the run page's Agents tab (${m && m.line && m.line.href})`);
    check(!!m && !!m.line && m.line.sw <= m.line.cw, `${where}: the line is one line, no sideways scroll (${m && m.line && `${m.line.sw} > ${m.line.cw}`})`);
    check(!!m && !!m.line && m.line.aria === `Agents: ${m.line.title}` && String(m.line.title).endsWith(want), `${where}: its tooltip and accessible name name the run (${m && m.line && m.line.title})`);
  };
  const routes = seed('agents-tab');
  const runId = `run-${routes.pipelineOf(9)}`;
  const live = runs.get(runId);
  live.orch.state.subAgents = [
    { id: 'a1', label: 'Explore repo', nodeId: 'n_impl', cycle: 2, status: 'running', startedAt: now },
    { id: 'a2', label: 'Read the tests', nodeId: 'n_tests', cycle: 1, status: 'finished', durationMs: 1000 }];
  // 1. Expert: the line, its hover and focus, the tab with "Sub-agents", the sessions and the count, and the side panel.
  await setLevel('expert');
  for (const theme of THEMES) {
    for (const width of [WIDE, SIDE_NARROW]) {
      await metrics(width);
      const where = `agents-tab Expert run page, ${theme}, ${width}px`;
      await go(`#running/${runId}`, theme);
      await waitFor(`!!document.querySelector('#run-detail a.run-agents-now')`, `${where}: the line`);
      await skipWelcome(); await sleep(500);
      const m = await ev(AGENTS_READ('#run-detail'));
      judgeLine(where, m, LINE, runId);
      check(!!m && !!m.bar && m.bar.sw <= m.bar.cw, `${where}: the tab bar has no sideways scroll (${m && m.bar && `${m.bar.sw} > ${m.bar.cw}`})`);
      await shotOf('#run-detail .rd-run-agents', `agents-line-${theme}-${width}.png`);
      await besideDev(`agents-line-${theme}-${width}.png`, theme);
      if (width === WIDE && m && m.line) {   // the checkpoint (DEV_SHOTS_DIR's source) draws no line to point at
        // Hover: real pointer input over the link; then focus-visible from the keyboard's way in.
        await go(`#running/${runId}`, theme);
        await waitFor(`!!document.querySelector('#run-detail a.run-agents-now')`, `${where}: the line again`);
        await skipWelcome(); await sleep(400);
        const at = await ev(`(() => { const a = document.querySelector('#run-detail a.run-agents-now'); a.scrollIntoView({ block: 'center' }); const b = a.getBoundingClientRect(); return { x: b.left + 20, y: b.top + b.height / 2 }; })()`);
        await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
        await sleep(250);
        const hover = await ev(`(() => { const a = document.querySelector('#run-detail a.run-agents-now'); const cs = getComputedStyle(a); return { hover: a.matches(':hover'), deco: cs.textDecorationLine, color: cs.textDecorationColor || cs.color }; })()`);
        check(hover.hover && /underline/.test(hover.deco), `${where}: hover underlines the line (${JSON.stringify(hover)})`);
        await shotOf('#run-detail .rd-run-agents', `agents-line-hover-${theme}.png`);
        await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
        // The keyboard's way in (a script focus keeps the pointer mode, which hides rings by design): Shift+Tab off the
        // link, then Tab back onto it.
        await ev(`document.querySelector('#run-detail a.run-agents-now').focus();0`);
        await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
        await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
        await pressKey('Tab', 'Tab', 9);
        await sleep(250);
        check(await ev(`document.activeElement === document.querySelector('#run-detail a.run-agents-now')`), `${where}: Tab reaches the line`);
        const focus = await ev(`(() => { const a = document.querySelector('#run-detail a.run-agents-now'); const cs = getComputedStyle(a); return { fv: a.matches(':focus-visible'), deco: cs.textDecorationLine, outline: cs.outlineStyle }; })()`);
        check(focus.fv && /underline/.test(focus.deco) && focus.outline !== 'none', `${where}: focus-visible underlines the line and draws the ring (${JSON.stringify(focus)})`);
        await shotOf('#run-detail .rd-run-agents', `agents-line-focus-${theme}.png`);
      }
      await ev(OPEN_TAB('#run-detail'));
      await waitFor(`(() => { const s = document.querySelector('#run-detail .rd-sec[data-sec="agents"]'); return !!s && !s.hidden && !!s.querySelector('.run-agents-sessions-title'); })()`, `${where}: the Agents tab`);
      await sleep(400);
      const t = await ev(AGENTS_READ('#run-detail'));
      results.rows.push({ where: `${where}, Agents tab`, t });
      check(!!t && t.tab && t.tab.active && t.rows >= 4, `${where}: the Agents tab is open with the role rows (${t && t.rows})`);
      check(!!t && t.title && t.sessions, `${where}: "Sub-agents" and the sessions show at Expert`);
      check(!!t && t.tab && t.tab.badge === '2', `${where}: the tab's count shows at Expert (${t && t.tab && t.tab.badge})`);
      await shotOf('#run-detail .rd-sec[data-sec="agents"]', `agents-tab-${theme}-${width}.png`);
      await besideDev(`agents-tab-${theme}-${width}.png`, theme);
      // The run side panel: the same line, linking to the run page's Agents tab.
      await metrics(width);
      const pwhere = `agents-tab side panel, ${theme}, ${width}px`;
      const root = '[data-chat-panel] .crp-host > .rd';
      await go(`#chat/new/run/${runId}/overview`, theme);
      await waitFor(`!!document.querySelector(${JSON.stringify(`${root} a.run-agents-now`)})`, `${pwhere}: the line`);
      await skipWelcome(); await sleep(500);
      judgeLine(pwhere, await ev(AGENTS_READ(root)), LINE, runId);
      await shotOf(root, `agents-tab-panel-${theme}-${width}.png`);
      await besideDev(`agents-tab-panel-${theme}-${width}.png`, theme);
    }
  }
  // 2. Simple, after Expert: the tab is reachable, with the role rows; no "Sub-agents", sessions or count.
  await setLevel('simple');
  for (const theme of THEMES) {
    for (const width of [WIDE, SIDE_NARROW]) {
      await metrics(width);
      const where = `agents-tab Simple run page, ${theme}, ${width}px`;
      await go(`#running/${runId}`, theme);
      await waitFor(`!!document.querySelector('#run-detail a.run-agents-now')`, `${where}: the line`);
      await skipWelcome(); await sleep(500);
      const m = await ev(AGENTS_READ('#run-detail'));
      judgeLine(where, m, LINE, runId);
      check(!!m && m.tab && !m.tab.hidden && m.tab.level === 'simple' && (m.tab.onBar || m.tab.folded), `${where}: the Agents tab is on the bar or in its More menu (${JSON.stringify(m && m.tab)})`);
      check(!!m && !!m.bar && m.bar.sw <= m.bar.cw, `${where}: the tab bar has no sideways scroll`);
      await ev(OPEN_TAB('#run-detail'));
      await waitFor(`(() => { const s = document.querySelector('#run-detail .rd-sec[data-sec="agents"]'); return !!s && !s.hidden && !!s.querySelector('.run-agents'); })()`, `${where}: the Agents tab`);
      await sleep(400);
      const t = await ev(AGENTS_READ('#run-detail'));
      results.rows.push({ where: `${where}, Agents tab`, t });
      check(!!t && t.rows >= 4, `${where}: the role rows show at Simple (${t && t.rows})`);
      check(!!t && !t.title && !t.sessions, `${where}: no "Sub-agents" and no sessions at Simple`);
      check(!!t && t.tab && t.tab.badge == null, `${where}: no count on the tab at Simple (${t && t.tab && t.tab.badge})`);
      await shotOf('#run-detail .rd-sec[data-sec="agents"]', `agents-tab-simple-${theme}-${width}.png`);
    }
  }
  await setLevel('expert');
  // 3. Four code reviewers at once, at 360px: the first role name whole, the detail cut first, the whole name in the title.
  const four = seed('agents-four');
  const fourId = `run-${four.pipelineOf(9)}`;
  for (const theme of THEMES) {
    await metrics(SIDE_NARROW);
    const where = `agents-four run page, ${theme}, ${SIDE_NARROW}px`;
    await go(`#running/${fourId}`, theme);
    await waitFor(`!!document.querySelector('#run-detail a.run-agents-now')`, `${where}: the line`);
    await skipWelcome(); await sleep(500);
    const m = await ev(AGENTS_READ('#run-detail'));
    judgeLine(where, m, FOUR, fourId);
    check(!!m && !!m.line && m.line.tailSw <= m.line.tailCw, `${where}: the .run-work-tail is not cut (${m && m.line && `${m.line.tailSw} > ${m.line.tailCw}`})`);
    check(!!m && !!m.line && m.line.title.includes('Correctness reviewer and 3 more') && m.line.aria.includes('Correctness reviewer and 3 more'),
      `${where}: the title and accessible name carry "Correctness reviewer and 3 more"`);
    await shotOf('#run-detail .rd-run-agents', `agents-four-${theme}-360.png`);
  }
  for (const [file, theme] of devPairs) await drawDevPair(file, theme);
  await metrics(WIDE);
}

// Shaper slice 12 (H1-H6, H9, D16): a marked feature's Shaper items read "Story criteria" / "criteria" with the flag on.
if ((!process.env.WORLD && !process.env.SURFACE) || process.env.SURFACE === 'criteria') {
  const CRITERIA_CELLS = ['tab', 'overview', 'start', 'ship', 'stop'];
  const CRITERIA_OFF_CELLS = ['start', 'tab'];
  /** A cell's drawn words: its text, every title / aria-label / aria-description, and the parts each cell checks. */
  const CELL_READ = (sel) => `(() => {
    const root = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.offsetParent);
    if (!root) return null;
    const attrs = [...root.querySelectorAll('*')].flatMap((e) => ['title', 'aria-label', 'aria-description'].map((a) => e.getAttribute(a) || ''));
    const tab = document.querySelector('.gpage-tabs .rd-tab[data-tab="requirements"]');
    const strip = document.querySelector('.gpage-tabs');
    const label = document.querySelector('.gpage-labels [data-fact="requirements"] .rd-kv-k');
    const chip = [...document.querySelectorAll('.step-head .ask-mcard-kind')].find((c) => c.offsetParent && c.textContent === 'Story criteria') || null;
    const main = [...root.querySelectorAll('.care-go, .stopa-main')].find((b) => b.offsetParent) || null;
    return { text: root.innerText, attrs: attrs.filter(Boolean).join(' | '),
      tab: tab ? { text: tab.textContent, sw: strip.scrollWidth, cw: strip.clientWidth, own: { sw: tab.scrollWidth, cw: tab.clientWidth } } : null,
      label: label ? { text: label.textContent, desc: label.getAttribute('aria-description'), title: label.getAttribute('title') } : null,
      chip: chip ? { desc: chip.getAttribute('aria-description'), title: chip.getAttribute('title') } : null,
      main: main ? main.textContent : null };
  })()`;
  const noRequirement = (where, m) => check(!!m && !/requirement/i.test(`${m.text}\n${m.attrs}`),
    `${where}: no word "requirement" in the cell (${m && (`${m.text}\n${m.attrs}`.match(/[^\n]*requirement[^\n]*/i) || [''])[0]})`);
  // seed() drops the previous world's live runs, so each cell seeds its world right before it is drawn.
  let current = null; let routes = null;
  const worldOf = (name) => { if (current !== name) { routes = seed(name); current = name; } return routes; };
  const WORLD_OF = { tab: 'criteria-stop', overview: 'criteria-stop', stop: 'criteria-stop', start: 'criteria-start', ship: 'criteria-ship' };
  const CELLS = {
    tab: { route: () => routes.page, sel: '#group-detail .gpage-tabs', ready: `!!document.querySelector('.gpage-tabs .rd-tab[data-tab="requirements"]')` },
    overview: { route: () => routes.page, sel: '#group-detail .gpage-card', ready: `!!document.querySelector('.gpage-labels [data-fact="requirements"] .rd-kv-k')` },
    start: { route: () => `#running/run-${routes.pipelineOf(1)}`, sel: '#run-detail .care-start', ready: `!!document.querySelector('#run-detail .care-go')` },
    ship: { route: () => `${routes.page}/requirements`, sel: '#group-detail .ask-shipcard', ready: `!!document.querySelector('#group-detail .ask-shipcard')` },
    stop: { route: () => routes.card, sel: '.chat-rc', ready: `/Your turn: keep|keep the criterion/i.test(document.querySelector('.chat-rc')?.innerText || '')` },
  };
  for (const theme of THEMES) {
    for (const width of [WIDE, SIDE_NARROW]) {
      await metrics(width);
      for (const cell of CRITERIA_CELLS) {
        const c = CELLS[cell];
        const where = `criteria ${cell}, ${theme}, ${width}px`;
        worldOf(WORLD_OF[cell]);
        await go(c.route(), theme);
        if (!await waitFor(c.ready, `${where}: the cell is drawn`)) {
          log(`     ${where}: on screen: ${await ev('document.querySelector("main, body").innerText.slice(0, 600).replace(/\\s+/g, " ")')}`);
          continue;
        }
        await skipWelcome(); await sleep(500);
        const m = await ev(CELL_READ(c.sel));
        results.rows.push({ where, m });
        noRequirement(where, m);
        if (cell === 'tab') {
          check(!!m && !!m.tab && m.tab.text === 'Story criteria', `${where}: the tab reads "Story criteria" (${m && m.tab && m.tab.text})`);
          const own = (m && m.tab && m.tab.own) || { sw: 1, cw: 0 };
          if (width === SIDE_NARROW) {
            check(own.sw <= own.cw, `${where}: at ${SIDE_NARROW}px the "Story criteria" tab shows its words whole (${own.sw} > ${own.cw})`);
            // The group page's strip keeps its sideways scroll at 360px (runs/running-detail-tab.css), with today's word
            // too: the new word must make it no wider than "Requirements" does.
            const today = await ev(`(() => { const t = document.querySelector('.gpage-tabs .rd-tab[data-tab="requirements"]');
              const s = document.querySelector('.gpage-tabs'); const was = t.textContent; t.textContent = 'Requirements'; const r = { sw: s.scrollWidth, cw: s.clientWidth }; t.textContent = was; return r; })()`);
            results.rows.push({ where: `${where}, today's word`, strip: today });
            check(!!m && !!m.tab && m.tab.sw <= today.sw, `${where}: the tab strip is no wider than with "Requirements" (${m && m.tab && m.tab.sw} vs ${today.sw})`);
          }
        }
        if (cell === 'overview') {
          check(!!m && !!m.label && m.label.text === 'Story criteria' && m.label.desc === NEW_WORDS.tip && m.label.title === NEW_WORDS.tip,
            `${where}: the label reads "Story criteria" with the tip as title and aria-description (${m && JSON.stringify(m.label)})`);
        }
        if (cell === 'start') check(!!m && m.main === 'Start shaping', `${where}: the main button reads 'Start shaping' (${m && m.main})`);
        if (cell === 'ship') check(!!m && /Create (?:PR|\d+ PRs)/.test(m.text), `${where}: the ready Ship card is drawn (${m && m.text.slice(0, 120)})`);
        if (cell === 'stop') check(!!m && /keep the criterion/i.test(m.text), `${where}: the run stop reads "keep the criterion" (Your turn)`);
        await shotOf(c.sel, `criteria-${cell}-${theme}-${width}.png`);
      }
      // The Requirements step's chip, on run 2's page: the H6 tip as its aria-description.
      { const where = `criteria step chip, ${theme}, ${width}px`;
        worldOf('criteria-start');
        await go(`#running/run-${routes.pipelineOf(2)}`, theme);
        if (await waitFor(`[...document.querySelectorAll('.step-head .ask-mcard-kind')].some((c) => c.offsetParent && c.textContent === 'Story criteria')`, `${where}: the chip`)) {
          const m = await ev(CELL_READ('#run-detail'));
          check(!!m && !!m.chip && m.chip.desc === NEW_WORDS.tip && m.chip.title === NEW_WORDS.tip, `${where}: the chip carries the H6 tip as title and aria-description (${m && JSON.stringify(m.chip)})`);
        } }
    }
  }
  // Flag off: the same marked feature keeps today's words (the server and the page read the flag live).
  const OFF_FLAGS = { shaperSmallRuns: false };
  const was = process.env.WORCA_FLAGS;
  process.env.WORCA_FLAGS = Object.entries(OFF_FLAGS).filter(([, on]) => on).map(([k]) => k).join(',');
  await metrics(WIDE);
  for (const theme of THEMES) {
    for (const cell of CRITERIA_OFF_CELLS) {
      const where = `criteria off ${cell}, ${theme}, 1280px`;
      if (cell === 'start') {
        worldOf('criteria-start');
        await go(`#running/run-${routes.pipelineOf(1)}`, theme);
        if (!await waitFor(`!!document.querySelector('#run-detail .care-go')`, `${where}: the Start card`)) continue;
        await sleep(500);
        const m = await ev(CELL_READ('#run-detail .care-start'));
        check(!!m && m.main === 'Start requirements', `${where}: the older Start card's button reads 'Start requirements' (${m && m.main})`);
        await shotOf('#run-detail .care-start', `criteria-off-${cell}-${theme}-1280.png`);
      } else {
        // With the flag off dev draws no feature-layout tab: the page keeps its four tabs and no "Story criteria".
        worldOf('criteria-stop');
        await go(routes.page, theme);
        if (!await waitFor(`!!document.querySelector('#group-detail .gpage-tabs .rd-tab')`, `${where}: the tab strip`)) continue;
        await sleep(500);
        const tabs = await ev(`[...document.querySelectorAll('#group-detail .gpage-tabs .rd-tab')].filter((t) => !t.hidden).map((t) => t.textContent)`);
        check(!tabs.includes('Story criteria') && !tabs.includes('Requirements'), `${where}: no "Story criteria" tab and none named 'Requirements' (${JSON.stringify(tabs)})`);
        await shotOf('#group-detail .gpage-tabs', `criteria-off-${cell}-${theme}-1280.png`);
      }
    }
  }
  if (was === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = was;
}

// Slice 16 (R-qa-5): each ask and failed row word's colour, the computed --bg and their ratio.
await writeFile(path.join(SHOTS, 'run-status-rows-contrast.json'), JSON.stringify(results.contrast, null, 2) + '\n');
results.errors = errors;
check(errors.length === 0, `no page errors${errors.length ? ` — ${errors.slice(0, 3).join(' | ')}` : ''}`);
results.minutes = Math.round((Date.now() - T0) / 600) / 100;
results.failed = failed;
const logFile = path.join(SHOTS, 'rows-measure.json');
await writeFile(logFile, JSON.stringify(results, null, 2) + '\n');
log(`${results.shots.length} PNGs and ${logFile} in ${results.minutes} min; ${failed ? `${failed} FAILED` : 'all passed'}`);
if (failed) process.exitCode = 1;
await shutdown(failed ? 1 : 0);
