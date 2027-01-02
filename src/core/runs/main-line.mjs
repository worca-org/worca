import { getDb } from '../db.mjs';
import { workInBase } from '../in-base.mjs';
import { j } from './run-rows.mjs';
import { branchRecordsOf } from './run-state.mjs';

const localName = (source) => String(source).replace(/^origin\//, '');
const branchKey = (projectKey, name) => `${projectKey}\0${name}`;
const closedPr = (row) => !!row.pr_url && String(row.pr_state || '').toUpperCase() === 'CLOSED';
const landedBack = (br) => br.sameAsSource === true && br.mergeBack?.merged === true;

function readBranches() {
  const makers = new Map();
  const roundsOn = new Set();
  const rows = getDb().prepare(`SELECT id, project_key, target, started_at, branch, workspace_meta FROM pipelines
    WHERE is_test IS NULL AND (branch IS NOT NULL OR workspace_meta IS NOT NULL)`).all();
  for (const row of rows) {
    for (const [projectKey, br] of branchRecordsOf(row)) {
      if (!projectKey || !br || typeof br.source !== 'string' || !br.source) continue;
      if (landedBack(br)) roundsOn.add(branchKey(projectKey, br.source));
      if (br.sameAsSource === true || br.reusedExisting === true || typeof br.feature !== 'string' || !br.feature) continue;
      const key = branchKey(projectKey, br.feature);
      if (!makers.has(key)) makers.set(key, []);
      makers.get(key).push({ id: row.id, source: br.source, at: Date.parse(row.started_at || '') || 0 });
    }
  }
  for (const list of makers.values()) list.sort((a, b) => b.at - a.at);
  return { makers, roundsOn };
}

export function runBranches() {
  let read = null;
  const index = () => (read ??= readBranches());
  return {
    mainLineOf({ id, projectKey, source, startedAt }) {
      const seen = new Set([id]);
      let name = localName(source);
      let before = Date.parse(startedAt || '') || Infinity;
      for (;;) {
        const makers = (index().makers.get(branchKey(projectKey, name)) || []).filter((m) => m.at <= before);
        if (!makers.length) return name;
        const maker = makers.find((m) => !seen.has(m.id));
        if (!maker) return null;
        seen.add(maker.id);
        name = localName(maker.source);
        before = maker.at || before;
      }
    },
    movedByOthers({ id, projectKey, name, startedAt }) {
      const key = branchKey(projectKey, name);
      const at = Date.parse(startedAt || '') || 0;
      return index().roundsOn.has(key) || (index().makers.get(key) || []).some((m) => m.id !== id && m.at >= at);
    },
  };
}

export async function workInMainLine(row, { repoDir, survived = false, mergeBack = null, branches = runBranches() }) {
  const br = j(row.branch, null);
  if (!repoDir || !br?.source || !br.baseSha || br.branchDeleted || closedPr(row)) return null;
  const projectKey = row.project_key;
  const ask = (work) => {
    const base = branches.mainLineOf({ id: row.id, projectKey, source: br.source, startedAt: row.started_at });
    return base && !(mergeBack && base === localName(br.source))
      ? workInBase({ repoDir, source: base, startSha: br.baseSha, ...work }) : null;
  };
  const ownWork = br.tipSha || br.commit;
  if (mergeBack) {
    if (!br.mergeBack || br.mergeBack.commits === 0) return null;
    const commit = landedBack(br) ? br.mergeBack.sha : ownWork;
    return commit ? ask({ commit }) : null;
  }
  if (!survived || !br.feature) return null;
  if (!ownWork && branches.movedByOthers({ id: row.id, projectKey, name: br.feature, startedAt: row.started_at })) return null;
  return ask({ feature: br.feature, commit: ownWork });
}
