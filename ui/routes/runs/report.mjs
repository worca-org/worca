import { isTestPipeline } from '../../../src/core/runs/run-rows.mjs';
import { readPipelineForResume } from '../../../src/core/runs/run-ownership.mjs';
import { createIssue } from '../../../src/core/git-info.mjs';
import {
  buildIssueUrl, buildRunReport, issueTitle, renderIssueBodyFull, reportFilename, repoSlugFromBugsUrl,
} from '../../../src/core/run-report.mjs';
import { retryWriteback } from '../../../src/core/sources.mjs';
import { REPORT_REASON_IDS } from '../../../src/shared/report-reasons.mjs';
import { TRY_NEVER_SHIPS_TEXT } from '../../../src/shared/workflow-tests/project-text.mjs';
import { badRequest } from '../http.mjs';

export function register(app, ctx) {
const BUGS_SLUG = repoSlugFromBugsUrl(ctx.APP_INFO.bugsUrl);

app.post('/api/pipelines/:id/report-result', async (req, res) => {
  if (!readPipelineForResume(req.params.id)) {
    return res.status(404).json({ error: 'pipeline not found' });
  }
  res.json(await retryWriteback(req.params.id));
});

async function reportPayloadOr(res, req) {
  const body = req.body || {};
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!REPORT_REASON_IDS.includes(reason)) {
    badRequest(res, `reason must be one of: ${REPORT_REASON_IDS.join(', ')}`);
    return null;
  }
  const payload = await buildRunReport(req.params.id, {
    reason,
    expectation: typeof body.expectation === 'string' ? body.expectation : '',
    include: body.include,
  });
  if (!payload) {
    res.status(404).json({ error: 'pipeline not found' });
    return null;
  }
  return payload;
}

function prefilledIssue(payload) {
  return { ...buildIssueUrl(payload, { bugsUrl: ctx.APP_INFO.bugsUrl }), filename: reportFilename(payload) };
}

app.post('/api/pipelines/:id/report', async (req, res) => {
  const payload = await reportPayloadOr(res, req);
  if (!payload) return;
  res.json({ payload, issue: prefilledIssue(payload) });
});

// Why: Never take the report from the request: only the one built here
// leaves out what the person did not agree to share.
app.post('/api/pipelines/:id/report-issue', async (req, res) => {
  if (isTestPipeline(String(req.params.id || ''))) return res.status(409).json({ error: TRY_NEVER_SHIPS_TEXT });
  const payload = await reportPayloadOr(res, req);
  if (!payload) return;
  const filed = await createIssue({
    repo: BUGS_SLUG,
    title: issueTitle(payload),
    body: renderIssueBodyFull(payload),
  });
  if (filed.ok) return res.json({ ok: true, url: filed.url, labeled: filed.labeled });
  res.json({ ok: false, kind: filed.kind, error: filed.error, issue: prefilledIssue(payload) });
});
}
