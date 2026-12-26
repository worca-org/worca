import { existsSync } from 'node:fs';
import { listProjects } from '../projects.mjs';
import { readWorkspace } from '../workspaces.mjs';
import { projectKey } from '../store.mjs';
import { resolveProjectPolicy, resolveWorkspacePolicy } from './sync.mjs';
import { effectiveRows, capSummary, deviationsFor, fieldsForRun } from './effective.mjs';
import { localSnapshot, installedPluginsMap, pluginRequirements, blockedPluginFindings, withMcpLocal, WORCA_VERSION } from './local.mjs';
import { readTeamMetricsPrefs } from '../config.mjs';
import { FIELDS } from './registry.mjs';

export async function policyForScope(scope) {
  if (scope.kind === 'project') {
    const p = (await listProjects()).find((x) => x.key === scope.id);
    if (!p) throw Object.assign(new Error(`unknown project ${scope.id}`), { code: 'NOT_FOUND' });
    const r = await resolveProjectPolicy(p.path);
    return { meta: { kind: 'project', id: p.key, name: p.name, path: p.path }, r, workspaceRun: false, projectDir: p.path };
  }
  const ws = await readWorkspace(scope.id);
  if (!ws) throw Object.assign(new Error(`unknown workspace ${scope.id}`), { code: 'NOT_FOUND' });
  const r = await resolveWorkspacePolicy(ws);
  return { meta: { kind: 'workspace', id: ws.id, name: ws.name, policyProject: ws.policyProject ?? null }, r, workspaceRun: true, projectDir: ws.policyProject ?? null };
}

export async function policyPayload(meta, r, { workspaceRun, projectDir }) {
  const local = await withMcpLocal(localSnapshot(workspaceRun ? null : projectDir), { slug: r.home, sha: r.sha, doc: r.doc });
  const homeKey = r.homeDir ? projectKey(r.homeDir) : null;
  const homes = [{ slug: r.home, doc: r.doc }];
  const deviations = deviationsFor(fieldsForRun(r.doc, { workspaceRun }), {
    installed: installedPluginsMap(), worcaVersion: WORCA_VERSION,
    metricsRecord: meta.kind === 'project' ? (readTeamMetricsPrefs(meta.id) ? readTeamMetricsPrefs(meta.id).record !== false : null) : null,
  });
  return {
    scope: meta,
    policy: {
      home: r.home, homeKey, sha: r.sha, delegated: r.delegated, from: r.from, warnings: r.warnings || [], checkedAt: r.checkedAt ?? null,
      doc: r.doc, caps: capSummary(r.doc, { workspaceRun }), workspaceRun,
    },
    rows: effectiveRows({ doc: r.doc, workspaceRun, local }),
    deviations,
    local,
    requirements: pluginRequirements(homes),
    blockedPlugins: blockedPluginFindings(homes),
    worcaVersion: WORCA_VERSION,
    registry: FIELDS,
    canPublish: !!r.homeDir && existsSync(r.homeDir),
  };
}
