import { registerChatCard } from './extensions.mjs';
import { buildChatQuestion, buildChatReceipt } from './question.mjs';
import { kindChip, projectKind } from './scope-ui.mjs';

export const SCOPE_SWITCH_TYPE = 'scope-switch';

const MAX_CANDIDATES = 3;
const NONE = 'none';
const NONE_LABEL = 'Continue without project';

function norm(list) {
  const out = [];
  for (const c of Array.isArray(list) ? list : []) {
    if (out.length >= MAX_CANDIDATES) break;
    if (typeof c === 'string' && c) out.push({ projectKey: c, name: c, shown: '', vcs: null });
    else if (c && typeof c === 'object' && typeof c.projectKey === 'string' && c.projectKey) {
      out.push({ projectKey: c.projectKey, name: c.name || c.projectKey, shown: c.displayPath || c.path || '', vcs: c.vcs });
    }
  }
  return out;
}

export function buildScopeSwitchCard(block, ctx) {
  const doc = ctx.doc;
  const card = (block && block.card) || {};
  const cands = norm(card.candidates);
  const nameOf = (v) => (v === NONE ? NONE_LABEL : ((cands.find((c) => c.projectKey === v) || {}).name || v));
  const choice = typeof card.choice === 'string' && card.choice ? card.choice : null;
  if (block.state !== 'proposed' && !(block.state === 'answered' && choice)) {
    return { el: buildChatReceipt(doc, 'Not answered'), dispose: () => {} };
  }
  const options = cands.map((c) => {
    const chip = kindChip(doc, projectKind(c));
    return { value: c.projectKey, label: c.name, ...(chip ? { chip } : {}), sub: c.shown };
  });
  options.push({ value: NONE, label: NONE_LABEL, chip: kindChip(doc, 'none') });
  const { el, destroy } = buildChatQuestion(doc, {
    id: `chat-q-${block.id}`,
    heading: 'Your turn: pick a project',
    questions: [{ id: 'project', text: 'Which project is this for?', why: card.reason || '', options }],
    submitLabel: (picks) => {
      const v = picks.get('project');
      if (!v) return 'Switch';
      return v === NONE ? 'Continue' : `Switch to ${nameOf(v)}`;
    },
    onSubmit: async (picks) => {
      const v = picks.get('project');
      await ctx.postCard(block, { choice: v });
      if (typeof ctx.announce === 'function') ctx.announce(v === NONE ? 'Answer sent' : `Switched to ${nameOf(v)}`);
      if (typeof ctx.focusComposer === 'function') ctx.focusComposer();
    },
    ...(block.state === 'answered' ? { answered: new Map([['project', choice]]) } : {}),
  });
  return { el, dispose: destroy };
}

export function registerScopeSwitchCard() {
  registerChatCard(SCOPE_SWITCH_TYPE, buildScopeSwitchCard);
}
