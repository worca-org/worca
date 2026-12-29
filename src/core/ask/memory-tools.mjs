import { addLine, cleanText, fixLine, forgetLine, readList } from '../memory/list.mjs';
import { fullTitle } from './memory-card.mjs';

const EVERYWHERE = 'everywhere';
const NO_LINE = Object.freeze({ id: null, rev: null });
const OFFERED_LINES = 2;
const SAY = Object.freeze({
  asked: 'I can only do this when you ask me.',
  where: 'Say where: everywhere, or project.',
  secret: 'This looks like a key. I did not save it.',
});

const refusal = (refused, say, more = {}) => ({ ok: false, refused, say: SAY[refused] ?? say, ...more });

function linesOf(scope) {
  try { return readList(scope).lines; } catch { return []; }
}

function lineNamed(scope, name) {
  const lines = linesOf(scope);
  const wanted = cleanText(name);
  return lines.find(({ text }) => text === wanted) ?? lines.find(({ text }) => text.toLowerCase() === wanted.toLowerCase());
}

const goneFrom = (scope) => forgetLine(scope, NO_LINE.id, NO_LINE);

export function memoryToolFamily({ deps, SCHEMA, str, pinnedScope, scopeError, scopeRefusalText }) {
  const where = { type: 'string', enum: [EVERYWHERE, 'project'], description: '"everywhere" = every project; "project" = the project of this chat' };
  const projectKey = SCHEMA.s('only in a workspace chat: the key of the member project');
  const defs = [
    { name: 'remember',
      description: 'Save one line that every chat and every run gets at its start. Call it when the user asks you to remember something or states a rule for the future. One line of at most 160 characters; write a wish as an order ("Store prices as whole cents"). '
        + 'Shorten a longer one and show the user the short line, or offer to write a document in the project and remember where it is. Never save a guess about the user. '
        + 'text alone adds the line. instead is the line that text replaces on the user\'s word: they now say the opposite, or they told you which line may go. '
        + 'old and why make a fix: your own work in this chat showed that the line old is wrong, text is the right line, and why is one sentence. '
        + 'When the answer is refused "full", nothing was saved: call again with the same text and offer, the two lines you would give up first, and a card asks the user which one goes. '
        + 'A card shows the result with Undo, so do not repeat it. A refusal carries say: tell the user that.',
      inputSchema: SCHEMA.obj({
        where, projectKey,
        text: SCHEMA.s('the line, at most 160 characters'),
        instead: SCHEMA.s('the exact text of the line it replaces, on the user\'s word'),
        old: SCHEMA.s('fix only: the exact text of the wrong line'),
        why: SCHEMA.s('fix only: one sentence that says why the line is wrong'),
        offer: { type: 'array', items: { type: 'string' }, maxItems: OFFERED_LINES, description: 'after "full" only: the exact text of the two lines you would give up first' },
      }, ['where', 'text']) },
    { name: 'forget',
      description: 'Take one line out of the memory when the user asks for it. line is its exact text. With why, one sentence, it removes a line that your own work in this chat proved wrong. A card shows the result with a way back, so do not repeat it. A refusal carries say: tell the user that.',
      inputSchema: SCHEMA.obj({ where, projectKey, line: SCHEMA.s('the exact text of the line'), why: SCHEMA.s('only when your own work proved the line wrong: one sentence') }, ['where', 'line']) },
  ];

  const userAsked = () => deps.turnOrigin === 'person' || deps.answered === true;

  async function projectList(input) {
    const chat = pinnedScope();
    if (!chat) return refusal('project', scopeRefusalText(null));
    const { projects = [], workspaces = [] } = await deps.buildCatalog();
    const nameOf = (key) => projects.find((project) => project.key === key)?.name || key;
    const key = str(input.projectKey) || chat.projectKey;
    if (!key) {
      const members = (workspaces.find(({ id }) => id === chat.workspaceId)?.projectKeys ?? []).map((member) => ({ key: member, name: nameOf(member) }));
      return refusal('project', `Which project? ${members.map(({ name }) => name).join(', ')}`, { projects: members });
    }
    const outside = await scopeError({ projectKey: key });
    return outside ? refusal('project', outside) : { scope: key, project: nameOf(key) };
  }

  async function listMeant(input) {
    if (!userAsked()) return refusal('asked');
    if (input.where === EVERYWHERE) return { scope: EVERYWHERE, project: null };
    return input.where === 'project' ? projectList(input) : refusal('where');
  }

  const answer = ({ scope, project }, out, said) => (out.refused
    ? refusal(out.refused, out.say)
    : { ok: true, scope, project, line: out.line.text, ...said(out.line), undo: out.undo });

  const fix = ({ scope }, old, now, why) => fixLine(scope === EVERYWHERE ? [] : [scope], { old, now, why, by: 'the chat', everywhere: scope === EVERYWHERE });

  async function replaceLine(list, text, instead) {
    const old = lineNamed(list.scope, instead);
    return answer(list, await addLine(list.scope, { text, instead: old ?? NO_LINE }), () => ({ verb: 'replaced', before: old.text }));
  }

  async function correctLine(list, text, { old, why }) {
    const wrong = lineNamed(list.scope, old)?.text ?? old;
    return answer(list, await fix(list, wrong, text, why), ({ was }) => ({ verb: 'fixed', before: was?.text ?? wrong, why: was?.why ?? why }));
  }

  async function offerLines(list, text, offer) {
    const offered = offer.slice(0, OFFERED_LINES).map((name) => lineNamed(list.scope, name));
    if (offered.includes(undefined)) return answer(list, await goneFrom(list.scope));
    const lines = [...new Map(offered.map(({ id, rev, text: shown }) => [id, { id, rev, text: shown }])).values()];
    return refusal('full', fullTitle(list), { verb: 'full', ...list, line: cleanText(text), undo: [], offer: lines });
  }

  const handlers = {
    async remember(input) {
      const list = await listMeant(input);
      if (list.refused) return list;
      const text = str(input.text);
      const why = str(input.why);
      if (str(input.instead)) return replaceLine(list, text, str(input.instead));
      if (str(input.old)) return correctLine(list, text, { old: str(input.old), why });
      const offer = (Array.isArray(input.offer) ? input.offer : []).map(str).filter(Boolean);
      const out = await addLine(list.scope, { text });
      if (out.refused === 'full' && offer.length) return offerLines(list, text, offer);
      return answer(list, out, () => ({ verb: 'added' }));
    },
    async forget(input) {
      const list = await listMeant(input);
      if (list.refused) return list;
      const line = lineNamed(list.scope, str(input.line));
      const why = str(input.why);
      if (why) return answer(list, await fix(list, line?.text ?? str(input.line), null, why), (removed) => ({ verb: 'removed', why: removed.why }));
      const { id, rev } = line ?? NO_LINE;
      return answer(list, await forgetLine(list.scope, id, { rev }), () => ({ verb: 'forgotten' }));
    },
  };

  return { when: () => true, defs, handlers };
}
