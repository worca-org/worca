import { requireFlag, flagEnabled } from '../flags.mjs';
import { loadScriptRegistry } from '../script-registry.mjs';
import * as store from './store.mjs';
import * as service from './service.mjs';
import { createTestRunner } from './runner.mjs';
import { checkingOf, criteriaPlanOf, likedFromPipeline } from './criteria-read.mjs';
import { findPipelineRowById } from '../runs/run-rows.mjs';
import { mainResult, readTryOutcome, checkTry } from './result.mjs';
import { normaliseCriteria } from '../../shared/workflow-tests/criteria.mjs';
import { createCriteriaJudge } from './criteria-runner.mjs';
import { useFingerprint } from './uses.mjs';
import { dirBytes, freeDiskBytes } from './project-copy.mjs';
import { listProjects } from '../projects.mjs';
import { beforeRun, readBefore } from './before-run.mjs';
import { statusWith, num, handleWith, routeOn, wid, by, exampleOf as example } from './route-helpers.mjs';

const STATUS = statusWith({ NO_DISK: 422 });
const W = '/api/workflows/:id/tests';
export const WORKFLOW_TEST_ROUTES = Object.freeze([
  ['GET', W], ['POST', `${W}/examples`], ['POST', `${W}/examples/from-run`], ['POST', `${W}/examples/from-runs`],
  ['GET', `${W}/examples/:ex`], ['PUT', `${W}/examples/:ex`], ['DELETE', `${W}/examples/:ex`],
  ['POST', `${W}/examples/:ex/files`], ['DELETE', `${W}/examples/:ex/files/:name`], ['POST', `${W}/examples/:ex/try-once`],
  ['GET', `${W}/plan`], ['POST', `${W}/runs`], ['GET', `${W}/runs/:run`], ['POST', `${W}/runs/:run/stop`],
  ['POST', `${W}/runs/:run/continue`], ['GET', `${W}/runs/:run/compare`], ['GET', `${W}/runs/:run/examples/:ex`],
  ['GET', `${W}/runs/:run/tries/:try/result`], ['GET', '/api/workflow-tests/past-run/:pipelineId'],
  ['GET', '/api/workflow-tests/projects'], ['GET', '/api/workflow-tests/projects/:key/branches'],
  ['POST', `${W}/examples/:ex/project/latest`], ['GET', `${W}/runs/:run/tries/:try/changes`],
].map(([method, path]) => Object.freeze({ method, path })));

const usdOf = (v) => (v === undefined || v === null || v === '' ? null : Number(v));

export function registerWorkflowTestRoutes(app, { broadcast = () => {}, deps = {} } = {}) {
  const gate = requireFlag('workflowTests');
  const scriptName = (key) => { try { return (loadScriptRegistry()[key] || {}).displayName || key; } catch { return key; } };
  const criteriaJudge = deps.criteriaJudge || createCriteriaJudge();
  const runner = createTestRunner({
    ...deps,
    judgeCriteria: (example, t, o) => criteriaJudge.judgeTry(example, t, o),
    judgeMissing: (run, o) => criteriaJudge.judgeMissing(run, o),
    leaveUnchecked: (run, o) => criteriaJudge.leaveUnchecked(run, o),
    outcomeOf: (pipelineId, o) => readTryOutcome(pipelineId, o),
    judge: (example, outcome, o = {}) => checkTry(example, outcome, { scriptName, onCommand: o.onCommand, beforeOf: o.beforeOf }),
    beforeRun: deps.beforeRun || ((spec, o) => beforeRun(spec, o)),
    beforeKept: deps.beforeKept || (deps.beforeRun ? null : (spec) => readBefore(spec)),
    fingerprintOf: (workflowId, use) => useFingerprint(workflowId, use),
    listProjects: () => listProjects(),
    targetOf: (workflowId, use, example, o = {}) => service.targetFor(workflowId, use, example, { projects: o.projects || null }),
    diskCheck: deps.diskCheck || (({ examples, tries, uses, counts = null, projects = null }) =>
      service.diskPlanOf(examples, { tries, sides: uses.length, counts, projects })),
    prepareProject: (example) => service.prepareProject(example),
    cleanupTry: (outcome) => service.cleanupTry(outcome),
    measureDisk: (dir) => dirBytes(dir),
    freeDisk: () => freeDiskBytes(),
    notify: (frame) => {
      if (!flagEnabled('workflowTests')) return;
      broadcast(frame.finished ? { ...frame, title: service.finishedText(frame.workflowId, frame.testRunId) } : frame);
    },
  });
  // Why: No recovery here: this runs at every import of the server and would stop another server's tests.

  const route = routeOn(app, gate, handleWith(STATUS));
  const knownWorkflow = (req) => { service.workflowRowOf(wid(req)); };

  route('GET', W, async (req, res) => res.json({ ...(await service.testsOverview(wid(req))), trust: checkingOf(wid(req)), checking: runner.criteriaCheckingOf(wid(req)) }));
  route('POST', `${W}/examples`, async (req, res) => {
    service.workflowRowOf(wid(req));
    res.status(201).json({ example: await service.saveExample(wid(req), null, req.body || {}, { by: by(req) }) });
  });
  route('POST', `${W}/examples/from-run`, async (req, res) => {
    service.workflowRowOf(wid(req));
    const b = req.body || {};
    let main = null;
    if (b.liked === true) {
      if ((await service.pastRunSummary(String(b.pipelineId || ''))).workflowId !== wid(req)) throw store.testError('this run is of another workflow', 'BAD_REQUEST');
      main = await mainResult(String(b.pipelineId || ''));
      if (typeof main.text !== 'string' || !main.text.trim()) throw store.testError('this run left no result to keep', 'BAD_REQUEST');
    }
    const crit = b.criteria === undefined ? { criteria: [] } : normaliseCriteria(b.criteria, () => 'k_0');
    if (crit.error) throw store.testError(crit.error, 'BAD_REQUEST');
    const out = await service.exampleFromRun(wid(req), { pipelineId: String(b.pipelineId || ''), name: b.name,
      keepRequest: b.keepRequest !== false, keepAnswers: b.keepAnswers !== false, verdict: b.verdict ?? null,
      note: typeof b.note === 'string' ? b.note : null, setupCmd: typeof b.setupCmd === 'string' ? b.setupCmd : null,
      criteria: crit.criteria.map(({ text }) => ({ text })) }, { by: by(req) });
    if (b.liked === true && out.example) {
      const pid = out.example.from.pipelineId;
      await likedFromPipeline(out.example, pid, { readMain: async () => main, at: (findPipelineRowById(pid) || {}).started_at });
      out.example = store.readExample(wid(req), out.example.id);
    }
    res.status(201).json(out);
  });
  route('POST', `${W}/examples/from-runs`, async (req, res) => {
    service.workflowRowOf(wid(req));
    const ids = Array.isArray(req.body && req.body.pipelineIds) ? req.body.pipelineIds.map(String).slice(0, 20) : [];
    if (!ids.length) throw store.testError('pick at least one run', 'BAD_REQUEST');
    res.status(201).json(await service.examplesFromRuns(wid(req), ids, { by: by(req) }));
  });
  route('GET', `${W}/examples/:ex`, async (req, res) => res.json({ example: example(req) }));
  route('PUT', `${W}/examples/:ex`, async (req, res) => {
    service.workflowRowOf(wid(req));
    res.json({ example: await service.saveExample(wid(req), num(req.params.ex, 'example'), req.body || {}) });
  });
  route('DELETE', `${W}/examples/:ex`, async (req, res) => {
    service.workflowRowOf(wid(req));
    const id = num(req.params.ex, 'example');
    store.deleteExample(wid(req), id, { checking: runner.criteriaCheckCovers(wid(req), id) });
    res.json({ ok: true });
  });
  route('POST', `${W}/examples/:ex/files`, async (req, res) => {
    service.workflowRowOf(wid(req));
    const b = req.body || {};
    if (typeof b.dataBase64 !== 'string' || !b.dataBase64) throw store.testError('the file is empty', 'BAD_REQUEST');
    res.json({ example: store.putExampleFile(wid(req), num(req.params.ex, 'example'), { name: b.name, data: Buffer.from(b.dataBase64, 'base64') }) });
  });
  route('DELETE', `${W}/examples/:ex/files/:name`, async (req, res) => {
    service.workflowRowOf(wid(req));
    res.json({ example: store.deleteExampleFile(wid(req), num(req.params.ex, 'example'), String(req.params.name)) });
  });
  route('POST', `${W}/examples/:ex/try-once`, async (req, res) => {
    knownWorkflow(req);
    const ex = example(req);
    let run;
    try {
      run = await runner.start({ workflowId: wid(req), kind: 'once', b: 'draft', exampleIds: [ex.id], tries: 1, reuseB: false,
        connectors: 'pretend', by: by(req) });
    } catch (e) {
      if (!e || e.code !== 'NO_DISK') throw e;
      res.status(422).json({ error: e.message, code: 'NO_DISK', disk: e.disk || null });
      return;
    }
    res.status(201).json({ run });
  });
  route('GET', `${W}/plan`, async (req, res) => {
    const q = req.query || {};
    const ids = String(q.examples || '').split(',').filter(Boolean).map((x) => num(x, 'example'));
    const tries = q.tries ? num(q.tries, 'tries') : 3;
    if (tries > store.MAX_TRIES) throw store.testError(`tries must be 1 to ${store.MAX_TRIES}`, 'BAD_REQUEST');
    const plan = await service.testPlan(wid(req), { a: q.a ? store.parseUse(String(q.a)) : null, b: store.parseUse(String(q.b || 'draft')) || 'draft',
      exampleIds: ids, tries, connectors: q.connectors === 'real' ? 'real' : 'pretend' },
    { mock: !!(deps.mockMode && deps.mockMode()), connectorsPreview: deps.connectorsPreview || null });
    res.json({ ...plan, criteria: criteriaPlanOf(wid(req), ids, { hasA: !!q.a, mock: !!(deps.mockMode && deps.mockMode()) }) });
  });
  route('POST', `${W}/runs`, async (req, res) => {
    knownWorkflow(req);
    const b = req.body || {};
    const a = store.parseUse(b.a);
    const bb = store.parseUse(b.b);
    if (!a || !bb) throw store.testError('pick the two versions to compare', 'BAD_REQUEST');
    res.status(201).json({ run: await runner.start({ workflowId: wid(req), kind: 'compare', a, b: bb,
      exampleIds: Array.isArray(b.exampleIds) ? b.exampleIds.map((x) => num(x, 'example')) : [], tries: Number(b.tries), reuseA: b.reuseA !== false, reuseB: b.reuseB === true,
      quickCheck: b.quickCheck === true, capUsd: usdOf(b.capUsd), connectors: b.connectors === undefined ? 'pretend' : b.connectors, by: by(req) }) });
  });
  route('GET', `${W}/runs/:run`, async (req, res) => {
    await service.warmTestLabel(wid(req), num(req.params.run, 'test'));
    const p = service.progressOf(wid(req), num(req.params.run, 'test'), { costOf: runner.costOf, phaseOf: runner.phaseOf,
      beforeNowOf: runner.beforeNowOf, stoppingOf: runner.stoppingOf });
    if (p.project) p.project.disk = await service.progressDisk(wid(req), p.run, { diskOf: runner.diskOf });
    const st = p.project && p.project.phases && p.project.phases.start;
    if (st) st.subject = await service.subjectOfStart(st);
    if (p.project && p.project.setupStop) p.project.setupStop.edited = await service.progressEdited(wid(req), p.run);
    res.json({ ...p, criteriaPhase: runner.criteriaProgressOf ? runner.criteriaProgressOf(p.run.id) : null });
  });
  route('POST', `${W}/runs/:run/stop`, async (req, res) => {
    const run = service.runOf(wid(req), num(req.params.run, 'test'));
    res.json({ run: await runner.stop(run.id, { only: req.body && req.body.only === 'criteria' ? 'criteria' : null }) });
  });
  route('POST', `${W}/runs/:run/continue`, async (req, res) => {
    knownWorkflow(req);
    const run = service.runOf(wid(req), num(req.params.run, 'test'));
    res.json({ run: await runner.continueRun(run.id, { capUsd: usdOf(req.body && req.body.capUsd) }) });
  });
  route('GET', `${W}/runs/:run/compare`, async (req, res) => res.json(await service.compareOf(wid(req), num(req.params.run, 'test'))));
  route('GET', `${W}/runs/:run/examples/:ex`, async (req, res) => {
    const ex = example(req);
    const forgeFor = ex.project ? (names) => service.forgeNamer(ex.project.key, names) : null;
    res.json(await service.sideBySide(wid(req), num(req.params.run, 'test'), ex.id, { forgeFor, by: by(req) }));
  });
  route('GET', `${W}/runs/:run/tries/:try/result`, async (req, res) =>
    res.json(await service.tryResult(wid(req), num(req.params.run, 'test'), num(req.params.try, 'try'))));
  route('GET', '/api/workflow-tests/past-run/:pipelineId', async (req, res) => res.json(await service.pastRunSummary(String(req.params.pipelineId || ''))));
  route('GET', '/api/workflow-tests/projects', async (_req, res) => res.json(await service.projectsForTests()));
  route('GET', '/api/workflow-tests/projects/:key/branches', async (req, res) => res.json(await service.projectBranches(String(req.params.key || ''))));
  route('POST', `${W}/examples/:ex/project/latest`, async (req, res) => {
    service.workflowRowOf(wid(req));
    res.json({ example: await service.startFromLatest(wid(req), num(req.params.ex, 'example')) });
  });
  route('GET', `${W}/runs/:run/tries/:try/changes`, async (req, res) =>
    res.json(await service.tryChanges(wid(req), num(req.params.run, 'test'), num(req.params.try, 'try'))));
  return { runner, criteriaJudge };
}
