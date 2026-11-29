// test/chat-moments.test.mjs — the chat's moments (ui/public/chat/moments.mjs): which rows make a moment and how its heading,
// description and status read, the track's geometry and keys, and the track's DOM (jsdom with stubbed layout).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { MOMENT_CARD_TYPES, NOT_MOMENT_CARD_TYPES, anchorOf, collectAnchors, trackGeometry, turnsOf, momentTitle, momentDescription, cardStatus, momentStatus,
  currentMoment, stackShift, trackRoom, momentKeyAction, stepTarget, mountMomentTrack } from '../ui/public/chat/moments.mjs';
import { cardTypeNames } from '../src/core/house-brief.mjs';
import { RUN_STATES } from '../src/shared/run-model.mjs';
import { INTENT_LEADS } from '../src/shared/intent-leads.mjs';

const page = new JSDOM('<!doctype html><html><body></body></html>').window.document;
const node = (html = '<div></div>') => { const t = page.createElement('template'); t.innerHTML = html; return t.content.firstElementChild; };
const when = (iso) => (iso ? `at ${iso}` : '');
const of = (item) => anchorOf(item, { when });
const row = (over = {}) => ({ id: 'm1', role: 'assistant', text: '', blocks: [], status: 'done', createdAt: 't', ...over });
const card = (type, state, over = {}) => ({ kind: 'card', id: 'c1', state, card: { ...(type ? { type } : {}), ...over } });
const cardItem = (block, el = node()) => ({ kind: 'card', row: row(), block, el });
const runEl = (state, text) => node(`<div class="ask-card ask-rc"><div class="run-status" data-state="${state}" data-text="${text}"></div></div>`);

// ---- anchorOf ---------------------------------------------------------------------------------------------------

test('anchorOf: only events: your messages and commands are no anchors', () => {
  assert.equal(of({ kind: 'user', row: row({ role: 'user', text: 'Fix the login' }), el: node() }), null);
  assert.equal(of(cardItem(card('command', 'command', { command: 'npm test' }))), null);
});

test('anchorOf: run: tone follows .run-status data-state, line is its data-text', () => {
  const tones = { 'needs-you': 'wait', failed: 'fail', ready: 'ok', 'in-review': 'ok', merged: 'ok', working: 'other', paused: 'other', stopped: 'other' };
  for (const [state, tone] of Object.entries(tones)) {
    const a = of(cardItem(card('progress', 'tracked', { title: 'Add search' }), runEl(state, `${state} line`)));
    assert.deepEqual([a.key, a.kind, a.tone, a.name, a.line], ['c:c1', 'run', tone, 'Add search', `${state} line`], state);
    assert.deepEqual(a.mark, { state, ...RUN_STATES[state] }, state);
  }
});

test('anchorOf: run: before the first paint the line is the kind word, tone other, no mark', () => {
  const a = of(cardItem(card('progress', 'tracked', {})));
  assert.deepEqual([a.name, a.line, a.tone, a.mark], ['Run', 'Run', 'other', null]);
});

test('anchorOf: feature: named by the feature, "Feature" before the first paint', () => {
  const a = of(cardItem(card('progress', 'tracked', { title: 'Run 1', feature: { title: 'Billing' } })));
  assert.deepEqual([a.kind, a.name, a.line], ['feature', 'Billing', 'Feature']);
});

test('anchorOf: run: a started or failed-with-runId run proposal (no card type) is the run card', () => {
  for (const block of [card(null, 'started', { title: 'Add search' }), { ...card(null, 'failed', { title: 'Add search' }), runId: 'r1' }]) {
    const a = of(cardItem(block, runEl('working', 'Working · Plan')));
    assert.deepEqual([a.kind, a.name, a.line], ['run', 'Add search', 'Working · Plan'], block.state);
  }
});

test('anchorOf: proposal kinds: a run proposal (no card type)', () => {
  const p = of(cardItem(card(null, 'proposed', { brief: 'Add search' })));
  assert.deepEqual([p.kind, p.tone, p.name, p.line, p.mark], ['proposed', 'wait', 'Add search', 'Proposed', null]);
  const s = of(cardItem(card(null, 'scheduled', { title: 'Nightly' })));
  assert.deepEqual([s.tone, s.line], ['ok', 'Proposal']);
  const f = of(cardItem(card(null, 'failed', { title: 'Nightly' })));
  assert.deepEqual([f.kind, f.tone], ['failed', 'fail']);
});

test('anchorOf: proposal kinds: every proposing card type', () => {
  const types = ['pull-request', 'run-stop', 'changes', 'route', 'req-change', 'metrics', 'policy', 'proxy', 'away', 'schedule', 'model',
    'web', 'clone', 'project', 'workspace', 'actions', 'mcp', 'workflow', 'agent-draft', 'script-draft', 'script-approval', 'scope-switch', 'environment'];
  for (const type of types) {
    const a = of(cardItem(card(type, 'proposed', { summary: `About ${type}` })));
    assert.deepEqual([a && a.kind, a && a.tone, a && a.name, a && a.line, a && a.mark], ['proposed', 'wait', `About ${type}`, 'Proposed', null], type);
  }
  for (const state of ['applied', 'saved', 'started', 'scheduled', 'answered']) {
    const a = of(cardItem(card('model', state, {})));
    assert.deepEqual([a.tone, a.name, a.line], ['ok', 'Proposal', 'Proposal'], state);
  }
  assert.equal(of(cardItem(card('clone', 'cloning', {}))).tone, 'other');
});

test('anchorOf: workflow-build is a Plan, ship is a Ship with its state', () => {
  const plan = of(cardItem(card('workflow-build', 'proposed', { name: 'Review loop' })));
  assert.deepEqual([plan.kind, plan.tone, plan.name, plan.line, plan.mark], ['plan', 'wait', 'Review loop', 'Plan', null]);
  assert.equal(of(cardItem(card('workflow-build', 'saved', {}))).tone, 'ok');
  const ship = of(cardItem(card('ship', 'proposed', { title: 'Billing' })));
  assert.deepEqual([ship.kind, ship.tone, ship.name, ship.line], ['ship', 'wait', 'Billing', 'Ship']);
  assert.equal(ship.mark.state, 'needs-you');
  const done = of(cardItem(card('ship', 'applied', { feature: { title: 'Billing' } })));
  assert.deepEqual([done.tone, done.name, done.mark.state], ['ok', 'Billing', 'ready']);
});

test('anchorOf: question line Waiting for you · time, answered after', () => {
  const a = of(cardItem(card('question', 'proposed', { question: 'Which database?' })));
  assert.deepEqual([a.kind, a.tone, a.name, a.line, a.mark.state], ['question', 'wait', 'Which database?', 'Waiting for you · at t', 'needs-you']);
  const b = of(cardItem(card('question', 'answered', {})));
  assert.deepEqual([b.tone, b.name, b.line, b.mark.state], ['ok', 'Question', 'Answered · at t', 'ready']);
  const c = of(cardItem(card('question', 'closed', {})));
  assert.deepEqual([c.tone, c.line, c.mark], ['other', 'Not answered · at t', null]);
});

test('anchorOf: failure: a card in a failed state', () => {
  const a = of(cardItem(card('clone', 'failed', { summary: 'Clone repo' })));
  assert.deepEqual([a.kind, a.tone, a.name, a.line, a.mark.state], ['failed', 'fail', 'Clone repo', 'Failed · at t', 'failed']);
});

test('anchorOf: failure: a failed reply is a Failed anchor named by the notice, else the error line, else the stock words', () => {
  const item = (over) => ({ kind: 'reply-error', row: row({ id: 'a1', status: 'error', ...over }), el: node() });
  const n = of(item({ blocks: [{ kind: 'notice', text: 'The endpoint was unreachable.', errorClass: 'network' }], errorMessage: 'ECONNREFUSED' }));
  assert.deepEqual([n.key, n.kind, n.tone, n.name, n.line, n.mark.state],
    ['e:a1', 'failed', 'fail', 'The endpoint was unreachable.', 'Failed · at t', 'failed']);
  assert.equal(of(item({ errorMessage: '\nboom  happened\nstack' })).name, 'boom happened');
  assert.equal(of(item({})).name, 'This turn ended with an error.');
});

test('anchorOf: receipts, files, design cards, notices are not anchors', () => {
  for (const type of [...NOT_MOMENT_CARD_TYPES, 'something-new']) {
    for (const state of ['proposed', 'failed']) assert.equal(of(cardItem(card(type, state, { title: 'x' }))), null, `${type} ${state}`);
  }
  assert.equal(of({ kind: 'notice', row: row(), el: node() }), null);
});

/** Every card type the app declares: what the repo's own scanner finds, plus the type constants of a file that
 *  registers a chat card. The track's own file is left out: it must not vouch for itself. */
function declaredCardTypes() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const found = new Set();
  for (const dir of ['src', 'ui']) {
    for (const rel of readdirSync(`${root}${dir}`, { recursive: true })) {
      const path = `${dir}/${String(rel).replaceAll('\\', '/')}`;
      if (!/\.(mjs|js)$/.test(path) || /\/(node_modules|vendor)\//.test(path)) continue;
      if (path === 'ui/public/chat/moments.mjs' || path === 'src/core/house-brief.mjs') continue;
      const text = readFileSync(`${root}${path}`, 'utf8');
      for (const type of cardTypeNames(text)) found.add(type);
      if (text.includes('registerChatCard(')) for (const m of text.matchAll(/\b[A-Z_]+_TYPE = '([\w-]+)'/g)) found.add(m[1]);
    }
  }
  return [...found].sort();
}

test('every card type the app declares is marked a moment card or not, once', () => {
  assert.deepEqual([...MOMENT_CARD_TYPES].filter((type) => NOT_MOMENT_CARD_TYPES.has(type)), [], 'in both lists');
  assert.deepEqual([...MOMENT_CARD_TYPES, ...NOT_MOMENT_CARD_TYPES].sort(), declaredCardTypes(),
    'add a new card type to MOMENT_CARD_TYPES or NOT_MOMENT_CARD_TYPES in ui/public/chat/moments.mjs, and drop a removed one');
});

test('anchorOf: declined cards drop off, and so does a "Not now" run proposal', () => {
  for (const type of [null, 'progress', 'question', 'model', 'ship', 'workflow-build']) {
    assert.equal(of(cardItem(card(type, 'declined', { title: 'x' }))), null, String(type));
    assert.equal(of(cardItem(card(type, 'dismissed', { title: 'x' }))), null, String(type));
  }
});

test('collectAnchors keeps document order and drops the nulls', () => {
  const items = [
    cardItem(card('question', 'proposed', { question: 'one' })),
    cardItem(card('receipt', 'applied')),
    { kind: 'reply-error', row: row({ status: 'error', errorMessage: 'two' }), el: node() },
  ];
  assert.deepEqual(collectAnchors(items, { when }).map((a) => a.name), ['one', 'two']);
});

// ---- moments: the rules ------------------------------------------------------------------------------------------

const urow = (id, text, blocks = []) => ({ id, role: 'user', text, blocks, status: null, createdAt: 't' });
const arow = (id, text, over = {}) => ({ id, role: 'assistant', text, blocks: [], status: 'done', createdAt: 't', ...over });
const srow = (id, blocks = []) => ({ id, role: 'system', text: '', blocks, status: null, createdAt: 't' });
const eventRow = (id) => urow(id, '[worca event] proposal applied', [{ kind: 'notice', text: 'Applied', synthetic: true }]);
const turn = (rows, user = urow('u1', 'q')) => ({ key: `m:${user.id}`, user, rows });
const block = (id, type, state, over = {}) => ({ kind: 'card', id, state, card: { ...(type ? { type } : {}), ...over } });
const status = (b, el = node()) => cardStatus({ block: b, el });

test('turnsOf: one turn per message you sent', () => {
  const rows = [srow('s0'), urow('u1', 'one'), arow('a1', 'first'), eventRow('e1'), arow('a2', 'second'), srow('s1'), urow('u2', 'two'), arow('a3', 'third')];
  const turns = turnsOf(rows);
  assert.deepEqual(turns.map((t) => [t.key, t.user.id]), [['m:u1', 'u1'], ['m:u2', 'u2']]);
  assert.deepEqual(turns[0].rows.map((r) => r.id), ['a1', 'e1', 'a2', 's1'], 'the reply, the event turn, its reply and the card posted out of turn');
  assert.deepEqual(turns[1].rows.map((r) => r.id), ['a3']);
  assert.equal(turns.some((t) => t.rows.some((r) => r.id === 's0')), false, 'a row before your first message is in no moment');
  assert.deepEqual(turnsOf([]), []);
  assert.deepEqual(turnsOf([srow('s0'), arow('a1', 'hello')]), [], 'a chat with no message of yours has no moment');
});

test('momentTitle: your own words on one line', () => {
  assert.equal(momentTitle(urow('u', 'Fix it.\nNow')), 'Fix it.');
  assert.equal(momentTitle(urow('u', '\n\n  Fix   the \t login  \nplease')), 'Fix the login');
});

test('momentTitle: an intent lead and a leading quote are dropped', () => {
  assert.equal(momentTitle(urow('u', `${INTENT_LEADS.run}\n\nPaginate the search`)), 'Paginate the search');
  assert.equal(momentTitle(urow('u', '> From the plan:\n> use a cursor\n\nWhy a cursor?')), 'Why a cursor?');
  assert.equal(momentTitle(urow('u', `${INTENT_LEADS.run}\n\n> use a cursor\n\nWhy?`)), 'Why?');
});

test('momentTitle: with no words: the file\'s name, then the quote\'s first line, then "Message"', () => {
  const file = (name) => ({ kind: 'attachment', name });
  assert.equal(momentTitle(urow('u', '', [{ kind: 'where', label: 'Runs' }, file('spec.pdf'), file('b.png')])), 'spec.pdf');
  assert.equal(momentTitle(urow('u', '> use a cursor\n> and a limit', [file('spec.pdf')])), 'spec.pdf', 'a file comes before the quote');
  assert.equal(momentTitle(urow('u', '> use a cursor\n> and a limit')), 'use a cursor');
  assert.equal(momentTitle(urow('u', '> From the plan:\n> use a cursor')), 'use a cursor');
  assert.equal(momentTitle(urow('u', '')), 'Message');
  assert.equal(momentTitle(urow('u', INTENT_LEADS.metrics)), 'Message', 'a lead alone is no words of yours');
  assert.equal(momentTitle({ id: 'u', role: 'user' }), 'Message');
});

test('momentDescription: the reply\'s first words, as plain text on one line', () => {
  const t = turn([arow('a1', '`GET /contacts` filters **the whole** table.\n\nWant a run?')]);
  assert.equal(momentDescription(t), 'GET /contacts filters the whole table. Want a run?');
  assert.equal(momentDescription(turn([arow('a1', '```js\nconst a = 1;\n```\n\n- one\n- two')])), 'const a = 1; one two', 'a reply that is only code and a list');
});

test('momentDescription: cut at 320 characters', () => {
  assert.equal(momentDescription(turn([arow('a1', 'x'.repeat(400))])), 'x'.repeat(320));
});

test('momentDescription: the first reply that has text; the row being streamed reads the live text', () => {
  assert.equal(momentDescription(turn([arow('a1', ''), eventRow('e1'), arow('a2', 'second')])), 'second');
  assert.equal(momentDescription(turn([arow('a1', 'first'), eventRow('e1'), arow('a2', 'second')])), 'first', 'an event turn\'s reply never takes the first one\'s place');
  const streaming = turn([arow('a1', '', { status: 'streaming' })]);
  assert.equal(momentDescription(streaming, { live: { messageId: 'a1', text: 'so *far*' }, busy: true, last: true }), 'so far');
  assert.equal(momentDescription(turn([eventRow('e1')])), '', 'a row nobody typed is no reply');
});

test('momentDescription: with no reply text: Working…, the error words, Stopped., or nothing', () => {
  const streaming = turn([arow('a1', '', { status: 'streaming' })]);
  assert.equal(momentDescription(streaming, { live: { messageId: 'a1', text: '' }, busy: true, last: false }), 'Working…', 'the live row is one of its rows');
  assert.equal(momentDescription(turn([]), { live: null, busy: true, last: true }), 'Working…', 'the last turn of a busy chat');
  assert.equal(momentDescription(turn([]), { live: { messageId: 'zz', text: '' }, busy: true, last: false }), '', 'another turn is the busy one');
  const failed = (over) => turn([arow('a1', '', { status: 'error', ...over })]);
  assert.equal(momentDescription(failed({ blocks: [{ kind: 'notice', text: 'The endpoint was unreachable.\nTry again.', errorClass: 'network' }], errorMessage: 'ECONNREFUSED' })),
    'The endpoint was unreachable.');
  assert.equal(momentDescription(failed({ errorMessage: '\nboom  happened\nstack' })), 'boom happened');
  assert.equal(momentDescription(failed({})), 'This turn ended with an error.');
  assert.equal(momentDescription(turn([arow('a1', '', { status: 'stopped' })])), 'Stopped.');
  assert.equal(momentDescription(turn([arow('a1', '')])), '', 'a turn that was all cards');
  assert.equal(momentDescription(turn([])), '');
});

test('cardStatus: run: tone follows .run-status data-state, line is its data-text', () => {
  const tones = { 'needs-you': 'wait', failed: 'fail', ready: 'ok', 'in-review': 'ok', merged: 'ok', working: 'other', paused: 'other', stopped: 'other' };
  for (const [state, tone] of Object.entries(tones)) {
    const s = status(block('c1', 'progress', 'tracked', { title: 'Add search' }), runEl(state, `${state} line`));
    assert.deepEqual([s.tone, s.name, s.line], [tone, 'Add search', `${state} line`], state);
    assert.deepEqual(s.mark, { state, ...RUN_STATES[state] }, state);
  }
});

test('cardStatus: run: before the first paint the line is the kind word, tone other, no mark', () => {
  for (const el of [node(), null]) {
    const s = status(block('c1', 'progress', 'tracked', {}), el);
    assert.deepEqual([s.name, s.line, s.tone, s.mark], ['Run', 'Run', 'other', null]);
  }
  const f = status(block('c1', 'progress', 'tracked', { title: 'Run 1', feature: { title: 'Billing' } }));
  assert.deepEqual([f.name, f.line], ['Billing', 'Feature']);
});

test('cardStatus: run: a started or failed-with-runId run proposal (no card type) is the run card', () => {
  for (const b of [block('c1', null, 'started', { title: 'Add search' }), { ...block('c1', null, 'failed', { title: 'Add search' }), runId: 'r1' }]) {
    const s = status(b, runEl('working', 'Working · Plan'));
    assert.deepEqual([s.name, s.line, s.tone], ['Add search', 'Working · Plan', 'other'], b.state);
  }
});

test('cardStatus: a waiting card always reads "Waiting for you" with the needs-you dot', () => {
  const types = [null, 'pull-request', 'run-stop', 'changes', 'route', 'req-change', 'metrics', 'policy', 'proxy', 'away', 'schedule', 'model',
    'web', 'clone', 'project', 'workspace', 'actions', 'mcp', 'workflow', 'agent-draft', 'script-draft', 'script-approval', 'scope-switch', 'environment',
    'workflow-build', 'ship'];
  for (const type of types) {
    const s = status(block('c1', type, 'proposed', { summary: `About ${type}` }));
    assert.deepEqual([s && s.tone, s && s.line, s && s.mark && s.mark.state], ['wait', 'Waiting for you', 'needs-you'], String(type));
  }
  const q = status(block('c1', 'question', 'proposed', { question: 'Which database?' }));
  assert.deepEqual([q.tone, q.name, q.line, q.mark.state], ['wait', 'Which database?', 'Waiting for you', 'needs-you']);
});

test('cardStatus: names: the card\'s own title, else its kind word', () => {
  assert.equal(status(block('c1', null, 'proposed', { brief: 'Add search\nand more' })).name, 'Add search');
  assert.equal(status(block('c1', 'model', 'proposed', { summary: 'About model' })).name, 'About model');
  assert.equal(status(block('c1', 'model', 'applied', {})).name, 'Proposal');
  assert.equal(status(block('c1', 'workflow-build', 'proposed', { name: 'Review loop' })).name, 'Review loop');
  assert.equal(status(block('c1', 'workflow-build', 'saved', {})).name, 'Plan');
  assert.equal(status(block('c1', 'ship', 'proposed', { title: 'Billing' })).name, 'Billing');
  assert.equal(status(block('c1', 'ship', 'applied', { feature: { title: 'Billing' } })).name, 'Billing');
  assert.equal(status(block('c1', 'ship', 'applied', {})).name, 'Ship');
  assert.equal(status(block('c1', 'question', 'answered', {})).name, 'Question');
});

test('cardStatus: a card that is done keeps its kind word, with no time', () => {
  for (const state of ['applied', 'saved', 'started', 'scheduled', 'answered']) {
    const s = status(block('c1', 'model', state, {}));
    assert.deepEqual([s.tone, s.line, s.mark], ['ok', 'Proposal', null], state);
  }
  assert.deepEqual([status(block('c1', null, 'scheduled', { title: 'Nightly' })).tone, status(block('c1', null, 'scheduled', { title: 'Nightly' })).line], ['ok', 'Proposal']);
  assert.equal(status(block('c1', 'clone', 'cloning', {})).tone, 'other');
  const plan = status(block('c1', 'workflow-build', 'saved', {}));
  assert.deepEqual([plan.tone, plan.line, plan.mark], ['ok', 'Plan', null]);
  const ship = status(block('c1', 'ship', 'applied', {}));
  assert.deepEqual([ship.tone, ship.line, ship.mark.state], ['ok', 'Ship', 'ready']);
});

test('cardStatus: question: Answered after, Not answered when closed', () => {
  const b = status(block('c1', 'question', 'answered', {}));
  assert.deepEqual([b.tone, b.line, b.mark.state], ['ok', 'Answered', 'ready']);
  const c = status(block('c1', 'question', 'closed', {}));
  assert.deepEqual([c.tone, c.line, c.mark], ['other', 'Not answered', null]);
});

test('cardStatus: a card in a failed state reads Failed', () => {
  const a = status(block('c1', 'clone', 'failed', { summary: 'Clone repo' }));
  assert.deepEqual([a.tone, a.name, a.line, a.mark.state], ['fail', 'Clone repo', 'Failed', 'failed']);
  assert.equal(status(block('c1', null, 'failed', { title: 'Nightly' })).tone, 'fail', 'a run proposal that failed with no run');
});

test('cardStatus: the result holds a tone, a name, the state words and a mark, nothing else', () => {
  assert.deepEqual(Object.keys(status(block('c1', 'model', 'proposed', { summary: 'x' }))).sort(), ['line', 'mark', 'name', 'tone']);
  assert.deepEqual(Object.keys(status(block('c1', 'progress', 'tracked', {}), runEl('ready', 'Ready'))).sort(), ['line', 'mark', 'name', 'tone']);
});

test('cardStatus: receipts, files, commands, design cards and an unknown type give null', () => {
  for (const type of [...NOT_MOMENT_CARD_TYPES, 'something-new']) {
    for (const state of ['proposed', 'failed']) assert.equal(status(block('c1', type, state, { title: 'x' })), null, `${type} ${state}`);
  }
});

test('cardStatus: declined and dismissed cards give null', () => {
  for (const type of [null, 'progress', 'question', 'model', 'ship', 'workflow-build']) {
    for (const state of ['declined', 'dismissed']) assert.equal(status(block('c1', type, state, { title: 'x' })), null, `${type} ${state}`);
  }
});

const cardsTurn = (...blocks) => turn([arow('a1', 'ok', { blocks })]);
const everyEl = { cardEl: () => node() };
const APPLIED = block('c1', 'model', 'applied', { summary: 'Add a model' });
const QUESTION = block('c2', 'question', 'proposed', { question: 'Which database?' });
const FAILED = block('c3', 'clone', 'failed', { summary: 'Clone repo' });

test('momentStatus: a waiting card comes first, then a failed one, then the last card', () => {
  const w = momentStatus(cardsTurn(APPLIED, FAILED, QUESTION), everyEl);
  assert.deepEqual([w.tone, w.text, w.line, w.mark.state], ['wait', 'Which database? · Waiting for you', 'Waiting for you', 'needs-you']);
  const f = momentStatus(cardsTurn(FAILED, APPLIED), everyEl);
  assert.deepEqual([f.tone, f.text, f.line, f.mark.state], ['fail', 'Clone repo · Failed', 'Failed', 'failed']);
  const l = momentStatus(cardsTurn(APPLIED, block('c4', 'workflow-build', 'saved', { name: 'Review loop' })), everyEl);
  assert.deepEqual([l.tone, l.text, l.line, l.mark], ['ok', 'Review loop · Plan', 'Plan', null]);
  assert.deepEqual(Object.keys(w).sort(), ['line', 'mark', 'text', 'tone']);
});

test('momentStatus: a waiting card beats a failed reply; a failed reply alone reads Failed', () => {
  const both = momentStatus(turn([arow('a1', '', { status: 'error', blocks: [QUESTION] })]), everyEl);
  assert.deepEqual([both.tone, both.text], ['wait', 'Which database? · Waiting for you']);
  const only = momentStatus(turn([arow('a1', '', { status: 'error' })]), everyEl);
  assert.deepEqual([only.tone, only.text, only.line, only.mark.state], ['fail', 'Failed', 'Failed', 'failed']);
  const after = momentStatus(turn([arow('a1', 'ok', { blocks: [APPLIED] }), arow('a2', '', { status: 'error' })]), everyEl);
  assert.deepEqual([after.tone, after.text], ['fail', 'Failed'], 'a failure comes before a card that is done');
});

test('momentStatus: a run card reads its live state', () => {
  const run = block('r1', 'progress', 'tracked', { title: 'Paginate the search endpoint' });
  const s = momentStatus(cardsTurn(run), { cardEl: (id) => (id === 'r1' ? runEl('ready', 'Ready') : null) });
  assert.deepEqual([s.tone, s.text, s.mark.state], ['ok', 'Paginate the search endpoint · Ready', 'ready']);
});

test('momentStatus: cards are read in the order their row draws them, over every row of the turn', () => {
  const tail = block('c1', 'model', 'applied', { summary: 'tail' });
  const inline = { ...block('c2', 'model', 'applied', { summary: 'inline' }), textAt: 3 };
  assert.equal(momentStatus(turn([arow('a1', 'answer', { blocks: [tail, inline] })]), everyEl).text, 'tail · Proposal', 'the cards inside the answer come first');
  const posted = block('c5', 'model', 'applied', { summary: 'posted' });
  assert.equal(momentStatus(turn([arow('a1', 'answer', { blocks: [tail, inline] }), eventRow('e1'), srow('s1', [posted])]), everyEl).text, 'posted · Proposal');
});

test('momentStatus: a card with no element is absent; no card and no failure gives null', () => {
  assert.equal(momentStatus(cardsTurn(QUESTION), { cardEl: () => null }), null);
  assert.equal(momentStatus(cardsTurn(block('c1', 'model', 'declined', {}), block('c2', 'receipt', 'applied', {})), everyEl), null);
  assert.equal(momentStatus(turn([arow('a1', 'ok')]), everyEl), null);
  assert.equal(momentStatus(turn([]), everyEl), null);
});

// ---- geometry and keys -------------------------------------------------------------------------------------------

test('currentMoment: the last message at or above 80px under the top of the view', () => {
  const offsets = [0, 300, 600, 900];
  const at = (scrollTop, list = offsets) => currentMoment(list, { scrollTop, clientHeight: 200, scrollHeight: 1100 });
  assert.equal(at(0), 0);
  assert.equal(at(230), 1, '300 <= 230 + 80');
  assert.equal(at(219), 0, '300 > 219 + 80');
  assert.equal(at(600), 2);
  assert.equal(at(900), 3, 'the end of the chat: the last moment');
  assert.equal(at(0, [400, 700]), 0, 'none qualifies: the first');
  assert.equal(at(0, []), -1);
  assert.equal(currentMoment(offsets, { scrollTop: 100, clientHeight: 200, scrollHeight: 1100, lead: 200 }), 1, 'the line is a parameter');
});

test('stackShift: a short stack is centred; a long one keeps the current tick in the middle, its ends at the edges', () => {
  assert.deepEqual(stackShift({ count: 7, at: 5, height: 400 }), { y: 158, above: false, below: false });
  assert.deepEqual(stackShift({ count: 100, at: 50, height: 400 }), { y: -406, above: true, below: true });
  assert.deepEqual(stackShift({ count: 100, at: 0, height: 400 }), { y: 0, above: false, below: true });
  assert.deepEqual(stackShift({ count: 100, at: 99, height: 400 }), { y: -800, above: true, below: false });
  assert.deepEqual(stackShift({ count: 100, at: -1, height: 400 }), { y: 0, above: false, below: true }, 'no current tick: the start');
});


test('trackGeometry places ticks by offset, never evenly, clamped to the track', () => {
  const g = trackGeometry({ offsets: [0, 100, 150, 990, 2000, -50], scrollTop: 0, scrollHeight: 1000, clientHeight: 200, trackHeight: 400 });
  assert.deepEqual(g.ticks, [0, 40, 60, 396, 398, 0]);
});

test('trackGeometry: band follows scrollTop and clientHeight, with a minimum height', () => {
  const at = (scrollTop, clientHeight, scrollHeight = 1000) => trackGeometry({ offsets: [], scrollTop, scrollHeight, clientHeight, trackHeight: 400 }).band;
  assert.deepEqual(at(0, 200), { top: 0, height: 80 });
  assert.deepEqual(at(500, 200), { top: 200, height: 80 });
  assert.deepEqual(at(0, 10, 100000), { top: 0, height: 8 });
  assert.deepEqual(at(0, 200, 0), { top: 0, height: 0 });
});

const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
const room = (over = {}) => trackRoom({ winWidth: 1200, convoRect: rect(100, 50, 1000, 700), scrollerRect: rect(100, 102, 1000, 560),
  colRect: rect(220, 102, 760, 2000), dockTop: 662, ...over });

test('trackRoom: 10px from the conversation\'s left edge, from the transcript\'s top to the dock\'s top', () => {
  assert.deepEqual(room(), { show: true, left: 10, top: 52, height: 560 });
});

test('trackRoom hides at 760px, when the column leaves no room on its left, or the height is too small', () => {
  assert.deepEqual(room({ winWidth: 760 }), { show: false });
  assert.equal(room({ winWidth: 761 }).show, true);
  assert.deepEqual(room({ colRect: rect(151, 102, 760, 2000) }), { show: false }, '51px: no room for 10 + 30 + 12');
  assert.equal(room({ colRect: rect(152, 102, 760, 2000) }).show, true);
  assert.deepEqual(room({ dockTop: 102 + 47 }), { show: false });
  assert.equal(room({ dockTop: 102 + 48 }).height, 48);
});

test('momentKeyAction: [ and ] only, never in a field or with a modifier', () => {
  assert.equal(momentKeyAction({ key: '[' }), 'prev');
  assert.equal(momentKeyAction({ key: ']' }), 'next');
  assert.equal(momentKeyAction({ key: '[', inField: true }), null);
  for (const m of ['metaKey', 'ctrlKey', 'altKey']) assert.equal(momentKeyAction({ key: ']', [m]: true }), null, m);
  assert.equal(momentKeyAction({ key: 'a' }), null);
});

test('stepTarget: from the middle of the view, -1 past either end', () => {
  const offsets = [0, 300, 600, 900];
  const view = { mid: 400, top: 300, bottom: 500 };
  assert.equal(stepTarget(offsets, { ...view, dir: 1, last: null }), 2);
  assert.equal(stepTarget(offsets, { ...view, dir: -1, last: null }), 1);
  assert.equal(stepTarget(offsets, { mid: 950, top: 850, bottom: 1050, dir: 1, last: null }), -1);
  assert.equal(stepTarget(offsets, { mid: 0, top: 0, bottom: 100, dir: -1, last: null }), -1);
});

test('stepTarget: the last jump leads while it is on screen, and the middle rules once it is not', () => {
  const offsets = [0, 40, 600, 900];
  assert.equal(stepTarget(offsets, { mid: 100, top: 0, bottom: 200, dir: 1, last: 0 }), 1);
  assert.equal(stepTarget(offsets, { mid: 100, top: 0, bottom: 200, dir: -1, last: 1 }), 0);
  assert.equal(stepTarget(offsets, { mid: 100, top: 0, bottom: 200, dir: -1, last: 0 }), -1);
  assert.equal(stepTarget(offsets, { mid: 700, top: 600, bottom: 800, dir: 1, last: 0 }), 3);
});

// ---- the track's DOM ---------------------------------------------------------------------------------------------

const opened = [];
afterEach(() => { for (const t of opened.splice(0)) { t.track.destroy(); t.window.close(); } });

/** A 1000px chat in a 200px scrollport, `offsets.length` proposals at `offsets` (content px). */
function rig(offsets = [0, 300, 900], { winWidth = 1200, items = null } = {}) {
  const { window } = new JSDOM('<!doctype html><html><body></body></html>');
  const doc = window.document;
  Object.defineProperty(window, 'innerWidth', { value: winWidth, writable: true, configurable: true });
  const observers = [];
  window.ResizeObserver = class { constructor(cb) { this.cb = cb; this.targets = []; this.disconnected = false; observers.push(this); }
    observe(t) { this.targets.push(t); } disconnect() { this.disconnected = true; this.targets = []; } };
  const host = doc.body.appendChild(doc.createElement('div'));
  const scroller = host.appendChild(doc.createElement('div'));
  const column = scroller.appendChild(doc.createElement('div'));
  const dock = host.appendChild(doc.createElement('div'));
  const layout = { dockTop: 662, scrollHeight: 1000 };
  host.getBoundingClientRect = () => rect(100, 50, 1000, 700);
  scroller.getBoundingClientRect = () => rect(100, 102, 1000, 560);
  column.getBoundingClientRect = () => rect(220, 102, 760, 1000);
  dock.getBoundingClientRect = () => rect(100, layout.dockTop, 1000, 88);
  Object.defineProperty(scroller, 'scrollHeight', { get: () => layout.scrollHeight, configurable: true });
  Object.defineProperty(scroller, 'clientHeight', { value: 200, configurable: true });
  const writes = [];
  let top = 0;
  Object.defineProperty(scroller, 'scrollTop', { get: () => top, set: (v) => { writes.push(v); top = v; }, configurable: true });
  const msg = (offset, i) => {
    const el = column.appendChild(doc.createElement('div'));
    const it = { kind: 'card', row: row(), block: { kind: 'card', id: `c${i}`, state: 'proposed', card: { type: 'model', summary: `change ${i}` } }, el, offset };
    el.getBoundingClientRect = () => rect(220, 102 + it.offset - top, 760, 20);
    return it;
  };
  const list = items ? items({ doc, column, rect, top: () => top }) : offsets.map(msg);
  const rafQueue = [];
  const revealed = [];
  const track = mountMomentTrack({ doc, win: window, host, scroller, column, dock, items: () => list,
    reveal: (el) => revealed.push(el), when, now: () => 0, raf: (fn) => rafQueue.push(fn) });
  const flush = () => { while (rafQueue.length) rafQueue.shift()(); };
  const t = { window, doc, host, scroller, column, track, list, layout, observers, rafQueue, revealed, writes, flush,
    scrollTo: (v) => { top = v; }, add: (offset) => { list.push(msg(offset, list.length)); },
    ticks: () => [...track.el.querySelectorAll('button.chat-moment')],
    card: () => track.el.querySelector('.chat-moment-card'),
    over: (n) => n.dispatchEvent(new window.Event('pointerover', { bubbles: true })) };
  opened.push(t);
  track.refresh();
  flush();
  return t;
}

test('the track: a labelled group in the host with a hairline, a hidden band, named ticks placed by offset, one card', () => {
  const t = rig();
  assert.equal(t.track.el.parentNode, t.host);
  assert.deepEqual([t.track.el.className, t.track.el.getAttribute('role'), t.track.el.getAttribute('aria-label'), t.track.el.hidden],
    ['chat-moments', 'group', 'Chat moments', false]);
  assert.ok(t.track.el.querySelector('.chat-moments-line'));
  assert.equal(t.track.el.querySelector('.chat-moments-band').getAttribute('aria-hidden'), 'true');
  assert.deepEqual([t.track.el.style.left, t.track.el.style.top, t.track.el.style.height], ['892px', '68px', '536px']);
  const ticks = t.ticks();
  assert.deepEqual(ticks.map((b) => b.getAttribute('aria-label')), ['change 0, Proposed', 'change 1, Proposed', 'change 2, Proposed']);
  assert.deepEqual(ticks.map((b) => [b.type, b.dataset.tone, b.dataset.key]), [['button', 'wait', 'c:c0'], ['button', 'wait', 'c:c1'], ['button', 'wait', 'c:c2']]);
  assert.deepEqual(ticks.map((b) => b.style.top), ['0px', `${Math.round(0.3 * 536)}px`, `${Math.round(0.9 * 536)}px`]);
  const cards = t.track.el.querySelectorAll('.pp-pop.chat-moment-card');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].getAttribute('role'), 'tooltip');
  assert.equal(t.track.cardOpen(), false);
});

test('fewer than 2 anchors hides the track, and so does a narrow window', () => {
  assert.equal(rig([0]).track.el.hidden, true);
  assert.equal(rig([]).track.el.hidden, true);
  const t = rig([0, 300], { winWidth: 700 });
  assert.equal(t.track.el.hidden, true);
  assert.equal(t.track.step(1), false, 'a hidden track does not step');
  t.window.innerWidth = 1200;
  t.track.refresh();
  t.flush();
  assert.equal(t.track.el.hidden, false);
});

test('refresh coalesces to one frame', () => {
  const t = rig();
  t.track.refresh(); t.track.refresh(); t.track.refresh();
  assert.equal(t.rafQueue.length, 1);
});

test('hover keeps tick nodes, shows one card level with the tick and to its left; leaving hides it', () => {
  const t = rig();
  const before = t.ticks();
  before[1].getBoundingClientRect = () => rect(992, 300, 20, 10);
  t.over(before[1]);
  const card = t.card();
  assert.equal(t.track.cardOpen(), true);
  assert.ok(card.classList.contains('is-open'));
  assert.equal(card.querySelector('.chat-moment-name').textContent, 'change 1');
  assert.equal(card.querySelector('.chat-moment-line').textContent, 'Proposed');
  assert.equal(card.querySelector('.status-dot'), null, 'a proposal has no state mark');
  assert.deepEqual([card.style.left, card.style.top], ['984px', '305px'], 'jsdom gives the card no box of its own');
  t.over(before[2]);
  assert.equal(card.querySelector('.chat-moment-name').textContent, 'change 2');
  assert.deepEqual(t.ticks(), before, 'the same nodes');
  assert.ok(t.ticks().every((n, i) => n === before[i]));
  t.track.el.dispatchEvent(new t.window.Event('pointerleave'));
  assert.equal(t.track.cardOpen(), false);
});

test('focus shows the card, focusout hides it; Esc dismisses the card once', () => {
  const t = rig();
  t.ticks()[0].focus();
  assert.equal(t.track.cardOpen(), true);
  t.ticks()[0].blur();
  assert.equal(t.track.cardOpen(), false);
  t.over(t.ticks()[0]);
  assert.equal(t.track.dismiss(), true);
  assert.equal(t.track.cardOpen(), false);
  assert.equal(t.track.dismiss(), false);
});

test('the card shows the state mark and reads the line again when it opens', () => {
  const t = rig([], { items: ({ doc, column, rect: r }) => [0, 500].map((offset, i) => {
    const el = column.appendChild(doc.createElement('div'));
    el.innerHTML = '<div class="run-status" data-state="working" data-text="Working · Plan"></div>';
    el.getBoundingClientRect = () => r(220, 102 + offset, 760, 20);
    return { kind: 'card', row: row(), block: { kind: 'card', id: `c${i}`, state: 'tracked', card: { type: 'progress', title: `run ${i}` } }, el };
  }) });
  t.list[0].el.firstChild.dataset.text = 'Working · Review';
  t.over(t.ticks()[0]);
  assert.equal(t.card().querySelector('.chat-moment-line').textContent, 'Working · Review');
  assert.equal(t.card().querySelector('.status-dot').dataset.state, 'working');
  assert.equal(t.ticks()[0].getAttribute('aria-label'), 'run 0, Working · Review');
});

test('a tick click reveals its element', () => {
  const t = rig();
  t.ticks()[2].click();
  assert.deepEqual(t.revealed, [t.list[2].el]);
  assert.deepEqual(t.writes, [], 'the track never writes scrollTop');
});

test('roving tabindex: one tab stop, nearest the middle of the view; the arrows move between ticks', () => {
  const t = rig([0, 300, 900]);
  const stops = () => t.ticks().map((b) => b.tabIndex);
  assert.deepEqual(stops(), [0, -1, -1]);
  t.scrollTo(250);
  t.track.paintBand();
  assert.deepEqual(stops(), [-1, 0, -1]);
  t.ticks()[1].focus();
  const arrow = (k) => { const e = new t.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }); t.doc.activeElement.dispatchEvent(e); return e; };
  assert.equal(arrow('ArrowDown').defaultPrevented, true);
  assert.equal(t.doc.activeElement, t.ticks()[2]);
  assert.deepEqual(stops(), [-1, -1, 0]);
  arrow('ArrowDown');
  assert.equal(t.doc.activeElement, t.ticks()[2], 'stops at the end');
  arrow('ArrowUp'); arrow('ArrowUp');
  assert.equal(t.doc.activeElement, t.ticks()[0]);
  t.scrollTo(800);
  t.track.paintBand();
  assert.deepEqual(stops(), [0, -1, -1], 'the focused tick keeps the tab stop');
});

test('scroll moves only the band', () => {
  const t = rig();
  const band = () => t.track.el.querySelector('.chat-moments-band').style;
  const before = t.ticks();
  const html = before.map((b) => `${b.style.top}|${b.getAttribute('aria-label')}`);
  assert.equal(band().top, '0px');
  t.scrollTo(500);
  t.track.paintBand();
  assert.equal(band().top, '268px');
  assert.equal(band().height, '107.2px');
  assert.ok(t.ticks().every((n, i) => n === before[i]));
  assert.deepEqual(t.ticks().map((b) => `${b.style.top}|${b.getAttribute('aria-label')}`), html);
  assert.deepEqual(t.writes, []);
});

test('ticks change only when the signature does, keyed: a kept anchor keeps its node, its focus and its card', () => {
  const t = rig();
  const before = t.ticks();
  t.track.refresh(); t.flush();
  assert.ok(t.ticks().every((n, i) => n === before[i]), 'same signature, same nodes');
  before[1].focus();
  t.add(950);
  t.layout.scrollHeight = 2000;
  t.track.refresh(); t.flush();
  const after = t.ticks();
  assert.equal(after.length, 4);
  assert.ok(before.every((n, i) => after[i] === n));
  assert.equal(after[1].style.top, `${Math.round(0.15 * 536)}px`);
  assert.equal(t.doc.activeElement, after[1]);
  assert.equal(t.track.cardOpen(), true);
  t.list.splice(1, 1);
  t.track.refresh(); t.flush();
  assert.deepEqual(t.ticks(), [after[0], after[2], after[3]]);
  assert.equal(t.track.cardOpen(), false, 'the card goes with its anchor');
});

test('step jumps to the next and previous anchor from the view, and from the last jump', () => {
  const t = rig([0, 40, 600, 900]);
  assert.equal(t.track.step(-1), true);
  assert.equal(t.revealed.at(-1), t.list[1].el, 'the last one above the middle (100)');
  assert.equal(t.track.step(-1), true);
  assert.equal(t.revealed.at(-1), t.list[0].el, 'from the last jump, still on screen');
  assert.equal(t.track.step(-1), false);
  assert.equal(t.track.step(1), true);
  assert.equal(t.revealed.at(-1), t.list[1].el);
  assert.deepEqual(t.writes, []);
});

test('a data-state change or a host resize refreshes the ticks', async () => {
  const t = rig();
  const ro = t.observers[0];
  assert.deepEqual(ro.targets, [t.host, t.scroller, t.column]);
  const dot = t.list[0].el.appendChild(t.doc.createElement('span'));
  await new Promise((r) => setTimeout(r, 0));
  t.flush();
  dot.setAttribute('data-state', 'failed');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(t.rafQueue.length, 1, 'the MutationObserver asked for a refresh');
  t.list[0].offset = 100;
  t.flush();
  assert.equal(t.ticks()[0].style.top, '54px');
  t.list[0].offset = 200;
  ro.cb([]);
  t.flush();
  assert.equal(t.ticks()[0].style.top, '107px', 'the ResizeObserver asked for a refresh');
});

test('destroy removes the track and disconnects both observers', async () => {
  const t = rig();
  t.track.destroy();
  assert.equal(t.track.el.isConnected, false);
  assert.equal(t.observers[0].disconnected, true);
  t.column.appendChild(t.doc.createElement('span')).setAttribute('data-state', 'x');
  await new Promise((r) => setTimeout(r, 0));
  t.track.refresh();
  assert.equal(t.rafQueue.length, 0);
});

test('mounts without ResizeObserver or MutationObserver', () => {
  const { window } = new JSDOM('<!doctype html><html><body></body></html>');
  const doc = window.document;
  const div = () => doc.body.appendChild(doc.createElement('div'));
  const track = mountMomentTrack({ doc, win: { innerWidth: 1200 }, host: div(), scroller: div(), column: div(), dock: div(),
    items: () => [], reveal() {}, when, now: () => 0, raf: (fn) => fn() });
  track.refresh();
  assert.equal(track.el.hidden, true);
  track.destroy();
  window.close();
});
