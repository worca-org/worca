import { reviewReasonLine } from '../../shared/reviewer-stop-words.mjs';
import { sequenceStopHead, sequenceVerbWord } from '../../shared/run-sequence-words.mjs';

export const RECEIPT_KINDS = Object.freeze(['setting', 'pause', 'resume', 'away-now', 'run-away', 'schedule-pause', 'schedule-resume', 'direction']);

export function receiptCard({ kind, label, target = {}, before = '', after = '', raw = {}, revertible = true } = {}) {
  if (!RECEIPT_KINDS.includes(kind)) throw new Error(`unknown receipt kind "${kind}"`);
  return {
    type: 'receipt', kind, label: String(label ?? ''),
    target: target && typeof target === 'object' ? { ...target } : {},
    before: String(before ?? ''), after: String(after ?? ''),
    raw: raw && typeof raw === 'object' ? { ...raw } : {},
    revertible: revertible === true,
  };
}

function changesDone(c) {
  const r = c.result || {};
  const kind = c.landing && c.landing.kind;
  if (kind === 'round') return `Round ${r.round} started`;
  if (kind === 'next-plan') return `Added to Run ${r.index}'s plan`;
  return r.index ? `Run ${r.index} added` : 'Follow-up started';
}

export function chatActionSummary(card) {
  const c = card && typeof card === 'object' ? card : {};
  const t = c.target && typeof c.target === 'object' ? c.target : {};
  const where = t.title && !(c.kind === 'setting' && t.scope !== 'project') ? ` (${t.title})` : '';
  if (c.type === 'receipt') return c.kind === 'direction' ? `Direction${where}: ${c.after}` : `${c.label}${where}: ${c.before} → ${c.after}`;
  if (c.type === 'run-stop') return `Stop ${c.title || c.pipelineId || 'run'}`;
  if (c.type === 'pull-request') return `Pull request for ${c.title || c.pipelineId || 'run'}${c.result && c.result.url ? `: ${c.result.url}` : ''}`;
  if (c.type === 'changes') return `${(c.landing && c.landing.title) || 'Changes'}${c.result ? `: ${changesDone(c)}` : ''}`;
  if (c.type === 'sequence-stop') {
    const verb = c.result ? sequenceVerbWord(c.result.verb, { grow: !!c.grow }) : null;
    return verb ? `${verb}: ${c.title || ''}` : sequenceStopHead({ title: c.title || '', reason: c.reason, reviewReason: reviewReasonLine(c.reviewReason) });
  }
  return '';
}

export function askActorFor(person) {
  const who = typeof person === 'string' ? person.trim() : '';
  return who && who !== 'local' ? `${who} via worca chat` : 'worca chat';
}

export function prCardLinkRefusal(block, { id, memberKey = null } = {}) {
  const card = block && block.card;
  if (!card || card.type !== 'pull-request') return { status: 400, error: 'unknown askCardId' };
  if (card.pipelineId !== id) return { status: 400, error: 'askCardId belongs to another run' };
  if (block.state === 'proposed') return null;
  if (block.state === 'applied' && memberKey) return null;
  return { status: 409, error: `card is ${block.state}` };
}

export function prCardResult(block, entry) {
  const prev = block && block.state === 'applied' && block.card && block.card.result ? block.card.result : null;
  const one = { url: entry.url, draft: entry.draft === true, existed: entry.existed === true, ...(entry.memberKey ? { memberKey: entry.memberKey } : {}) };
  if (!prev) return { url: one.url, draft: one.draft, existed: one.existed, ...(one.memberKey ? { members: [one] } : {}) };
  const members = Array.isArray(prev.members) ? prev.members : [];
  if (!one.memberKey || members.some((m) => m && m.memberKey === one.memberKey)) return prev;
  return { ...prev, members: [...members, one] };
}
