export const changedFileCount = (s) => (s ? (s.filesNew | 0) + (s.filesChanged | 0) : 0);

export const liveFeature = (br) => (br && typeof br === 'object' && !br.branchDeleted && typeof br.feature === 'string' && br.feature) || null;

export function workspaceMembers(state) {
  const branches = state && state.branches && typeof state.branches === 'object' ? state.branches : {};
  const projects = Array.isArray(state?.projects) ? state.projects : [];
  return projects
    .filter((p) => p && typeof p.projectKey === 'string' && p.projectKey)
    .map((p) => {
      const b = branches[p.projectKey] || {};
      return {
        memberKey: p.projectKey,
        name: p.projectName || p.projectKey,
        projectDir: p.projectDir || null,
        feature: liveFeature(b),
        source: typeof b.source === 'string' && b.source ? b.source : null,
        workMode: p.workMode === 'folder' ? 'folder' : 'git',
      };
    });
}

export function memberPrTarget(state, memberKey) {
  const key = typeof memberKey === 'string' ? memberKey.trim() : '';
  if (!key) return { ok: false, error: 'memberKey is required for a workspace run' };
  const m = workspaceMembers(state).find((x) => x.memberKey === key);
  if (!m) return { ok: false, error: `unknown workspace member: ${key.slice(0, 80)}` };
  if (m.workMode === 'folder') return { ok: false, error: `a Folder member has no branch to create a PR from: ${m.memberKey}` };
  return { ok: true, target: { repoDir: m.projectDir, feature: m.feature, source: m.source, memberKey: m.memberKey, memberName: m.name } };
}

const upper = (s) => String(s || '').toUpperCase();

export function rollupMemberPrs(prs) {
  const live = Object.keys(prs || {}).sort()
    .map((k) => prs[k])
    .filter((p) => p && p.url && (upper(p.state) === 'OPEN' || upper(p.state) === 'MERGED'));
  if (!live.length) return null;
  const merged = live.find((p) => upper(p.state) === 'MERGED');
  const pick = merged || live[0];
  return { url: pick.url, number: pick.number ?? null, state: merged ? 'MERGED' : 'OPEN' };
}

export const RELATED_PRS_START = '<!-- worca:related-prs -->';
export const RELATED_PRS_END = '<!-- /worca:related-prs -->';

export function relatedPrsBlock({ workspaceName = null, siblings = [] } = {}) {
  const head = workspaceName
    ? `**Related pull requests** (same worca workspace run in *${workspaceName}*):`
    : '**Related pull requests** (same worca workspace run):';
  const lines = siblings.map((s) => `- ${s.name}: ${s.url}${upper(s.state) === 'MERGED' ? ' (merged)' : ''}`);
  return [RELATED_PRS_START, head, ...lines, RELATED_PRS_END].join('\n');
}

export function withRelatedPrsBlock(body, block) {
  const text = String(body ?? '');
  const i = text.indexOf(RELATED_PRS_START);
  const k = i >= 0 ? text.indexOf(RELATED_PRS_END, i) : -1;
  const base = i >= 0 && k > i
    ? (text.slice(0, i).trimEnd() + text.slice(k + RELATED_PRS_END.length)).trimEnd()
    : text.trimEnd();
  return base ? `${base}\n\n${block}` : block;
}

const DRAFT_REFUSED = /draft/i;

export async function createPrWithDraftRetry(create, args, onDraftFallback = null) {
  const out = await create(args);
  if (out.ok || !args.draft || !DRAFT_REFUSED.test(out.error || '')) return out;
  const retry = await create({ ...args, draft: false });
  if (!retry.ok) return retry;
  if (onDraftFallback) onDraftFallback({ memberKey: args.memberKey ?? null, error: out.error });
  return { ...retry, fellBack: true };
}

export async function runCommits({ projectDir, source, feature }, { branchExists, commitsAhead }) {
  const there = await branchExists(projectDir, feature);
  if (there === false) return 0;
  const n = there === null ? null : await commitsAhead(projectDir, source, feature);
  if (n === null) throw new Error(`the commits on ${feature} could not be counted`);
  return n;
}

export async function openWorkspaceRunPrs(pipelineId, state, { draft = true, actor = 'automation', onDraftFallback = null } = {}, deps) {
  const prs = []; let changed = 0;
  for (const m of deps.prStateMembers(state)) {
    if (m.workMode === 'folder' || !m.projectDir || !m.feature || !m.source) continue;
    const work = await runCommits(m, deps).catch((err) => err);
    if (work === 0) continue;
    changed++;
    if (work instanceof Error) { prs.push({ name: m.name, repo: null, url: null, error: work.message }); continue; }
    const target = deps.prTargetFor(state, m.memberKey);
    if (target.error) { prs.push({ name: m.name, repo: null, url: null, error: target.error }); continue; }
    const out = await createPrWithDraftRetry(deps.createRunPr, { id: pipelineId, state, target, base: m.source, memberKey: m.memberKey, draft, actor },
      (e) => onDraftFallback?.({ ...e, name: m.name }));
    if (!out.ok) { prs.push({ name: m.name, repo: null, url: null, error: out.error }); continue; }
    prs.push({ name: m.name, repo: out.repo, url: out.pr.url, closes: !!out.closes, draft: !!out.newDraft, existed: !!out.pr.existed, fellBack: !!out.fellBack });
    if (!out.pr.existed && deps.forgeOfPrUrl(out.pr.url)) {
      try {
        deps.setWatch({ prUrl: out.pr.url, pipelineId: out.pipelineIdForPr, memberKey: m.memberKey, pushRemote: out.pushRemote, enabled: true, enabledBy: actor });
        deps.broadcast(deps.prWatchFrame(out.pipelineIdForPr, m.memberKey));
      } catch (err) { console.error(`[worca-ui] ${actor}: could not watch ${out.pr.url}: ${err?.message || err}`); }
    }
  }
  if (!changed) return { ok: false, error: 'the run changed no repository' };
  const opened = prs.filter((p) => p.url);
  if (!opened.length) return { ok: false, error: prs.map((p) => `${p.name}: ${p.error}`).join('; ') };
  deps.kickPrWatch();
  if (opened.length >= 2) {
    const r = await deps.crosslinkMemberPrs(pipelineId, deps.readPipelineStateById(pipelineId) || state).catch((err) => ({ failed: [{ error: err?.message || String(err) }] }));
    if (r.edited?.length) deps.appendAuditById(pipelineId, `Cross-linked ${r.edited.length} pull requests to their siblings (${actor}).`, { actor });
  }
  return { ok: true, url: (opened.find((p) => p.closes) || opened[0]).url, prs, fellBack: opened.some((p) => p.fellBack), existed: opened.every((p) => p.existed), newDraft: opened.some((p) => p.draft) };
}
