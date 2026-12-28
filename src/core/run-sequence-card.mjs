import { planInputOfCard } from '../shared/plan-input.mjs';

const SHARED_KEYS = ['guardrailsId', 'engine', 'execEnv', 'tags'];
const present = (v) => v !== undefined && v !== null;
const namedBranch = (v) => (typeof v === 'string' && v.trim() ? v : null);

function memberOf(m) {
  const out = { title: m.title };
  if (present(m.plan)) out.plan = planInputOfCard(m.plan);
  else out.prompt = m.brief;
  if (Array.isArray(m.dependsOn)) out.dependsOn = [...m.dependsOn];
  if (present(m.workflowId)) out.workflowId = m.workflowId;
  return out;
}

function plansFirstOf(pf, member) {
  const m = member || {};
  return {
    workflowId: pf.workflowId ?? m.workflowId,
    ...(present(m.brief) ? { prompt: m.brief } : {}),
    ...(present(m.title) ? { title: m.title } : {}),
  };
}

export function sequenceInputFromCard(card, { threadId, cardId, actor = null, actorSource = null, sourceBranch = null, syncBeforeStart = null }) {
  const c = card && typeof card === 'object' ? card : {};
  const shared = Object.fromEntries(SHARED_KEYS.filter((k) => present(c[k])).map((k) => [k, c[k]]));
  if (present(c.nodes)) shared.overlay = { nodes: c.nodes };
  const ordered = (Array.isArray(c.members) ? c.members : [])
    .filter((m) => m && typeof m === 'object')
    .map((m, i) => ({ m, i, at: Number.isInteger(m.position) ? m.position : Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.at - b.at || a.i - b.i)
    .map(({ m }) => m);
  return {
    title: c.title,
    projectKey: c.projectKey,
    sourceBranch: namedBranch(sourceBranch) || namedBranch(c.sourceBranch),
    ...(typeof syncBeforeStart === 'boolean' ? { syncBeforeStart } : {}),
    pr: c.pr && typeof c.pr === 'object' ? { ...c.pr } : undefined,
    workflowId: c.workflowId,
    shared,
    ...(c.plansFirst && typeof c.plansFirst === 'object' ? { plansFirst: plansFirstOf(c.plansFirst, ordered[0]) } : { members: ordered.map(memberOf) }),
    askThreadId: threadId,
    askCardId: cardId,
    actor,
    ...(actorSource ? { actorSource } : {}),
  };
}
