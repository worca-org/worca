import { firstLine } from '../../shared/error-text.mjs';
import { LEAVE_LIST_AS_IT_IS, MEMORY_MAX_LINES } from '../../shared/memory-list.mjs';
import { addLine, changeBack, forgetLine } from '../memory/list.mjs';

const EVERYWHERE = 'everywhere';
const UNDO_LABEL = { fixed: 'Change back', removed: 'Bring back' };
const TAKEN_BACK = { fixed: 'Changed back.', removed: 'Brought back.' };
const PUT_BACK = new Set(['removed', 'forgotten']);
const LOST_FOR_GOOD = new Set(['stale', 'gone', 'nothing']);

const spaced = (...parts) => parts.filter(Boolean).join(' ');
const listName = ({ scope, project }) => (scope === EVERYWHERE ? 'Everywhere' : project);

export const fullTitle = ({ scope }) => `${scope === EVERYWHERE ? 'Everywhere' : 'This project'} has ${MEMORY_MAX_LINES} lines, that is the most. Which one goes?`;

const TITLES = {
  added: (answer) => (answer.scope === EVERYWHERE ? 'Remembered everywhere' : `Remembered for ${answer.project}`),
  replaced: (answer) => TITLES.added(answer),
  fixed: (answer) => `Fixed a line in the memory of ${listName(answer)}`,
  removed: (answer) => `Removed a line from the memory of ${listName(answer)}`,
  forgotten: ({ line }) => `Forgotten: ${line}`,
  full: fullTitle,
};

function choicesOf({ verb, scope, undo, offer }) {
  if (verb === 'full') return [...offer.map(({ id, text }) => ({ value: id, label: text })), { value: LEAVE_LIST_AS_IT_IS, label: 'None, leave it' }];
  return [
    ...(undo.length ? [{ value: 'undo', label: UNDO_LABEL[verb] ?? 'Undo' }] : []),
    ...(verb === 'added' && scope !== EVERYWHERE && undo.length ? [{ value: EVERYWHERE, label: 'Everywhere instead' }] : []),
  ];
}

function cardFrom({ verb, scope, project = null, line, before = '', why = '', undo = [], offer = [] }) {
  const title = TITLES[verb]({ scope, project, line });
  const text = verb === 'forgotten' || verb === 'full' ? '' : line;
  const quiet = spaced(before && `Before: ${before}`, why);
  const said = verb === 'full' ? `List full, the user picks what goes for: ${line}` : `${title}${text && `: ${text}`}${quiet && ` (${quiet})`}`;
  return { type: 'memory', verb, scope, project, line, title, text, quiet, problem: '', undo, offer, choices: choicesOf({ verb, scope, undo, offer }), summary: said };
}

export function memoryCard(answer) {
  if (!answer || !Object.hasOwn(TITLES, String(answer.verb))) return null;
  if (answer.verb === 'full') return answer.offer?.length ? { state: 'asking', card: cardFrom(answer) } : null;
  return answer.ok === true ? { state: 'saved', card: cardFrom(answer) } : null;
}

const takeBack = ({ where, do: what, id, rev }) => ({ where, run: () => (what === 'forget' ? forgetLine(where, id, { rev }) : changeBack(where, id, { rev })) });
const giveBackInstead = (newer, old) => ({ where: old.where, run: () => changeBack(old.where, old.id, { rev: old.rev, instead: { id: newer.id, rev: newer.rev } }) });
const undoSteps = (undo) => (undo.length === 2 ? [giveBackInstead(...undo)] : undo.map(takeBack));
const listsIn = (steps) => [...new Set(steps.map(({ where }) => where))];

async function outcomeOf({ run }) {
  try { return await run(); } catch (err) {
    return { refused: 'failed', say: `The memory could not be saved (${err?.code || firstLine(err, 200)}).` };
  }
}

async function runSteps(steps) {
  const done = [];
  for (const step of steps) {
    const out = await outcomeOf(step);
    if (out.refused) {
      for (const back of done.toReversed().flatMap(({ undo }) => undo)) await outcomeOf(takeBack(back));
      return { refused: { code: out.refused, say: out.say }, changed: listsIn(done) };
    }
    done.push({ where: step.where, undo: out.undo });
  }
  return { refused: null, changed: listsIn(done), undo: done.at(-1)?.undo ?? [] };
}

const settledCard = (card, words) => ({ ...card, problem: '', undo: [], offer: [], choices: [], ...words });

function refusedPatch({ state, card }, { code, say }) {
  if (state === 'saved' && LOST_FOR_GOOD.has(code)) return { state: 'closed', card: settledCard(card, { problem: say, summary: `Pressed too late, nothing changed: ${card.line}` }) };
  return { state, card: { ...card, problem: say } };
}

async function addEverywhere(text) {
  const out = await addLine(EVERYWHERE, { text });
  const standsThere = out.refused === 'twice' && out.list?.lines.some((line) => line.text.toLowerCase() === text.toLowerCase());
  return standsThere ? { undo: [] } : out;
}

const PRESSES = {
  undo: ({ card }) => ({
    steps: undoSteps(card.undo),
    patch: () => ({ state: 'undone', card: settledCard(card, { quiet: TAKEN_BACK[card.verb] ?? 'Undone.', summary: `${PUT_BACK.has(card.verb) ? 'Back in the list, the user undid it' : 'Taken back by the user'}: ${card.line}` }) }),
  }),
  everywhere: ({ card }) => ({
    steps: [{ where: EVERYWHERE, run: () => addEverywhere(card.line) }, ...card.undo.map(takeBack)],
    patch: () => ({ state: 'moved', card: { ...cardFrom({ verb: 'added', scope: EVERYWHERE, line: card.line }), quiet: `Moved from ${card.project}.`, summary: `Moved to Everywhere by the user: ${card.line}` } }),
  }),
  [LEAVE_LIST_AS_IT_IS]: ({ card }) => ({
    steps: [],
    patch: () => ({ state: 'closed', card: settledCard(card, { title: `Not saved: ${card.line}`, quiet: 'The list stays as it is.', summary: `Not saved, the user keeps the list: ${card.line}` }) }),
  }),
};

function pickLine({ card }, picked) {
  return {
    steps: [{ where: card.scope, run: () => addLine(card.scope, { text: card.line, instead: picked }) }],
    patch: (undo) => memoryCard({ ok: true, verb: 'replaced', scope: card.scope, project: card.project, line: card.line, before: picked.text, undo }),
  };
}

export async function pressMemoryCard({ state, card }, choice) {
  if (!card.choices.some(({ value }) => value === choice)) return null;
  const picked = card.offer.find(({ id }) => id === choice);
  const { steps, patch } = picked ? pickLine({ card }, picked) : PRESSES[choice]({ card });
  const { refused, changed, undo } = await runSteps(steps);
  return { patch: refused ? refusedPatch({ state, card }, refused) : patch(undo), changed, refused };
}
