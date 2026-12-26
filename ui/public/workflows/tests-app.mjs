import { failedTitle } from '../action-errors.mjs';
import { notify } from '../feedback.mjs';
import { flagOn } from '../flags.mjs';
import { jsonResult, refusalText } from '../http.mjs';
import { typedSince } from '../modal-guard.mjs';
import { pendingSaves } from '../pending-saves.mjs';
import { bytesToBase64 } from '../attach-files.mjs';
import { isGitRun, isNoProjectRun } from '../run-kind.mjs';
import { isReservedWorkflowId } from '../graph/composer.mjs';
import { toggleMenu } from './menu.mjs';
import { renderTestsPage, testsAddress, TESTS_ROUTE_RE } from './tests-view.mjs';
import { sentence as wftSentence, closeTestDialogs } from './test-ui.mjs';
import { renderExampleEditor, BLANK_EXAMPLE } from './example-editor.mjs';
import { openFromRunDialog, openPickRunDialog, canUseAsExample, openTestVersionDialog, defaultPicks } from './test-dialogs.mjs';
import { renderTestProgress } from './test-progress.mjs';
import { renderCompare, renderSideBySide, openWholeResult, askMoreTries } from './test-compare.mjs';
import { renderChecker, renderTrustReport } from './criteria-pages.mjs';
import { SAVE_FIRST_TEXT, CHANGES_NOT_READ_TITLE, NO_DIFF_TEXT, PATCH_CUT_TEXT } from '../../../src/shared/workflow-tests/project-text.mjs';
import { useLabel as wftUseLabel } from '../../../src/shared/workflow-tests/compare.mjs';
import { NO_SOURCE_TEXT, NO_PASSED_TRY_TEXT, TOO_LONG_TEXT } from '../../../src/shared/workflow-tests/criteria-text.mjs';
import { EXAMPLE_FILE_MAX_BYTES } from '../../../src/shared/workflow-tests/checks.mjs';

const WFT_EMPTY = Object.freeze({ view: 'list', workflowId: null, overview: null, error: null, example: null, runId: null,
  exampleId: null, tryIndex: 0, data: null, scripts: [], perTryUsd: null, editorToken: 0, roundId: null });
const WFT_CHECKER_FRESH = Object.freeze({ checkerEmpty: null, checkerCrit: null, checkerName: null, reworded: null, answering: null, rewording: null,
  checkerFrom: null });
const wftBase = (id) => `/api/workflows/${encodeURIComponent(id)}/tests`;
export const DELETED_MEANWHILE = 'This example was deleted, perhaps in another tab, so your changes were not saved. Copy what you need, then go back to Tests.';
const wftDate = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); };

export function createWorkflowTests(deps) {
  const { doc, win, api: gvApi, currentView, confirmModal, openNewPipeline, hdMarkdown } = deps;
  const composer = () => deps.composer();
  const wfvEls = () => ({ tests: doc.getElementById('wfv-tests') });
  const wfvShowPage = (page) => deps.versions().showPage(page);
  const mock = () => deps.mock();
  let wft = { ...WFT_EMPTY };
  const saves = pendingSaves();
  async function wftCall(method, path, body, { asks = false } = {}) {
    const { ok, status, data } = await jsonResult(method, path, body, { fetch: deps.fetch });
    return ok ? { ok, data } : { ok, status, error: wftSentence(refusalText(status, data, asks ? 'GET' : method)), body: data };
  }
  // Why: A late answer must not repaint the page: an example open by then may hold changes nobody saved.
  const wftHere = () => {
    const at = () => [currentView(), wftWorkflowId(), wftOpenSeq, !!wfvEls().tests?.hidden].join();
    const clicked = at();
    return () => at() === clicked;
  };
  const wftFree = () => { const here = wftHere(); const typed = typedSince(doc); return () => here() && !typed(); };
  const wftWorkflowId = () => { const t = composer() && composer().template(); return t && t.id ? t.id : null; };
  const wftStorage = () => { try { return win.localStorage; } catch { return null; } };

  async function wftRefresh() {
    const els = wfvEls();
    if (!els.tests || els.tests.hidden) return;
    const id = wftWorkflowId();
    if (!flagOn('workflowTests') || !id) {
      wft = { ...WFT_EMPTY };
      renderTestsPage(els.tests, null, wftListActions(), { doc, unsaved: true, error: 'Save the workflow first: tests belong to a saved workflow.' });
      wftSyncHash();
      return;
    }
    if (wft.workflowId !== id) wft = { ...WFT_EMPTY, workflowId: id };
    wftSyncHash();
    if (wft.view === 'editor') return;
    const view = wft.view;
    const page = `${wft.runId}|${wft.exampleId}|${wft.roundId}`;
    if (view === 'list' && !wft.overview) renderTestsPage(els.tests, null, wftListActions(), { doc, loading: true });
    const r = view === 'list' ? await wftCall('GET', wftBase(id)) : await wftReadView(id);
    // Why: Without the page check, a slow answer for one test is painted over another test's page.
    if (wftWorkflowId() !== id || wft.view !== view || `${wft.runId}|${wft.exampleId}|${wft.roundId}` !== page) return;
    if (!r.ok && r.status === 404 && view !== 'list') { wftShow('list', { overview: null }); return; }
    // Why: An answer that broke off reads as {}, and painting that crashes.
    const got = r.ok && r.data && Object.keys(r.data).length ? r.data : null;
    if (view === 'list') wft.overview = got; else wft.data = got;
    wft.error = r.ok ? null : r.error;
    wftRender();
  }
  function wftReadView(id) {
    if (wft.view === 'checker') {
      return wft.roundId ? wftCall('GET', `${wftBase(id)}/examples/${wft.exampleId}/checker/${wft.roundId}`) : Promise.resolve({ ok: true, data: null });
    }
    if (wft.view === 'trust') return wftCall('GET', `${wftBase(id)}/trust`);
    const base = `${wftBase(id)}/runs/${wft.runId}`;
    if (wft.view === 'progress') return wftCall('GET', base);
    if (wft.view === 'compare') return wftCompareRead(base);
    if (wft.view === 'detail') return wftCall('GET', `${base}/examples/${wft.exampleId}`);
    return Promise.resolve({ ok: false, error: 'This page does not exist.' });
  }
  async function wftCompareRead(base) {
    const [r, crit] = await Promise.all([wftCall('GET', `${base}/compare`), wftCall('GET', `${base}/criteria`)]);
    return r.ok && crit.ok ? { ...r, data: { ...r.data, criteria: crit.data } } : r;
  }
  function wftRenderView(root) {
    if (wft.view === 'checker' && (wft.data || wft.checkerEmpty)) {
      renderChecker(root, wft.data, wftCheckerActions(), { doc, exampleName: (wft.data && wft.data.exampleName) || wft.checkerName || '',
        criterion: wft.checkerCrit || null, empty: wft.checkerEmpty || null, reworded: wft.reworded || null, dateText: wftDate,
        busy: wft.roundId != null && (wft.answering === wft.roundId || wft.rewording === wft.roundId), rewording: wft.roundId != null && wft.rewording === wft.roundId });
      wftPollChecker();
      return;
    }
    if (!wft.data) { renderTestsPage(root, null, wftListActions(), { doc, error: wft.error }); return; }
    if (wft.view === 'trust') { renderTrustReport(root, wft.data, wftTrustActions(), { doc, dateText: wftDate }); return; }
    if (wft.view === 'progress') { renderTestProgress(root, wft.data, wftProgressActions(), { doc, dateText: wftDate, mock: mock() }); return; }
    if (wft.view === 'compare') { renderCompare(root, wft.data, wftCompareActions(), { doc, mock: mock(), checkStopped: wft.checkStopped || null }); return; }
    if (wft.view === 'detail') {
      renderSideBySide(root, wft.data, wftDetailActions(), { doc, tryIndex: wft.tryIndex || 0, renderMarkdown: wftMarkdown,
        patches: wft.patches || (wft.patches = new Map()), picked: wft.picked || {}, dateText: wftDate, mock: mock() });
      return;
    }
    wft.view = 'list';
    void wftRefresh();
  }
  function wftCompareActions() {
    const id = wftWorkflowId();
    const run = wft.data.run;
    const still = () => currentView() === 'workflows' && wftWorkflowId() === id && wft.view === 'compare' && wft.runId === run.id && !wfvEls().tests?.hidden;
    return {
      back: () => wftShow('list', { overview: null }),
      testAgain: () => wftTestVersion({ a: run.a, b: run.b, exampleIds: run.exampleIds }),
      open: (exampleId) => wftShow('detail', { runId: run.id, exampleId, tryIndex: 0, picked: {} }),
      editExample: (exampleId) => void wftOpenExample(exampleId),
      tryMore: async (exampleId) => {
        const ask = await askMoreTries({ run, labels: wft.data.labels, exampleId, confirm: confirmModal,
          exampleName: (wft.data.model.examples.find((x) => x.id === exampleId) || {}).name || 'this example',
          loadPlan: async (q) => { const p = await wftCall('GET', `${wftBase(id)}/plan?${new URLSearchParams(q)}`); return p.ok ? p.data : null; } });
        if (!ask) return;
        const r = await wftCall('POST', `${wftBase(id)}/runs`, { a: run.a, b: run.b, exampleIds: [exampleId], tries: ask.tries,
          reuseA: true, reuseB: true, quickCheck: false, capUsd: ask.capUsd, connectors: run.connectors });
        if (!r.ok) { notify({ tone: 'err', title: failedTitle(r.status, 'More tries did not start', 'More tries may not have started'), detail: r.error }); return; }
        if (still()) wftShow('progress', { runId: r.data.run.id });
      },
      checkCriteria: async () => {
        const r = await wftCall('POST', `${wftBase(id)}/runs/${run.id}/criteria/check`, {});
        if (!r.ok) { notify({ tone: 'err', title: failedTitle(r.status, 'Worca did not start checking', 'The checking may not have started'), detail: r.error }); return; }
        if (still()) { wft.checkStopped = null; await wftRefresh(); wftPollCriteria(id, run.id); }
      },
      stopCheck: async () => {
        const r = await wftCall('POST', `${wftBase(id)}/runs/${run.id}/stop`, { only: 'criteria' });
        if (!r.ok) { notify({ tone: 'err', title: failedTitle(r.status, 'Not stopped', 'It may not have stopped'), detail: r.error }); return; }
        const n = r.data && r.data.run ? r.data.run.checked : null;
        if (still()) { wft.checkStopped = n ? { runId: run.id, done: n.done, of: n.of } : { runId: run.id }; await wftRefresh(); }
      },
      confirmCriterion: (exampleId, c) => wftConfirmCriterion(exampleId, c, { exampleName: c.exampleName }),
      trust: () => wftShow('trust'),
    };
  }
  function wftTrustActions() {
    const open = (exampleId, criterionId, c = {}) => wftConfirmCriterion(exampleId, { id: criterionId, text: c.text || '' }, { exampleName: c.exampleName || null });
    return { fix: open, confirm: open, back: () => wftShow('list', { overview: null }) };
  }
  function wftPollCriteria(id, runId) {
    const still = () => currentView() === 'workflows' && wftWorkflowId() === id && wft.view === 'compare' && wft.runId === runId;
    const tick = async () => {
      if (!still()) return;
      const r = await wftCall('GET', `${wftBase(id)}/runs/${runId}/criteria`);
      if (!still()) return;
      if (r.ok && r.data.checking) { win.setTimeout(tick, 2000); return; }
      void wftRefresh();
    };
    win.setTimeout(tick, 2000);
  }
  async function wftConfirmCriterion(exampleId, criterion, { exampleName = null } = {}) {
    const id = wftWorkflowId();
    if (!id || exampleId == null || !criterion || !criterion.id) return;
    const free = wftFree();
    const r = await wftCall('POST', `${wftBase(id)}/examples/${exampleId}/checker`, { criterionId: criterion.id });
    const from = wft.view === 'checker' ? wft.checkerFrom : ['trust', 'compare'].includes(wft.view) ? { view: wft.view, runId: wft.runId ?? null } : null;
    const keep = { ...WFT_CHECKER_FRESH, exampleId, checkerCrit: { id: criterion.id, text: criterion.text || '' }, checkerName: exampleName || null, checkerFrom: from };
    const show = async (extra) => {
      if (!(free() && await wftLeaveEditor() && free())) return false;
      wftShow('checker', { ...keep, ...extra });
      return true;
    };
    if (r.ok) { if (!await show({ roundId: r.data.round.id })) notify({ tone: 'info', title: 'Check the checker started', detail: criterion.text || '' }); return; }
    if (r.status === 422) {
      const kind = r.error === NO_SOURCE_TEXT ? 'none' : r.error === NO_PASSED_TRY_TEXT ? 'tried' : r.error === TOO_LONG_TEXT ? 'long' : 'limit';
      if (await show({ roundId: null, checkerEmpty: { kind, text: r.error } })) return;
    }
    notify({ tone: r.status === 409 ? 'info' : 'err', title: failedTitle(r.status, 'Check the checker did not start', 'Check the checker may not have started'), detail: r.error });
  }
  let wftCheckerTimer = null;
  function wftPollChecker() {
    if (wftCheckerTimer) { win.clearTimeout(wftCheckerTimer); wftCheckerTimer = null; }
    if (wft.view !== 'checker' || !wft.data || wft.data.round.status !== 'making') return;
    const key = `${wftWorkflowId()}|${wft.roundId}`;
    wftCheckerTimer = win.setTimeout(() => {
      wftCheckerTimer = null;
      if (currentView() === 'workflows' && wft.view === 'checker' && `${wftWorkflowId()}|${wft.roundId}` === key) void wftRefresh();
    }, 2000);
  }
  // Why: Clearer words that come late would show in another round, whose Use button saves them there.
  function wftCheckerActions() {
    const id = wftWorkflowId();
    const { exampleId, roundId } = wft;
    const v = wft.data;
    const base = `${wftBase(id)}/examples/${exampleId}/checker/${roundId}`;
    const still = () => wft.view === 'checker' && wft.roundId === roundId && wft.exampleId === exampleId && wftWorkflowId() === id;
    const crit = { id: v ? v.round.criterionId : wft.checkerCrit && wft.checkerCrit.id, text: v ? v.criterion : wft.checkerCrit && wft.checkerCrit.text };
    const name = (v && v.exampleName) || wft.checkerName || null;
    const toExample = () => { void wftOpenExample(exampleId); };
    const from = wft.checkerFrom;
    const back = from ? () => wftShow(from.view, from.view === 'compare' ? { runId: from.runId } : {}) : toExample;
    const reword = async () => {
      if (wft.rewording === roundId) return;
      wft.rewording = roundId;
      wft.reworded = null;
      wftRender();
      try {
        const r = await wftCall('POST', `${base}/reword`, {}, { asks: true });
        if (!still()) return;
        wft.reworded = r.ok ? { text: String(r.data.text || '') } : { error: r.error, limit: r.status === 422 };
      } finally { if (wft.rewording === roundId) wft.rewording = null; }
      if (still()) wftRender();
    };
    return {
      answer: async (judgementId, right) => {
        if (wft.answering === roundId || wft.rewording === roundId) return;
        wft.answering = roundId;
        if (still()) wftRender();
        let r;
        try { r = await wftCall('POST', `${base}/answers`, { judgementId, right }); } finally { if (wft.answering === roundId) wft.answering = null; }
        if (!r.ok) { notify({ tone: 'err', title: r.error }); if (still()) wftRender(); return; }
        if (!still()) return;
        // Why: An older reply can land last and would show an answered card as open again.
        if (!(wft.data && Number.isInteger(wft.data.left) && r.data.left > wft.data.left)) wft.data = r.data;
        if (right === false) { await reword(); return; }
        wftRender();
      },
      reword,
      keepWords: () => { if (still()) { wft.reworded = null; wftRender(); } },
      useWords: async (text) => {
        const own = `${wftBase(id)}/examples/${exampleId}`;
        const s = await saves.save(own, async () => {
          const ex = await wftCall('GET', own);
          return ex.ok ? wftCall('PUT', own, { criteria: (ex.data.example.criteria || []).map((c) => (c.id === crit.id ? { ...c, text } : c)) }) : ex;
        });
        if (!s.ok) { notify({ tone: 'err', title: s.error }); return; }
        if (still()) await wftConfirmCriterion(exampleId, { id: crit.id, text }, { exampleName: name });
      },
      retry: () => wftConfirmCriterion(exampleId, crit, { exampleName: name }),
      tryOnce: async () => {
        const r = await wftCall('POST', `${wftBase(id)}/examples/${exampleId}/try-once`, {});
        if (!r.ok) { notify({ tone: 'err', title: failedTitle(r.status, 'The test did not start', 'The test may not have started'), detail: r.error }); return; }
        if (wft.view === 'checker' && wftWorkflowId() === id) wftShow('progress', { runId: r.data.run.id });
      },
      pickLiked: () => { void wftOpenExample(exampleId, { liked: true }); },
      back,
      use: back,
      example: toExample,
    };
  }
  function wftMarkdown(text, mount) {
    const out = hdMarkdown.render(text);
    if (out && out.kind === 'md') { mount.classList.add('ask-md'); mount.replaceChildren(out.frag); return; }
    mount.textContent = text;
    if (!hdMarkdown.isReady() && !hdMarkdown.isFailed()) void hdMarkdown.ensure().then((ok) => { if (ok && wft.view === 'detail' && wft.data) wftRender(); });
  }
  function wftDetailActions() {
    const id = wftWorkflowId();
    const s = wft.data;
    const still = () => currentView() === 'workflows' && wftWorkflowId() === id && wft.view === 'detail' && wft.runId === s.run.id
      && wft.exampleId === s.example.id && !wfvEls().tests?.hidden;
    return {
      back: () => (s.run.kind === 'once' ? wftShow('list', { overview: null }) : wftShow('compare', { runId: s.run.id })),
      pick: (k) => { if (!still()) return; wft.tryIndex = k; wftRender(); },
      readWhole: async (tryId, title) => {
        const shown = wft.tryIndex;
        const r = await wftCall('GET', `${wftBase(id)}/runs/${s.run.id}/tries/${tryId}/result`);
        if (!still() || wft.tryIndex !== shown) return;
        if (!r.ok) { notify({ tone: 'err', title: 'Could not read the result', detail: r.error }); return; }
        openWholeResult({ doc, win, title, name: r.data.name, text: r.data.text, renderMarkdown: wftMarkdown });
      },
      loadChanges: async (tryId) => {
        const cache = wft.patches || (wft.patches = new Map());
        if (cache.has(tryId) || wftPatchLoading.has(tryId)) return;
        wftPatchLoading.add(tryId);
        const r = await wftCall('GET', `${wftBase(id)}/runs/${s.run.id}/tries/${tryId}/changes`);
        wftPatchLoading.delete(tryId);
        if (wftWorkflowId() !== id) return;
        cache.set(tryId, r.ok ? String(r.data.patch || '') : null);
        if (r.ok && r.data.cut) wftPatchCut.add(tryId);
        if (still()) wftRender();
      },
      pickFile: (side, path) => { if (!still()) return; wft.picked = { ...(wft.picked || {}), [side]: path }; wftRender(); },
      readChanges: async (tryId, title) => {
        const cache = wft.patches || (wft.patches = new Map());
        let patch = cache.get(tryId);
        if (typeof patch !== 'string') {
          if (patch === null) cache.delete(tryId);
          wftPatchLoading.add(tryId);
          const r = await wftCall('GET', `${wftBase(id)}/runs/${s.run.id}/tries/${tryId}/changes`);
          wftPatchLoading.delete(tryId);
          if (!r.ok) {
            if (wftWorkflowId() === id && !cache.has(tryId)) cache.set(tryId, null);
            notify({ tone: 'err', title: CHANGES_NOT_READ_TITLE, detail: r.error });
            return;
          }
          patch = String(r.data.patch || '');
          if (r.data.cut) wftPatchCut.add(tryId);
          if (wftWorkflowId() === id) cache.set(tryId, patch);
          if (still()) wftRender();
        }
        if (!still()) return;
        // Why: Shown as Markdown, a diff would lose the HTML tags in it: a person must see it as plain text.
        openWholeResult({ doc, win, title, name: wftPatchCut.has(tryId) ? PATCH_CUT_TEXT : null, text: patch || NO_DIFF_TEXT });
      },
      commandOutput: (title, output) => openWholeResult({ doc, win, title, text: output || '' }),
      answer: async (judgementId, agree) => {
        const r = await wftCall('POST', `${wftBase(id)}/judgements/${judgementId}/answer`, { agree });
        if (!r.ok) { notify({ tone: 'err', title: r.error }); return undefined; }
        if (still()) void wftRefresh();
        return r.data;
      },
    };
  }
  // Why: A late answer that changes the page drops what was typed in an example opened meanwhile.
  function wftProgressActions() {
    const id = wftWorkflowId();
    const runId = wft.runId;
    const run = wft.data && wft.data.run;
    const still = () => wftWorkflowId() === id && wft.view === 'progress' && wft.runId === runId;
    return {
      back: () => wftShow('list', { overview: null }),
      stop: async () => {
        const r = await wftCall('POST', `${wftBase(id)}/runs/${runId}/stop`, {});
        if (!r.ok) notify({ tone: 'err', title: failedTitle(r.status, 'Not stopped', 'It may not have stopped'), detail: r.error });
        if (still()) await wftRefresh();
      },
      continue: async (capUsd) => {
        if (Number.isNaN(capUsd)) { notify({ tone: 'err', title: 'The rest did not start', detail: 'Give the cost limit in dollars, such as $15.' }); return; }
        const r = await wftCall('POST', `${wftBase(id)}/runs/${runId}/continue`, capUsd != null ? { capUsd } : {});
        if (!r.ok) { notify({ tone: 'err', title: failedTitle(r.status, 'The rest did not start', 'The rest may not have started'), detail: r.error }); return; }
        if (still()) void wftRefresh();
      },
      open: () => {
        if (run && run.kind === 'once') wftShow('detail', { runId, exampleId: run.exampleIds[0], tryIndex: 0 });
        else wftShow('compare', { runId });
      },
      startNew: async () => {
        if (!(run && run.kind === 'once')) { wftTestVersion({ a: run.a, b: run.b, exampleIds: run.exampleIds, tries: run.tries }); return; }
        const r = await wftCall('POST', `${wftBase(id)}/examples/${run.exampleIds[0]}/try-once`, {});
        if (!r.ok) { notify({ tone: 'err', title: failedTitle(r.status, 'The test did not start', 'The test may not have started'), detail: r.error }); return; }
        if (still()) wftShow('progress', { runId: r.data.run.id });
      },
      editExample: (exampleId) => void wftOpenExample(exampleId),
    };
  }
  function wftChanged(msg) {
    if (msg.finished && msg.title) {
      notify({ tone: msg.status === 'done' ? 'ok' : 'info', title: msg.status === 'done' ? 'Test results are ready' : 'Test stopped', detail: msg.title,
        key: `wft-${msg.testRunId}`, action: { label: 'Open', run: () => wftOpenTest(msg.workflowId, msg.testRunId) } });
    }
    if (currentView() !== 'workflows') return;
    const els = wfvEls();
    if (!els.tests || els.tests.hidden || wftWorkflowId() !== msg.workflowId) return;
    if (wft.view === 'list' || wft.view === 'trust' || (['progress', 'compare', 'detail'].includes(wft.view) && wft.runId === msg.testRunId)) void wftRefresh();
  }
  async function wftOpenTest(workflowId, testRunId) {
    if (currentView() === 'workflows' && wftWorkflowId() === workflowId) {
      if (!await wftLeaveEditor()) return;
      if (wfvEls().tests?.hidden) wfvShowPage('tests');
      wftShow('progress', { runId: testRunId });
      return;
    }
    win.location.hash = `workflows/${workflowId}/tests/run/${testRunId}`;
  }
  function wftRender() {
    const els = wfvEls();
    if (!els.tests) return;
    if (wft.view === 'editor') { wftRenderEditor(els.tests); return; }
    if (wft.view !== 'list') { wftRenderView(els.tests); return; }
    renderTestsPage(els.tests, wft.overview, wftListActions(), { doc, storage: wftStorage(), error: wft.error, dateText: wftDate, mock: mock() });
  }
  // Why: In another view an open dialog belongs to the page there: closing it would drop what was typed.
  function wftShow(view, extra = {}) { if (currentView() === 'workflows') closeTestDialogs(); wftPatchCut.clear(); wftOpenSeq += 1; wft = { ...wft, view, data: null, patches: null, checkStopped: null, openingExample: null, ...extra }; wftSyncHash(); void wftRefresh(); }
  function wftSyncHash() {
    const els = wfvEls();
    const shown = currentView() === 'workflows' && !!(els.tests && !els.tests.hidden) && flagOn('workflowTests');
    const opening = wft.view === 'list' && wft.openingExample != null ? wft.openingExample : null;
    const h = testsAddress({ workflowId: wftWorkflowId(), shown, view: opening != null ? 'editor' : wft.view, runId: wft.runId,
      exampleId: opening != null ? opening : wft.view === 'checker' ? wft.exampleId : wft.example ? wft.example.id : null, roundId: wft.roundId });
    if (win.location.hash === h || (!shown && !/^#workflows\/[A-Za-z0-9_-]+\/tests(\/|$)/.test(win.location.hash))) return;
    // Why: Safari throws when replaceState is called too often; a throw here would stop the page from loading.
    try { win.history.replaceState(null, '', h); } catch {}
  }

  function wftListActions() {
    return {
      newExample: () => void wftOpenExample(null),
      saveWorkflow: () => composer().openSaveDialog(),
      addFromRun: () => wftPickRun(),
      runOnce: () => wftRunOnce(),
      testVersion: () => void wftTestVersion(),
      openExample: (exampleId) => void wftOpenExample(exampleId),
      exampleMenu: (anchor, e) => toggleMenu({ doc, anchor, align: 'end', label: `More for ${e.name}`, items: [
        { label: 'Edit', onSelect: () => void wftOpenExample(e.id) },
        { label: 'Delete', danger: true, onSelect: () => void wftDeleteExample(e) },
      ] }),
      openRun: (runId) => wftShow('progress', { runId }),
      openLatest: (runId) => wftShow('compare', { runId }),
      openTrust: () => wftShow('trust'),
      addPastRuns: async (pipelineIds) => {
        const id = wftWorkflowId();
        if (!id) return { ok: false };
        const free = wftFree();
        const r = await wftCall('POST', `${wftBase(id)}/examples/from-runs`, { pipelineIds });
        if (!r.ok) { notify({ tone: 'err', title: failedTitle(r.status, 'Examples not added', 'The examples may not have been added'), detail: r.error }); return { ok: false }; }
        const n = r.data.examples.length;
        notify({ tone: 'ok', title: n === 1 ? 'Added 1 example' : `Added ${n} examples`, detail: 'Open each to say what a good result needs.' });
        if (r.data.skipped.length) notify({ tone: 'info', title: 'Some files were left out', detail: `${r.data.skipped.join(', ')}: larger than 5 MB, or more than 8 files.` });
        if (free()) wftShow('list', { overview: null }); else void wftRefresh();
        return { ok: true };
      },
    };
  }
  const wftRunOnce = () => { const id = wftWorkflowId(); if (id) openNewPipeline({ workflowId: id, pinWorkflow: true }); };
  function wftPickRun() {
    const o = wft.overview;
    const id = wftWorkflowId();
    if (!o || !id) return;
    const live = () => currentView() === 'workflows' && wftWorkflowId() === id && wft.view === 'list' && !wfvEls().tests?.hidden;
    openPickRunDialog({ doc, win, workflowName: o.name, runs: o.pastRuns || [], dateText: wftDate, needsProject: !!o.needsProject,
      onPick: (pid) => void wftAddFromRun(pid, { live }), onRunOnce: wftRunOnce, onWrite: () => void wftOpenExample(null) });
  }
  async function wftAddFromRun(pipelineId, { live = () => true } = {}) {
    const typed = typedSince(doc);
    const r = await wftCall('GET', `/api/workflow-tests/past-run/${encodeURIComponent(pipelineId)}`);
    if (!live()) return;
    if (!r.ok) { notify({ tone: 'err', title: 'Could not read the run', detail: r.error }); return; }
    const past = r.data;
    if (!past.testable) { notify({ tone: 'err', title: 'This run cannot become a test example', detail: past.reasonText || '' }); return; }
    if (typed()) return;
    const onSuggest = async (note) => {
      const s = await wftCall('POST', '/api/workflow-tests/suggest-criteria', { workflowId: past.workflowId, pipelineId: past.pipelineId, note }, { asks: true });
      return s.ok ? { suggestions: Array.isArray(s.data.suggestions) ? s.data.suggestions : [] } : { error: s.error };
    };
    openFromRunDialog({ doc, win, past, dateText: wftDate, onSuggest, onSubmit: async (body) => {
      const { hash } = win.location;
      const here = wftHere();
      const s = await wftCall('POST', `${wftBase(past.workflowId)}/examples/from-run`, { pipelineId: past.pipelineId, ...body });
      const moved = !here() || win.location.hash !== hash;
      if (!s.ok) { if (moved) notify({ tone: 'err', title: failedTitle(s.status, 'Test example not added', 'The test example may not have been added'), detail: s.error }); return s; }
      if (s.data.skipped.length) notify({ tone: 'info', title: 'Some files were left out', detail: `${s.data.skipped.join(', ')}: larger than 5 MB, or more than 8 files.` });
      if (moved) {
        notify({ tone: 'ok', title: 'Test example added', detail: s.data.example.name || '' });
        void wftRefresh();
      } else if (currentView() === 'workflows' && wftWorkflowId() === past.workflowId) {
        if (wfvEls().tests?.hidden) wfvShowPage('tests');
        void wftOpenExample(s.data.example.id);
      } else win.location.hash = `workflows/${past.workflowId}/tests/${s.data.example.id}`;
      return { ok: true };
    } });
  }
  function wftRunMenuItems(record, data) {
    const st = data && data.state;
    const tpl = st && st.stepper && st.stepper.template;
    const noProject = !!st && !!record && isNoProjectRun({ ...record, state: st });
    const projectRun = !!st && !!record && !noProject && record.target !== 'workspace' && st.target !== 'workspace' && isGitRun({ ...record, state: st });
    const ok = !!record && canUseAsExample({ flag: flagOn('workflowTests'), noProject, projectRun,
      status: st && st.status, templateId: tpl && tpl.id, reserved: !!(tpl && tpl.id && isReservedWorkflowId(tpl.id)) });
    if (!ok) return [];
    const pid = record.id;
    return [{ label: 'Use as test example', onSelect: () => void wftAddFromRun(pid, { live: () => deps.runPageShows(pid) }) }];
  }
  async function wftTestVersion({ a, b, exampleIds = null, tries = null } = {}) {
    const id = wftWorkflowId();
    if (!id) return;
    const here = wftHere();
    const typed = typedSince(doc);
    const live = () => currentView() === 'workflows' && here() && !wfvEls().tests?.hidden;
    const fresh = await wftCall('GET', wftBase(id));
    const o = fresh.ok ? fresh.data : (wft.workflowId === id ? wft.overview : null);
    const vr = o ? await gvApi.versionsRead(id) : null;
    const versions = vr && vr.ok ? vr.overview : null;
    if (!live()) return;
    if (!o) { notify({ tone: 'err', title: 'Could not open Test a version', detail: fresh.error }); return; }
    if (!versions) { notify({ tone: 'err', title: 'Could not open Test a version', detail: wftSentence(vr && vr.error) }); return; }
    if (typed()) return;
    const nos = versions.versions.map((v) => v.versionNo).sort((x, y) => x - y);
    const options = [...nos.map((no) => ({ use: no, label: wftUseLabel(no, o.ctx, 'select') })), { use: 'draft', label: wftUseLabel('draft', o.ctx, 'select'), sameAs: o.draftSameAs ?? null }];
    const picks = defaultPicks({ nos, liveNo: o.ctx.liveVersionNo, sameAs: o.draftSameAs ?? null }); openTestVersionDialog({ doc, win, options, a: a !== undefined ? a : picks.a, b: b !== undefined ? b : picks.b,
      examples: o.examples.map((e) => ({ id: e.id, name: e.name, tries: e.tries, ready: e.ready !== false, reason: e.reason || null, projectName: e.project ? e.project.name : null })),
      exampleIds, tries, dateText: wftDate,
      loadPlan: async (q) => { const r = await wftCall('GET', `${wftBase(id)}/plan?${new URLSearchParams(q).toString()}`); return r.ok ? r.data : null; },
      onStart: async (body) => {
        const r = await wftCall('POST', `${wftBase(id)}/runs`, body);
        if (!r.ok) return r;
        if (live()) wftShow('progress', { runId: r.data.run.id });
        return { ok: true };
      } });
  }

  let wftEditorSeq = 0;
  const wftPatchLoading = new Set();
  const wftPatchCut = new Set();
  // Why: Every page change must raise this, or an example still opening takes over the page that came.
  let wftOpenSeq = 0;
  const wftEditorLive = (s) => wft.view === 'editor' && wft.editorToken === s.token && wftWorkflowId() === s.workflowId;
  let wftEditorHandle = null;
  const wftEditorChanged = () => wft.view === 'editor' && wft.workflowId === wftWorkflowId() && !!wftEditorHandle && !wfvEls().tests?.hidden && wftEditorHandle.changed();
  async function wftLeaveEditor() {
    if (!wftEditorChanged()) return true;
    if (currentView() !== 'workflows') return false;
    return !!(await confirmModal({ title: 'Discard your changes to this example?', confirmLabel: 'Discard', danger: true,
      message: 'You changed this example and did not save it. Leaving now drops those changes.' }));
  }
  async function wftGuardOpen(id) {
    if (id && id === wftWorkflowId()) return true;
    if (await wftLeaveEditor()) return true;
    wftSyncHash();
    return false;
  }
  win.addEventListener?.('beforeunload', (e) => { if (wftEditorChanged()) { e.preventDefault(); e.returnValue = ''; } });
  win.addEventListener?.('hashchange', () => {
    closeTestDialogs();
    const id = wftWorkflowId();
    if (!id || currentView() !== 'workflows' || wfvEls().tests?.hidden !== false) return;
    if (!new RegExp(`^#workflows(/${id})?/?$`).test(win.location.hash)) return;
    void wftLeaveEditor().then((go) => { if (go) wfvShowPage('canvas'); else wftSyncHash(); });
  });
  function wftRenderEditor(root) {
    const session = { workflowId: wftWorkflowId(), exampleId: wft.example && wft.example.id ? wft.example.id : null, token: ++wftEditorSeq };
    wft.editorToken = session.token;
    const o = wft.overview;
    const row = o && wft.example && wft.example.id ? o.examples.find((e) => e.id === wft.example.id) : null;
    const openLiked = !!wft.openLiked;
    wft.openLiked = false;
    wftEditorHandle = renderExampleEditor(root, wft.example, wftEditorActions(session), { doc, win, scripts: wft.scripts, perTryUsd: wft.perTryUsd, openLiked,
      draftLabel: o ? wftUseLabel('draft', o.ctx) : 'your draft', testRunning: !!(o && o.running), runningExampleIds: o && o.running ? o.running.exampleIds || [] : [], confirm: confirmModal,
      projects: wft.projects || null, needsProject: !!(o && o.needsProject), workflowName: o ? o.name : '',
      projectView: row ? row.project : null, dateText: wftDate,
      judgeModels: wft.judgeModels, criteriaTrust: wft.criteriaTrust || {},
      onConfirmCriterion: (c) => wftConfirmCriterion(session.exampleId, c, { exampleName: wft.example && wft.example.name }),
      likedTries: (row && row.likedTries ? row.likedTries : []).map((t) => ({ id: t.id, label: [t.use, `try ${t.tryNo}`, t.at ? wftDate(t.at) : null, t.status].filter(Boolean).join(' · ') })) });
  }
  async function wftOpenExample(exampleId, { liked = false } = {}) {
    const id = wftWorkflowId();
    if (!id) return;
    const seq = ++wftOpenSeq;
    const stale = () => seq !== wftOpenSeq || wftWorkflowId() !== id;
    if (exampleId != null) {
      wft = { ...wft, openingExample: exampleId };
      wftSyncHash();
      const els = wfvEls();
      if (els.tests && wft.view === 'list') renderTestsPage(els.tests, null, wftListActions(), { doc, loading: true });
    }
    const opened = () => { if (seq === wftOpenSeq && wft.openingExample != null) wft = { ...wft, openingExample: null }; };
    if (exampleId != null) await saves.settled(`${wftBase(id)}/examples/${exampleId}`);
    const [r, scripts, pj, plan, o, jm, ct] = await Promise.all([
      exampleId != null ? wftCall('GET', `${wftBase(id)}/examples/${exampleId}`) : null,
      Promise.resolve().then(() => gvApi.scripts()).then((list) => list.filter((s) => s && s.placeable !== false)).catch(() => null),
      wftCall('GET', '/api/workflow-tests/projects'),
      wftCall('GET', `${wftBase(id)}/plan?b=draft&tries=1`),
      wftCall('GET', wftBase(id)),
      wftCall('GET', `${wftBase(id)}/judge-models`),
      exampleId != null ? wftCall('GET', `${wftBase(id)}/examples/${exampleId}/criteria`) : null,
    ]);
    opened();
    if (stale()) return;
    let example = { ...BLANK_EXAMPLE, basics: { ...BLANK_EXAMPLE.basics } };
    if (exampleId != null) {
      if (!r.ok) { wftSyncHash(); wftRender(); notify({ tone: 'err', title: 'Could not open the example', detail: r.error }); return; }
      example = r.data.example;
    }
    wft = { ...wft, workflowId: id, view: 'editor', example, scripts, ...(o.ok ? { overview: o.data } : {}),
      judgeModels: jm.ok ? jm.data : { models: [], suggested: null }, criteriaTrust: ct && ct.ok ? ct.data.trust : {},
      perTryUsd: plan.ok && plan.data.b ? plan.data.b.perTryUsd : null, projects: pj.ok ? pj.data.projects : null, openLiked: liked };
    wftSyncHash();
    wftRender();
  }
  async function wftSaveExample(session, value) {
    const base = wftBase(session.workflowId);
    const own = `${base}/examples/${session.exampleId}`;
    const r = session.exampleId ? await saves.save(own, () => wftCall('PUT', own, value)) : await wftCall('POST', `${base}/examples`, value);
    if (!r.ok) {
      const error = r.status === 404 && session.exampleId ? DELETED_MEANWHILE : r.error;
      if (!wftEditorLive(session)) notify({ tone: 'err', title: failedTitle(r.status), detail: error });
      return { ...r, error };
    }
    session.exampleId = r.data.example.id;
    if (wftEditorLive(session)) wft.example = r.data.example;
    return { ok: true, example: r.data.example };
  }
  function wftEditorActions(session) {
    const base = wftBase(session.workflowId);
    // Why: An upload can end once another example is open: its example must not take the place of that one.
    const keep = (example) => { if (wftEditorLive(session)) wft.example = example; };
    const after = (value) => {
      const sent = JSON.stringify(value);
      const typed = typedSince(doc);
      const seq = wftOpenSeq;
      return () => {
        if (!wftEditorLive(session) || seq !== wftOpenSeq) return null;
        if (!typed() && JSON.stringify(wftEditorHandle.value()) === sent) return 'go';
        wftSyncHash();
        return 'stay';
      };
    };
    return {
      back: async () => { if (wftEditorLive(session) && await wftLeaveEditor() && wftEditorLive(session)) wftShow('list', { overview: null }); },
      branches: (key) => wftCall('GET', `/api/workflow-tests/projects/${encodeURIComponent(key)}/branches`),
      startLatest: async () => {
        if (!session.exampleId) return { ok: false, error: SAVE_FIRST_TEXT };
        const r = await wftCall('POST', `${base}/examples/${session.exampleId}/project/latest`, {});
        if (!r.ok) return r;
        keep(r.data.example);
        return { ok: true, example: r.data.example };
      },
      asSave: (work) => saves.save(`${base}/examples/${session.exampleId}`, work),
      saveQuiet: (value) => wftSaveExample(session, value),
      save: async (value) => {
        const next = after(value);
        const r = await wftSaveExample(session, value);
        if (r.ok) { notify({ tone: 'ok', title: 'Example saved' }); if (next() === 'go') wftShow('list', { overview: null }); }
        return r;
      },
      tryOnce: async (value) => {
        const next = after(value);
        const s = await wftSaveExample(session, value);
        if (!s.ok) return s;
        const r = await wftCall('POST', `${base}/examples/${session.exampleId}/try-once`, {});
        if (!r.ok) return r;
        const to = next();
        if (to === 'go') wftShow('progress', { runId: r.data.run.id });
        else if (to === 'stay') notify({ tone: 'info', title: 'Your draft is being tried' });
        return { ok: true, example: s.example };
      },
      addFiles: async (files, value) => {
        const big = files.find((f) => Number(f.size) > EXAMPLE_FILE_MAX_BYTES);
        if (big) return { ok: false, error: `The file ${big.name} is larger than 5 MB.` };
        let example = null;
        if (!session.exampleId) {
          const s = await wftSaveExample(session, value);
          if (!s.ok) return s;
          example = s.example;
        }
        for (const f of files) {
          const dataBase64 = bytesToBase64(new Uint8Array(await f.arrayBuffer()));
          const r = await wftCall('POST', `${base}/examples/${session.exampleId}/files`, { name: f.name, dataBase64 });
          if (!r.ok) return { ...r, ...(example ? { example } : {}) };
          example = r.data.example;
          keep(example);
        }
        return { ok: true, example };
      },
      stopTest: () => { const t = wft.overview && wft.overview.running; return t ? wftCall('POST', `${base}/runs/${t.runId}/stop`, {}) : Promise.resolve({ ok: true }); },
      removeFile: async (name) => {
        const r = await wftCall('DELETE', `${base}/examples/${session.exampleId}/files/${encodeURIComponent(name)}`);
        if (!r.ok) return r;
        keep(r.data.example);
        return { ok: true, example: r.data.example };
      },
      putLiked: async ({ file = null, tryId = null } = {}) => {
        if (!session.exampleId) return { ok: false, error: SAVE_FIRST_TEXT };
        const body = file ? { name: file.name, dataBase64: bytesToBase64(new Uint8Array(await file.arrayBuffer())) } : { tryId };
        const r = await wftCall('PUT', `${base}/examples/${session.exampleId}/liked`, body);
        if (!r.ok) return r;
        keep(r.data.example);
        return { ok: true, example: r.data.example };
      },
      removeLiked: async () => {
        const r = await wftCall('DELETE', `${base}/examples/${session.exampleId}/liked`);
        if (!r.ok) { notify({ tone: 'err', title: failedTitle(r.status, 'Not removed', 'It may not have been removed'), detail: r.error }); return r; }
        keep(r.data.example);
        return { ok: true, example: r.data.example };
      },
    };
  }

  async function wftDeleteExample(e) {
    const id = wftWorkflowId();
    if (!id) return;
    const ok = await confirmModal({ title: `Delete "${e.name}"?`, confirmLabel: 'Delete', danger: true,
      message: 'Its request, files, answers and checks are removed. The tries already made stay in the tests they belong to.' });
    if (!ok) return;
    const free = wftFree();
    const r = await wftCall('DELETE', `${wftBase(id)}/examples/${e.id}`);
    if (!r.ok) { notify({ tone: 'err', title: failedTitle(r.status, 'Not deleted', 'It may not have been deleted'), detail: r.error }); return; }
    if (free()) wftShow('list', { overview: null }); else void wftRefresh();
  }

  function enterList() {
    closeTestDialogs();
    wftOpenSeq += 1;
    wft = { ...wft, view: 'list', openingExample: null };
    wftSyncHash();
    void wftRefresh();
  }
  async function route(head, sub, opened) {
    const m = TESTS_ROUTE_RE.exec(sub);
    if (!opened || !m || !flagOn('workflowTests') || composer().template().id !== head) return;
    if ((wftEditorChanged() && Number(m[1]) === wft.example.id) || !await wftLeaveEditor()) { wftSyncHash(); return; }
    wfvShowPage('tests');
    if (m[1]) void wftOpenExample(Number(m[1]));
    else if (m[2]) wftShow('progress', { runId: Number(m[2]) });
    else if (m[3]) wftShow('checker', { exampleId: Number(m[3]), roundId: Number(m[4]), ...WFT_CHECKER_FRESH });
    else if (m[5]) wftShow('trust');
  }
  return { refresh: wftRefresh, syncHash: wftSyncHash, enterList, changed: wftChanged, runMenuItems: wftRunMenuItems, route, guardLeave: wftLeaveEditor, guardOpen: wftGuardOpen, editorChanged: wftEditorChanged };
}
