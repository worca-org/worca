// src/core/run-sequence-card.mjs — the card's door input (plan 04 C6, README S19): a stored `run-sequence` card read as
// prepareRunSequence's input. Everything comes from the card; the door adds only the chat it came from, who pressed
// Start and, when the card names no branch, the branch picked on it. Nothing here knows which workflow wrote a plan.
// A plans-first card (chat flow C16) hands the door `plansFirst` from its one planning member, in place of `members`.
import { planInputOfCard } from '../shared/plan-input.mjs';

/** The run settings a card keeps beside `named`, each only when present; `nodes` becomes the shared overlay. */
const SHARED_KEYS = ['guardrailsId', 'engine', 'execEnv', 'tags'];
const present = (v) => v !== undefined && v !== null;
const namedBranch = (v) => (typeof v === 'string' && v.trim() ? v : null);

/** One card member as a sequence member: its plan through planInputOfCard, else its brief as the prompt. */
function memberOf(m) {
  const out = { title: m.title };
  if (present(m.plan)) out.plan = planInputOfCard(m.plan);
  else out.prompt = m.brief;
  if (Array.isArray(m.dependsOn)) out.dependsOn = [...m.dependsOn];
  if (present(m.workflowId)) out.workflowId = m.workflowId;
  return out;
}

/** C16: the door's `plansFirst` from the card's: its planning workflow, and the one member's brief and title (each only
 *  when there; a card with no member then meets the door's own refusal). */
function plansFirstOf(pf, member) {
  const m = member || {};
  return {
    workflowId: pf.workflowId ?? m.workflowId,
    ...(present(m.brief) ? { prompt: m.brief } : {}),
    ...(present(m.title) ? { title: m.title } : {}),
  };
}

/**
 * prepareRunSequence's input from a stored S19 card (C6). `sourceBranch` is the card's, else the argument (the branch
 * picked on the card), else null (prepareRunSequence then falls back to the checked-out branch; the door decides first).
 * @param {object} card the block's `card` ({ type: 'run-sequence', title, projectKey, workflowId, pr, members, … })
 * @param {{ threadId: string, cardId: string, actor?: string|null, sourceBranch?: string|null }} link
 */
export function sequenceInputFromCard(card, { threadId, cardId, actor = null, sourceBranch = null }) {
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
    sourceBranch: namedBranch(c.sourceBranch) || namedBranch(sourceBranch),
    pr: c.pr && typeof c.pr === 'object' ? { ...c.pr } : undefined,
    workflowId: c.workflowId,
    shared,
    ...(c.plansFirst && typeof c.plansFirst === 'object' ? { plansFirst: plansFirstOf(c.plansFirst, ordered[0]) } : { members: ordered.map(memberOf) }),
    askThreadId: threadId,
    askCardId: cardId,
    actor,
  };
}
