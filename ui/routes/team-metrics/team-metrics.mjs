import { effectiveHumanRateUsd } from '../../../src/core/human-rate.mjs';
import { MAX_LOOKUPS as TM_MAX_PR_LOOKUPS, listPrEvents, resolveRunPrs } from '../../../src/core/metrics/prs.mjs';
import { aggregate, isGroupBy, listScopes, parseScopeParam, readScope, resolveRange, scopeSources } from '../../../src/core/metrics/read.mjs';
import { personKey, sharedPersonKey } from '../../../src/core/metrics/record.mjs';
import { labelSharedActors, sharedActorNames } from '../../../src/core/metrics/shared-actors.mjs';
import { discoverAll, flushAll, flushProject, flushSlug, gitUserEmail, gitUserName, scheduleFlush, slugDirName } from '../../../src/core/metrics/sync.mjs';
import { joinPeople } from '../../../src/shared/team-metrics/people.mjs';
import { isSharedIdentity, resolveIdentity } from '../../../src/core/identity.mjs';
import { listProjects } from '../../../src/core/projects.mjs';
import { parseTag } from '../../../src/shared/run-tags.mjs';
import { badRequest } from '../http.mjs';

async function viewerOf(req, projectDir) {
  const who = resolveIdentity(req);
  if (isSharedIdentity(who.source)) return { names: [who.name], actorKey: sharedPersonKey(who.name) };
  const names = [];
  if (who.source === 'operator') names.push(who.name);
  let gitName = null;
  let gitEmail = null;
  if (projectDir) {
    try { gitName = await gitUserName(projectDir); } catch {}
    try { gitEmail = await gitUserEmail(projectDir); } catch {}
  }
  if (gitName && !names.includes(gitName)) names.push(gitName);
  return { names, actorKey: personKey(gitEmail) };
}

export function register(app, ctx) {

app.get('/api/team-metrics/scopes', async (req, res) => {
  try { res.json(await listScopes({ discover: req.query.discover === '1' })); }
  catch (err) { ctx.sendMetricsError(res, err); }
});

app.get('/api/team-metrics', async (req, res) => {
  const scope = parseScopeParam(req.query.scope);
  if (!scope) return badRequest(res, 'scope must be project:<projectKey> or workspace:<workspaceId>');
  const range = typeof req.query.range === 'string' && req.query.range ? req.query.range : 'this-month';
  const groupBy = typeof req.query.groupBy === 'string' && req.query.groupBy ? req.query.groupBy : 'workflow';
  const from = typeof req.query.from === 'string' ? req.query.from : null;
  const to = typeof req.query.to === 'string' ? req.query.to : null;
  const tagFilter = req.query.tag == null ? [] : [].concat(req.query.tag).map(String);
  try {
    resolveRange(range, { from, to });
    if (!isGroupBy(groupBy)) throw new RangeError(`unknown groupBy "${groupBy}"`);
    for (const t of tagFilter) { const r = parseTag(t); if (r.error) throw new RangeError(`bad tag filter: ${r.error}`); }
  } catch (err) { return badRequest(res, err.message); }
  try {
    const read = await readScope(scope, { refresh: req.query.refresh === '1', defer: req.query.defer === '1' });
    const humanRateUsd = effectiveHumanRateUsd(read.rateProjectDir);
    const who = resolveIdentity(req);
    const records = joinPeople(labelSharedActors(read.records, sharedActorNames({ extra: isSharedIdentity(who.source) ? [who.name] : [] })));
    for (const s of read.sync) if (s.pending > 0) scheduleFlush(s.slug, { reason: 'page-open' });
    res.json({
      scope: read.scope,
      records,
      humanRateUsd,
      aggregate: req.query.aggregate === '0' ? null : aggregate(records, { range, from, to, groupBy, filter: tagFilter.length ? { tags: tagFilter } : {}, humanRateUsd }),
      stats: read.stats,
      sync: read.sync,
      refresh: read.refresh,
      fetchError: read.fetchError,
      viewer: await viewerOf(req, read.identityProjectDir),
    });
  } catch (err) { ctx.sendMetricsError(res, err); }
});

app.post('/api/team-metrics/prs', async (req, res) => {
  const body = req.body || {};
  const scope = parseScopeParam(body.scope);
  if (!scope) return badRequest(res, 'scope must be project:<projectKey> or workspace:<workspaceId>');
  if (!Array.isArray(body.runs)) return badRequest(res, 'runs must be an array');
  if (body.runs.length > TM_MAX_PR_LOOKUPS) return badRequest(res, `at most ${TM_MAX_PR_LOOKUPS} runs per request`);
  try {
    const { sources } = await scopeSources(scope);
    res.json(await resolveRunPrs({ runs: body.runs, sinks: sources.map((s) => ({ slug: s.slug, projectDir: s.projectDir })) }));
  } catch (err) { ctx.sendMetricsError(res, err); }
});

app.get('/api/team-metrics/pr-events', async (req, res) => {
  const scope = parseScopeParam(req.query.scope);
  if (!scope) return badRequest(res, 'scope must be project:<projectKey> or workspace:<workspaceId>');
  const num = (v) => (typeof v === 'string' && /^\d{1,15}$/.test(v) ? Number(v) : null);
  const from = num(req.query.from);
  const to = num(req.query.to);
  if ((req.query.from != null && from == null) || (req.query.to != null && to == null)) return badRequest(res, 'from and to must be epoch milliseconds');
  try {
    const { sources, meta } = await scopeSources(scope);
    const repos = meta.kind === 'project' ? [meta.slug] : sources.map((s) => s.slug);
    res.json(await listPrEvents({ sinks: sources.map((s) => ({ slug: s.slug, projectDir: s.projectDir })), repos, from, to }));
  } catch (err) { ctx.sendMetricsError(res, err); }
});

app.post('/api/team-metrics/flush', async (req, res) => {
  const body = req.body || {};
  try {
    let results;
    if (typeof body.slug === 'string' && body.slug) {
      try { slugDirName(body.slug); } catch { return badRequest(res, 'invalid slug'); }
      results = [await flushSlug(body.slug)];
    }
    else if (typeof body.scope === 'string' && body.scope) {
      const scope = parseScopeParam(body.scope);
      if (!scope) return badRequest(res, 'invalid scope');
      if (scope.kind === 'project') {
        const p = (await listProjects()).find((x) => x.key === scope.id);
        if (!p) return res.status(404).json({ error: 'project not found', code: 'NOT_FOUND' });
        results = [await flushProject(p.path)];
      } else {
        const sinks = (await readScope(scope)).sinks;
        results = [];
        for (const slug of sinks) results.push(await flushSlug(slug));
      }
    } else results = await flushAll();
    res.json({ results });
  } catch (err) { ctx.sendMetricsError(res, err); }
});

app.post('/api/team-metrics/discover', async (_req, res) => {
  try { await discoverAll({ force: true }); res.json(await listScopes()); }
  catch (err) { ctx.sendMetricsError(res, err); }
});
}
