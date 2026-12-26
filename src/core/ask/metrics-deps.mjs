import { listProjects } from '../projects.mjs';
import { readWorkspace, updateWorkspace } from '../workspaces.mjs';
import { readTeamMetricsPrefs } from '../config.mjs';
import { projectKey } from '../store.mjs';
import { findPipelineRowById } from '../runs/run-rows.mjs';
import { listScopes, readScope } from '../metrics/read.mjs';
import { labelSharedActors, sharedActorNames } from '../metrics/shared-actors.mjs';
import { joinPeople } from '../../shared/team-metrics/people.mjs';
import { aggregate, resolveRange, isGroupBy, tagFilterOf, GROUP_BYS, FILTER_DIMS, RANGES } from '../../shared/team-metrics/aggregate.mjs';
import {
  enableTeamMetrics, setRecordMyRuns, routeWorkspaceMembers, flushSlug, flushProject, flushAll, metricsEvents,
} from '../metrics/sync.mjs';
import { createMetricsChangeValidator } from './metrics-proposal.mjs';

export { RANGES, GROUP_BYS, FILTER_DIMS };

export const validateMetricsChange = createMetricsChangeValidator({
  listProjects, readWorkspace, readPrefs: readTeamMetricsPrefs, projectKeyOf: projectKey,
});

function cleanFilter(filter) {
  const out = {};
  if (!filter || typeof filter !== 'object' || Array.isArray(filter)) return out;
  for (const dim of FILTER_DIMS) {
    const v = filter[dim];
    if (typeof v === 'string' && v) out[dim] = v.slice(0, 200);
  }
  const tags = tagFilterOf(filter);
  if (tags.length) out.tags = tags;
  return out;
}

export async function applyMetricsChange(card, io = {}) {
  const enable = io.enable ?? enableTeamMetrics;
  const setRecord = io.setRecord ?? setRecordMyRuns;
  const update = io.updateWorkspace ?? updateWorkspace;
  const route = io.route ?? routeWorkspaceMembers;
  const projectPath = async (key) => {
    const p = (await (io.listProjects ?? listProjects)()).find((x) => x && x.key === key);
    if (!p) throw Object.assign(new Error(`unknown projectKey "${key}"`), { code: 'NOT_FOUND' });
    return p.path;
  };
  switch (card.kind) {
    case 'enable': {
      const r = await enable(await projectPath(card.projectKey), {
        mode: card.mode, attribution: card.attribution || 'git-user', delegateTo: card.delegateTo || null, change: card.change === true,
      });
      const action = r && r.action ? String(r.action) : 'enabled';
      return { ok: true, action, detail: action === 'joined' ? 'the branch already existed; joined it' : action === 'created' ? 'branch created on origin' : action };
    }
    case 'record':
      setRecord(await projectPath(card.projectKey), card.record === true);
      return { ok: true, detail: `"Include my runs" is now ${card.record ? 'on' : 'off'}` };
    case 'workspace_home': {
      const ws = await update(card.workspaceId, { metricsProject: card.homePath ?? null });
      try { metricsEvents.emit('changed', { action: 'metrics-home' }); } catch {}
      return { ok: true, detail: card.homePath ? `metrics home is now ${card.homeProjectName || ws?.metricsProject || ''}`.trim() : 'metrics home cleared' };
    }
    case 'route_members': {
      const r = await route(card.workspaceId);
      const results = Array.isArray(r?.results) ? r.results : [];
      const n = (k) => results.filter((x) => x.result === k).length;
      return { ok: true, home: r?.home ?? null, results, detail: `${n('routed')} routed · ${n('skipped')} skipped · ${n('failed')} failed` };
    }
    default:
      throw Object.assign(new Error(`unknown metrics change kind "${card.kind}"`), { code: 'BAD_REQUEST' });
  }
}

export function defaultMetricsDeps({ threadId = null } = {}) {
  return {
    metrics: {
      ranges: RANGES, groupBys: GROUP_BYS, filterDims: FILTER_DIMS,
      status: () => listScopes(),
      async read(scope, { range = 'this-month', from = null, to = null, groupBy = 'workflow', filter = {}, refresh = false } = {}) {
        resolveRange(range, { from, to });
        if (!isGroupBy(groupBy)) throw new RangeError(`unknown groupBy "${groupBy}" (expected ${GROUP_BYS.join(' | ')} | tag:KEY)`);
        const raw = await readScope(scope, { refresh: refresh === true });
        const read = { ...raw, records: joinPeople(labelSharedActors(raw.records, sharedActorNames())) };
        const agg = aggregate(read.records, { range, from, to, groupBy, filter: cleanFilter(filter) });
        return { read, agg };
      },
      isLocalRun: (id) => { try { return !!findPipelineRowById(id); } catch { return false; } },
      validateChange: validateMetricsChange,
      async flush({ scope = null, all = false } = {}) {
        if (all) return flushAll();
        if (scope && scope.kind === 'project') {
          const p = (await listProjects()).find((x) => x.key === scope.id);
          if (!p) throw Object.assign(new Error(`unknown project ${scope.id}`), { code: 'NOT_FOUND' });
          return [await flushProject(p.path)];
        }
        if (scope && scope.kind === 'workspace') {
          const sinks = (await readScope(scope)).sinks;
          const results = [];
          for (const slug of sinks) results.push(await flushSlug(slug));
          return results;
        }
        throw Object.assign(new Error('a project, a workspace or all:true is required'), { code: 'BAD_REQUEST' });
      },
    },
  };
}
