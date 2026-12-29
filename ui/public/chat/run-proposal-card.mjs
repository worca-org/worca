import { registerChatCard } from './extensions.mjs';
import { button, h } from '../dom.mjs';
import { icon } from '../icons.mjs';
import { renderStatusDot } from '../status-dot.mjs';
import { createRunLineRow } from './run-line-row.mjs';
import { openBranchTree } from './branch-tree.mjs';
import { gitOn } from '../git-gate.mjs';
import { projectKind } from '../run-kind.mjs';
import { actionError } from '../action-errors.mjs';
import { sourceRefNote } from '../branch-sync.mjs';
import { execEnvLabel } from '../exec-envs.mjs';
import { engineLabel } from '../../../src/shared/engine-switch.mjs';
import { cardTarget, namedOf, runBodyFromCard, scheduleFieldsOf, workflowIdOf } from '../../../src/shared/run-card-body.mjs';
import { SCAN_SIZES } from '../../../src/shared/hindsight.mjs';
import { planInputOfCard } from '../../../src/shared/plan-input.mjs';
import { proposalChips, shownChips } from '../../../src/shared/run-card-chips.mjs';
import { scheduleShortText, workflowStepNames, splitBranchTail } from '../../../src/shared/run-card-words.mjs';
import { SOURCE_BRANCH_TEXT, fixedBranchLabel, soleBranchPick } from '../../../src/shared/chat-source-branch.mjs';
import { NO_PROJECT_KEY, NO_PROJECT_NAME, NEEDS_REPO_NOTE } from '../../../src/shared/no-project.mjs';
import { formatInstant } from '../../../src/shared/schedule/recurrence.mjs';
import { tagsProblemText } from '../../../src/shared/tag-dimensions.mjs';
import { RUN_STATES } from '../../../src/shared/run-model.mjs';
import { capabilitiesOf } from '../../../src/shared/workflow-capabilities.mjs';
import { isObj } from '../../../src/shared/is.mjs';
import { andList } from '../../../src/shared/text.mjs';

export const RUN_PROPOSAL_BUILDER = 'run-proposal';
export const SEQUENCE_CARD_TYPE = 'run-sequence';

let registeredControls = null;

export function registerRunProposalCard({ controls = null } = {}) {
  registeredControls = controls && typeof controls === 'object' ? controls : null;
  registerChatCard(RUN_PROPOSAL_BUILDER, buildRunProposalCard);
  registerChatCard(SEQUENCE_CARD_TYPE, buildRunSequenceCard);
}

const BRIEF_MORE_CHARS = 140;
const MAX_STEP_DOTS = 8;
const NETWORK_NEXT = 'Once the connection is back, check the Runs page before you try again.';
const LINE_ACT = Object.freeze({ dismissed: 'Undo', superseded: 'See newer', scheduled: 'Edit' });
const LINE_WORD = Object.freeze({ dismissed: 'Declined', superseded: 'Superseded', failed: 'Not started' });

const upperFirst = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
const scheduleZone = (sch) => (sch && ((sch.rule && sch.rule.tz) || sch.timeZone)) || browserZone();
const startingNow = (block) => Boolean(block) && block.state === 'proposed' && Boolean(block.starting);
const heldWhy = (block) => (block && isObj(block.held) && typeof block.held.why === 'string' ? block.held.why.trim() : '');
const startingMark = (doc) => renderStatusDot(doc, { state: 'starting', ...RUN_STATES.starting });
export function lineKindOf(block) {
  const state = block && block.state;
  if (state === 'started' || (state === 'failed' && block.runId) || startingNow(block)) return 'started';
  if (state === 'failed' || state === 'dismissed' || state === 'superseded' || state === 'scheduled') return state;
  return null;
}
const isScheduled = (card) => Boolean(card.schedule && ['once', 'repeat', 'after'].includes(card.schedule.kind));
const scansRuns = (card) => capabilitiesOf(workflowIdOf(card)).scansRuns;
const chainsOnPrevious = (card) => Boolean(card.schedule && card.schedule.kind === 'after' && card.schedule.sourceFromPrevious);

function targetQuery(card) {
  const t = cardTarget(card);
  if (t === 'workspace' && card.workspaceId) return { workspaceId: card.workspaceId };
  if (t === 'project' && card.projectDir) return { projectDir: card.projectDir };
  return {};
}

function refusalLine(what, lost, r) {
  if (r && r.cause !== undefined) {
    const e = actionError(what, r.cause, { lost, lostNext: NETWORK_NEXT });
    return `${e.title}: ${e.detail}`;
  }
  return String((r && r.error) || '');
}

const pickText = (pick) => (pick.from === 'remote' ? `${pick.remote || 'origin'}/${pick.name}` : pick.name);
const pickStart = (pick) => ({ sourceBranch: pick.name, ...(pick.from === 'remote' ? { syncBeforeStart: true } : {}) });
function namesBranch(text, name) {
  if (!text || !name) return false;
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9_/-])${esc}($|[^A-Za-z0-9_/-])`).test(text);
}

const GRAPH_OPEN = '<svg width="14" height="44" viewBox="0 0 14 44" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">';
const DOT = '<circle r="2" fill="currentColor" stroke="none" ';
const BRANCH_GRAPHS = Object.freeze({
  fork: `${GRAPH_OPEN}<path class="rpc-graph-spine" d="M3.5 12v30"></path>`
    + '<path class="rpc-graph-branch" d="M3.5 13c0 6 7 5 7 11v8"></path>'
    + `${DOT}cx="3.5" cy="10"></circle>${DOT}cx="10.5" cy="34"></circle></svg>`,
  merge: `${GRAPH_OPEN}<path class="rpc-graph-spine" d="M3.5 12v20"></path>`
    + '<path class="rpc-graph-branch" d="M3.5 12c0 4 7 2.5 7 6.5v7c0 4-7 2.5-7 6.5"></path>'
    + `${DOT}cx="3.5" cy="10"></circle>${DOT}cx="3.5" cy="34"></circle></svg>`,
});

function createBranchBlock({ doc, ctx, projectDir, isIdle, onPick }) {
  const make = (tag, cls, text) => h(doc, tag, cls, text);
  const el = make('div', 'rpc-branch');
  const fromRow = make('div', 'rpc-branch-row is-from');
  const toRow = make('div', 'rpc-branch-row is-to');
  const from = make('span', 'rpc-branch-from');
  const to = make('span', 'sr-only', ' to ');
  const pick = make('button', 'rpc-pick-branch');
  pick.type = 'button';
  pick.setAttribute('aria-haspopup', 'dialog');
  pick.setAttribute('aria-expanded', 'false');
  pick.addEventListener('click', () => { void open(); });
  const graph = make('span', 'rpc-branch-graph');
  graph.setAttribute('aria-hidden', 'true');
  el.appendChild(fromRow);
  let lone = null;
  let local = null;
  let menu = null;
  let opening = false;
  let inUse = null;
  const read = (...opts) => (typeof ctx.branchesOf === 'function'
    ? Promise.resolve().then(() => ctx.branchesOf(projectDir, ...opts)).catch(() => null) : Promise.resolve(null));
  function branches() {
    if (!local) {
      const mine = read().then((b) => { if ((!b || b.status === 'failed') && local === mine) local = null; return b; });
      local = mine;
    }
    return local;
  }
  const showing = () => Boolean(menu) && menu.el.isConnected;
  function close() { if (showing()) menu.close(); menu = null; }
  async function open() {
    if (opening || !isIdle()) return;
    if (showing()) { close(); return; }
    opening = true;
    try {
      const remote = read({ fresh: true }).then((b) => (b && b.remote) || null);
      const b = await branches();
      if (!isIdle() || !pick.isConnected) return;
      const names = b && Array.isArray(b.branches) ? b.branches : [];
      menu = openBranchTree({ doc, anchor: pick, local: names, current: b && b.current && b.current !== 'HEAD' ? b.current : null, remote,
        picked: inUse, localNote: b && b.status === 'empty' ? SOURCE_BRANCH_TEXT.empty : SOURCE_BRANCH_TEXT.failed, onPick });
    } finally { opening = false; }
  }
  return {
    el,
    branches,
    close,
    paint({ source, canPick, needed = false, dest = null, merges = false, tip = '', inUse: use = null }) {
      inUse = use;
      from.textContent = source;
      if (canPick) {
        if (from.parentNode !== pick) pick.replaceChildren(from, icon(doc, 'chevron-down', 12, 'ic rpc-pick-arrow'));
        pick.classList.toggle('is-needed', needed);
        if (needed) pick.removeAttribute('aria-label'); else pick.setAttribute('aria-label', `Source branch: ${source}. Change`);
      } else close();
      const shown = canPick ? pick : from;
      const alone = !dest;
      if (shown.parentNode !== fromRow || alone !== lone) fromRow.replaceChildren(...(alone ? [icon(doc, 'git', 14)] : []), shown);
      lone = alone;
      if (dest) {
        const shape = merges ? 'merge' : 'fork';
        if (graph.dataset.shape !== shape) { graph.dataset.shape = shape; graph.innerHTML = BRANCH_GRAPHS[shape]; }
        if (graph.parentNode !== el) el.prepend(graph);
        toRow.replaceChildren(to, dest);
        if (toRow.parentNode !== el) el.appendChild(toRow);
      } else { graph.remove(); toRow.remove(); }
      el.title = tip;
    },
  };
}

export async function prefillFromProposal(block, ctx, { sourceBranch = '', scanRuns = null } = {}) {
  const card = (block && block.card) || {};
  const scans = scansRuns(card);
  const threadId = typeof ctx.threadId === 'function' ? ctx.threadId() : undefined;
  const reqs = !card.source && !scans && typeof ctx.requirementsFor === 'function' ? (ctx.requirementsFor(block.id) || []) : [];
  const target = cardTarget(card) || 'project';
  const p = { target, workflowId: workflowIdOf(card) };
  if (namedOf(card).includes('guardrails') && card.guardrailsId) p.guardrailsId = card.guardrailsId;
  else {
    const d = typeof ctx.runDefaults === 'function' ? await ctx.runDefaults(targetQuery(card)) : null;
    if (d && d.guardrails) p.guardrailsId = d.guardrails;
  }
  p.prompt = scans ? '' : String(card.brief || '');
  p.title = card.title || '';
  if (target !== 'none') p.featureBranch = card.featureBranch || '';
  if (scans) p.scanRuns = scanRuns ?? card.scanRuns;
  p.engine = card.engine || null;
  p.execEnv = card.execEnv || null;
  if (card.sameAsSource === true) p.sameAsSource = true;
  if (Array.isArray(card.tags) && card.tags.length) p.tags = card.tags.slice();
  if (target === 'workspace') {
    p.workspaceId = card.workspaceId;
    p.sourceBranch = card.sourceBranch || sourceBranch || '';
    if (isObj(card.sourceBranchByKey)) p.sourceBranchByKey = { ...card.sourceBranchByKey };
  } else if (target === 'project') {
    p.sourceBranch = sourceBranch || card.sourceBranch || '';
    p.projectDir = card.projectDir;
  }
  const files = Array.isArray(card.attachments) ? card.attachments.filter((a) => a && a.id) : [];
  if (files.length && typeof ctx.cardExtras === 'function') {
    const ex = await ctx.cardExtras(files, threadId);
    if (ex && ex.error) throw new Error(ex.error);
    if (ex && Array.isArray(ex.extras) && ex.extras.length) p.extras = ex.extras;
  }
  const sent = runBodyFromCard(card, { threadId, cardId: block.id }) || {};
  if (isObj(card.preset) && card.preset.id) {
    p.presetId = card.preset.id;
    const over = {};
    for (const k of ['workflowId', 'guardrailsId', 'engine', 'execEnv', 'tags', 'sourceBranch', 'sourceBranchByKey', 'featureBranch', 'sameAsSource']) {
      if (sent[k] !== undefined) over[k] = Array.isArray(sent[k]) ? sent[k].slice() : isObj(sent[k]) ? { ...sent[k] } : sent[k];
    }
    if (target === 'project' && sourceBranch) over.sourceBranch = sourceBranch;
    p.overPreset = over;
  }
  else if (sent.overlay && isObj(sent.overlay.nodes)) {
    p.rerun = { runId: null, label: null, setup: { workflowId: p.workflowId, overlay: { nodes: sent.overlay.nodes } },
      broken: [], missing: [], extrasLost: false, restored: [], lost: [] };
  }
  if (isObj(sent.pr)) p.pr = { ...sent.pr };
  const schedule = scheduleFieldsOf(card.schedule);
  if (schedule) p.schedule = schedule;
  if (reqs.length) p.requirements = reqs.map((r) => ({ ...r }));
  const plan = isObj(card.plan) ? card.plan : null;
  if (plan) {
    p.plan = planInputOfCard(plan);
    p.planShow = { name: String(plan.name || ''), ...(plan.from === 'run' && plan.runTitle ? { runTitle: plan.runTitle } : {}) };
  }
  if (typeof threadId === 'string' && threadId && block && block.id) p.askLink = { threadId, cardId: block.id };
  return p;
}

export function createCardHolds() {
  const holds = new Map();
  const parked = new Map();
  return {
    get: (id) => holds.get(id) || null,
    take(id, which) { const h = { id, which, done: false, owner: null }; holds.set(id, h); parked.delete(id); return h; },
    release(h) { if (h && holds.get(h.id) === h) holds.delete(h.id); },
    releaseId(id) { holds.delete(id); parked.delete(id); },
    park(id, r) { parked.set(id, r); },
    takeParked(id) { const r = parked.get(id); parked.delete(id); return r; },
    serverCopy(seen) { for (const h of holds.values()) if (h.done && !h.ending && seen(h.id)) h.ending = true; },
    settleEnding() {
      for (const h of [...holds.values()]) {
        if (!h.ending) continue;
        holds.delete(h.id);
        if (typeof h.ended === 'function') h.ended();
      }
    },
  };
}

function createProposalShell({ block, ctx, controls, cls, label, state = {}, kindOf, titleText, paintBranch, extraLine, replaced, chipsOf,
  blocked, startLabel, startSaid, send, forced, refusalText, row, scheduled = null, undoFocus = false, onAnswered = () => {}, relayout }) {
  const { doc } = ctx;
  const make = (tag, c, text) => h(doc, tag, c, text);
  const holds = ctx.cardHolds || createCardHolds();
  const picks = ctx.cardPicks instanceof Map ? ctx.cardPicks : new Map();
  const st = { cur: block, dead: false, starting: false, declining: false, opening: false, refusal: '', forced: null,
    pick: picks.get(block.id) || null, gate: undefined, defaults: undefined, current: '', ...state };

  const root = make('article', cls);
  root.dataset.state = String(block.state || 'proposed');
  root.dataset.cardId = block.id;
  root.setAttribute('aria-label', label);
  const full = make('div', 'rpc-full');
  root.appendChild(full);
  const branchBlock = createBranchBlock({ doc, ctx, projectDir: ((block && block.card) || {}).projectDir,
    isIdle: () => !st.dead && !st.starting, onPick: setPick });
  const extra = make('p', 'rpc-extra');
  const actions = make('div', 'rpc-actions');
  const chips = make('span', 'rpc-chips');
  chips.setAttribute('role', 'list');
  chips.setAttribute('aria-label', 'Changed from the defaults');
  const answer = make('span', 'rpc-answer');
  const decline = button(doc, 'Decline', { size: 'sm', variant: 'quiet', cls: 'rpc-decline', onClick: pressDecline });
  const start = button(doc, null, { size: 'sm', variant: 'primary', cls: 'rpc-start', onClick: pressStart });
  const startWords = make('span', 'rpc-start-label');
  const progress = make('span', 'rpc-progress');
  progress.setAttribute('aria-hidden', 'true');
  start.append(startWords, progress);
  answer.append(decline, start);
  actions.appendChild(answer);

  const need = (fn, ...a) => (typeof ctx[fn] === 'function' ? Promise.resolve().then(() => ctx[fn](...a)).catch(() => null) : Promise.resolve(null));
  function setPick(pick) {
    st.pick = pick || null;
    if (st.pick) { picks.set(block.id, st.pick); st.forced = null; } else picks.delete(block.id);
    paint();
  }

  function extraNow() {
    if (st.refusal) return { text: st.refusal, tone: 'warn', status: true };
    const why = st.starting ? '' : heldWhy(st.cur);
    if (why && !replaced(why)) return { text: why, tone: 'warn' };
    return extraLine();
  }
  function paintExtra() {
    const x = extraNow();
    if (!x) { extra.remove(); return; }
    extra.className = `rpc-extra ${x.tone === 'note' ? 'is-note' : 'is-warn'}`;
    if (x.status) extra.setAttribute('role', 'status'); else extra.removeAttribute('role');
    extra.replaceChildren(icon(doc, x.tone === 'note' ? 'info' : 'alert', 14), make('span', null, x.text));
    if (!extra.isConnected) actions.before(extra);
  }
  function paintChips() {
    const list = chipsOf();
    if (!list.length) { chips.remove(); return; }
    chips.replaceChildren(...list.map((c) => {
      const chip = make('span', 'badge grey rpc-chip');
      chip.setAttribute('role', 'listitem');
      if (c.title) chip.title = c.title;
      if (c.icon) chip.appendChild(icon(doc, c.icon, 12));
      chip.append(c.label);
      return chip;
    }));
    if (!chips.isConnected) answer.before(chips);
  }
  function paintStart() {
    startWords.textContent = startLabel();
    start.toggleAttribute('data-busy', st.starting);
    if (st.starting || blocked()) start.setAttribute('aria-disabled', 'true');
    else start.removeAttribute('aria-disabled');
  }
  function paint() {
    if (st.dead || kindOf(st.cur)) return;
    root.dataset.state = st.starting ? 'starting' : String(st.cur.state || 'proposed');
    paintBranch();
    paintExtra();
    paintChips();
    paintStart();
  }

  function settle(hold, r) {
    if (r && r.ok) { hold.done = true; return; }
    if (holds.get(block.id) !== hold) return;
    holds.release(hold);
    if (!(typeof hold.owner === 'function' && hold.owner(hold.which, r))) holds.park(block.id, { which: hold.which, r });
  }
  function ended() {
    if (st.dead || kindOf(st.cur)) return;
    st.starting = false;
    st.declining = false;
    paint();
  }
  function refused(which, r) {
    if (st.dead) return false;
    if (which === 'decline') {
      st.declining = false;
      const e = actionError('decline the proposal', r && r.cause, { lost: 'The proposal may not have been declined' });
      st.refusal = `${e.title}: ${e.detail}`;
    } else if (r && r.code === 'source-branch-required') {
      st.starting = false;
      st.pick = null;
      picks.delete(block.id);
      st.forced = forced(r);
    } else {
      st.starting = false;
      st.refusal = refusalText(r);
    }
    paint();
    return true;
  }
  function hold(which, flag) {
    const taken = holds.take(block.id, which);
    taken.owner = refused;
    taken.ended = ended;
    st[flag] = true;
    st.refusal = '';
    paint();
    return taken;
  }
  const busy = () => st.dead || st.starting || st.declining || st.opening;
  async function pressStart() {
    if (busy() || blocked()) return;
    const taken = hold('start', 'starting');
    ctx.announce(startSaid);
    settle(taken, await send());
  }
  async function pressDecline() {
    if (busy()) return;
    const taken = hold('decline', 'declining');
    let r;
    try { await ctx.postCard(block, { state: 'dismissed' }); r = { ok: true }; } catch (err) { r = { ok: false, cause: err }; }
    settle(taken, r);
    if (r.ok && !st.dead) ctx.announce('Proposal declined');
  }

  const ln = { el: null, kind: null, starting: false, mark: null, word: null, title: null, act: null, row: null, error: '',
    undoing: false, undoAt: undefined };
  const win = ctx.win || (typeof window !== 'undefined' ? window : null);
  function linkOf() { return typeof ctx.runLinkFor === 'function' ? ctx.runLinkFor({ cardId: st.cur.id }) : null; }
  function stopFollow() {
    if (ln.row) ln.row.destroy();
    ln.row = null;
  }
  function buildLine(kind) {
    const old = ln.el;
    if (ln.row) stopFollow();
    Object.assign(ln, { kind, starting: startingNow(st.cur), error: '', mark: null, word: null, title: null, act: null });
    const made = kind === 'started' ? row() : null;
    if (made) {
      ln.row = createRunLineRow({ doc, win, ctx, controls, ...made, link: linkOf(), title: titleText(), untilFinished: true, now: ctx.now });
      ln.el = ln.row.el;
      ln.act = ln.el.querySelector('.rpc-line-act');
    } else {
      ln.el = make('p', 'rpc-line');
      ln.el.dataset.line = kind;
      if (kind === 'scheduled') ln.mark = icon(doc, 'schedule', 14);
      if (kind === 'started') { ln.mark = startingMark(doc); ln.el.dataset.state = 'starting'; }
      ln.word = make('span', 'rpc-line-word');
      ln.title = make('span', 'rpc-line-title');
      ln.act = LINE_ACT[kind] ? button(doc, LINE_ACT[kind], { cls: 'link-btn rpc-line-act', onClick: pressLine }) : null;
      ln.el.replaceChildren(...[ln.mark, ln.word, ln.title, ln.act].filter(Boolean));
    }
    if (old && old.parentNode === root) old.replaceWith(ln.el);
    else root.appendChild(ln.el);
  }
  function paintLine() {
    const kind = kindOf(st.cur);
    if (!kind || st.dead) return;
    if (ln.kind !== kind || ln.starting !== startingNow(st.cur)) buildLine(kind);
    if (ln.row) {
      ln.row.update({ link: linkOf(), block: st.cur, title: titleText() });
      return;
    }
    const word = kind === 'started' ? 'Starting' : kind === 'scheduled' ? scheduled.word() : LINE_WORD[kind];
    ln.el.dataset.text = word;
    if (ln.word.textContent !== word) ln.word.textContent = word;
    const name = titleText();
    if (ln.title.textContent !== name) ln.title.textContent = name;
    const tip = ln.error || (kind === 'failed' ? String(st.cur.error || '') : '');
    if (tip) ln.el.title = tip; else ln.el.removeAttribute('title');
  }
  async function pressLine() {
    const kind = ln.kind;
    if (st.dead || !kind) return;
    if (kind === 'superseded') {
      if (st.cur.supersededBy && typeof ctx.revealCard === 'function') ctx.revealCard(st.cur.supersededBy);
    } else if (kind === 'scheduled') scheduled.open();
    else if (kind === 'dismissed') await undo();
  }
  async function undo() {
    if (ln.undoing) return;
    ln.undoing = true;
    if (undoFocus) ln.undoAt = doc.activeElement;
    try {
      await ctx.postCard(st.cur, { state: 'proposed' });
    } catch (err) {
      ln.undoAt = undefined;
      if (st.dead) return;
      let text;
      if (err && err.status) text = String(err.message || '');
      else { const e = actionError('undo the decline', err, { lost: 'The decline may not have been undone' }); text = `${e.title}: ${e.detail}`; }
      ctx.announce(text);
      if (kindOf(st.cur) === 'dismissed') { ln.error = text; paintLine(); }
    } finally {
      ln.undoing = false;
    }
  }
  let focusWithin = false;
  root.addEventListener('focusin', () => { focusWithin = true; });
  root.addEventListener('focusout', (e) => { if (e.relatedTarget && !root.contains(e.relatedTarget)) focusWithin = false; });
  function focusOwn(target) {
    const go = () => {
      if (st.dead || !target.isConnected) return;
      const a = doc.activeElement;
      if (a && a !== doc.body && !root.contains(a)) return;
      target.focus();
    };
    if (root.isConnected) go(); else queueMicrotask(go);
  }
  function renderView() {
    const kind = kindOf(st.cur);
    const a = doc.activeElement;
    const hadFocus = Boolean(a && a !== doc.body && root.contains(a)) || (focusWithin && (!a || a === doc.body));
    const before = ln.kind;
    if (kind !== 'started') stopFollow();
    if (!kind) {
      if (ln.el) { ln.el.remove(); ln.el = null; ln.kind = null; }
      full.hidden = false;
      paint();
      const at = ln.undoAt;
      ln.undoAt = undefined;
      const now = doc.activeElement;
      if (before && (hadFocus || (at !== undefined && (!now || now === doc.body || now === at || !now.isConnected)))) focusOwn(start);
      return;
    }
    st.starting = false;
    st.declining = false;
    st.refusal = '';
    st.pick = null;
    picks.delete(block.id);
    holds.releaseId(block.id);
    branchBlock.close();
    full.hidden = true;
    root.removeAttribute('data-expanded');
    onAnswered();
    root.dataset.state = startingNow(st.cur) ? 'starting' : String(st.cur.state);
    paintLine();
    if (hadFocus && before !== kind) {
      if (!ln.act) root.tabIndex = -1;
      focusOwn(ln.act || root);
    }
  }

  const handle = {
    statesInPlace: true,
    blockChanged(next) {
      if (st.dead || !next) return;
      st.cur = next;
      renderView();
    },
    tick() { if (!st.dead && ln.row) ln.row.update({ link: linkOf(), tick: true }); },
    linkChanged(reread = false) { if (!st.dead && ln.row) ln.row.update({ link: linkOf(), reread: !!reread }); },
    relayout,
  };
  function begin() {
    if (kindOf(st.cur)) renderView();
    else {
      const held = holds.get(block.id);
      if (held) {
        if (held.which === 'start') st.starting = true; else st.declining = true;
        held.owner = refused;
        held.ended = ended;
      }
      const late = holds.takeParked(block.id);
      if (late) refused(late.which, late.r);
      paint();
    }
    return {
      el: root,
      handle,
      dispose() {
        st.dead = true;
        stopFollow();
        branchBlock.close();
      },
    };
  }
  return { st, root, full, actions, branchBlock, need, setPick, paint, begin };
}

export function buildRunProposalCard(block, ctx, controls = registeredControls) {
  const { doc } = ctx;
  const card = (block && block.card) || {};
  const target = cardTarget(card);
  const scheduled = isScheduled(card);
  const scans = scansRuns(card);
  const make = (tag, cls, text) => h(doc, tag, cls, text);
  const idleLabel = scheduled ? `Schedule · ${scheduleShortText(card.schedule, (card.schedule.rule && card.schedule.rule.tz) || browserZone())}` : 'Start';
  const shell = createProposalShell({ block, ctx, controls, cls: 'rpc-card', label: `Run proposal: ${card.title || ''}`,
    state: { options: null, tags: null, folder: false },
    kindOf: lineKindOf, titleText, paintBranch: scans ? paintScanRuns : paintBranch, extraLine, replaced, chipsOf, blocked,
    startLabel: () => (st.starting ? (scheduled ? 'Scheduling…' : 'Starting…') : idleLabel),
    startSaid: scheduled ? 'Scheduling the run' : 'Starting the run', send,
    forced: (r) => (Array.isArray(r.members) ? r.members : []),
    refusalText: (r) => (r && r.plain ? String(r.error)
      : scheduled ? refusalLine('schedule the run', 'The run may not have been scheduled', r) : refusalLine('start the run', 'The run may not have started', r)),
    row: () => (startingNow(st.cur) ? null : { ident: rowIdent() }),
    scheduled: { word: () => `Scheduled · ${whenText()}`, open: openSchedule },
    undoFocus: true, relayout });
  const { st, root, full, actions, branchBlock, need, paint, setPick } = shell;

  const title = make('p', 'rpc-title', card.title || '');
  title.title = card.title || '';
  full.appendChild(title);

  let brief = null;
  let more = null;
  let sizes = null;
  const plan = isObj(card.plan) ? card.plan : null;
  if (card.source && card.source.type === 'plugin') {
    const line = make('p', 'rpc-issue');
    const id = String(card.source.taskId || '');
    const chip = make('span', 'badge grey rpc-chip');
    chip.append(icon(doc, 'issue', 12), /^\d+$/.test(id) ? `#${id}` : id);
    line.appendChild(chip);
    const name = card.source.title || card.title || '';
    const url = String(card.source.url || '');
    if (/^https?:\/\//i.test(url)) {
      const a = make('a', 'rpc-issue-title', name);
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      line.appendChild(a);
    } else line.appendChild(make('span', 'rpc-issue-title', name));
    full.appendChild(line);
  } else if (plan) {
    full.appendChild(planLine());
  } else if (scans) {
    full.appendChild(scanRow());
  } else if (card.brief) {
    const wrap = make('div', 'rpc-brief-wrap');
    brief = make('p', 'rpc-brief', String(card.brief));
    brief.id = `${block.id}-brief`;
    wrap.appendChild(brief);
    if (String(card.brief).length > BRIEF_MORE_CHARS || /\n/.test(card.brief)) wrap.appendChild(makeMore(brief));
    full.appendChild(wrap);
  }
  function scanRow() {
    const row = make('div', 'rpc-scan');
    const name = make('span', null, 'Runs to scan');
    name.id = `${block.id}-scan`;
    sizes = make('div', 'seg');
    sizes.setAttribute('role', 'group');
    sizes.setAttribute('aria-labelledby', name.id);
    for (const size of SCAN_SIZES) {
      const pick = make('button', null, size);
      pick.type = 'button';
      pick.addEventListener('click', () => { if (!st.starting) setPick({ scanRuns: size }); });
      sizes.appendChild(pick);
    }
    row.append(name, sizes);
    return row;
  }
  function scanRunsNow() { return st.pick?.scanRuns ?? card.scanRuns; }
  function paintScanRuns() {
    for (const pick of sizes.children) pick.setAttribute('aria-pressed', String(Number(pick.textContent) === scanRunsNow()));
  }
  function makeMore(target, onToggle = null) {
    more = button(doc, 'More', { cls: 'link-btn rpc-more' });
    more.setAttribute('aria-expanded', 'false');
    more.setAttribute('aria-controls', target.id);
    more.addEventListener('click', () => {
      if (st.starting) return;
      const open = !root.hasAttribute('data-expanded');
      root.toggleAttribute('data-expanded', open);
      more.textContent = open ? 'Less' : 'More';
      more.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (onToggle) onToggle(open);
    });
    return more;
  }
  function planLine() {
    const name = String(plan.name || '');
    const fileIcon = () => icon(doc, 'file', 12);
    if (plan.from === 'text') {
      const wrap = make('div', 'rpc-brief-wrap rpc-plan');
      const chip = make('span', 'badge grey rpc-chip');
      chip.append(fileIcon(), 'Plan');
      const first = String(plan.first || '');
      const whole = String(plan.text || '');
      const text = make('p', 'rpc-brief rpc-plan-text', first);
      text.id = `${block.id}-plan`;
      wrap.append(chip, text);
      if (whole.trim() && whole.trim() !== first.trim()) {
        wrap.appendChild(makeMore(text, (open) => { text.textContent = open ? whole : first; }));
      }
      return wrap;
    }
    const line = make('p', 'rpc-plan');
    const run = plan.from === 'run' && typeof plan.run === 'string' && plan.run ? plan.run : '';
    if (run) {
      const open = button(doc, null, { cls: 'link-btn rpc-plan-open' });
      open.append(fileIcon(), name);
      open.addEventListener('click', () => call(ctx.openArtifact, { pipelineId: run }, { relPath: String(plan.path || ''), kind: 'plan' }));
      line.appendChild(open);
    } else {
      const chip = make('span', 'badge grey rpc-chip');
      chip.append(fileIcon(), name);
      line.appendChild(chip);
    }
    const from = run ? `from ${plan.runTitle || `run ${run}`}` : 'in the checkout';
    line.appendChild(make('span', 'rpc-plan-from', from));
    return line;
  }

  const meta = make('p', 'rpc-meta');
  const tgt = make('span', 'rpc-target');
  if (target === 'workspace') {
    const members = Array.isArray(card.members) ? card.members : [];
    tgt.append(icon(doc, 'workspace', 14), `${card.workspaceName || ''} · ${members.length} ${members.length === 1 ? 'repo' : 'repos'}`);
    tgt.title = members.map((m) => m && m.name).filter(Boolean).join(', ');
  } else tgt.textContent = target === 'none' ? NO_PROJECT_NAME : (card.projectName || '');
  const sep = make('span', 'rpc-sep', '·');
  sep.setAttribute('aria-hidden', 'true');
  const wf = make('span', 'rpc-wf');
  const steps = make('span', 'rpc-steps');
  steps.setAttribute('aria-hidden', 'true');
  wf.append(steps, card.workflowName || card.workflowId || '');
  meta.append(tgt, sep, wf);
  full.appendChild(meta);
  paintSteps();

  const branch = branchBlock.el;
  full.appendChild(actions);
  if (!card.source) {
    const adv = button(doc, null, { size: 'sm', variant: 'quiet', cls: 'rpc-adv', onClick: pressAdvanced });
    adv.append(icon(doc, 'sliders', 14), 'Advanced');
    actions.prepend(adv);
  }

  need('runDefaults', targetQuery(card)).then((d) => {
    if (st.dead) return;
    st.defaults = d || null;
    const g = d && d.chatSourceBranch;
    st.gate = g && Array.isArray(g.needs) ? g : null;
    if (branchShown() && !card.sourceBranch && target === 'project' && !needsPick() && !fixedSource()) loadCurrent();
    if (needsPick() && !st.pick) pickSole();
    paint();
  });
  need('cardOptions').then((o) => {
    if (st.dead) return;
    st.options = o || null;
    const row = o && Array.isArray(o.projects) && target === 'project' ? o.projects.find((p) => p && p.path === card.projectDir) : null;
    st.folder = Boolean(row && projectKind(row) === 'folder');
    paintSteps();
    paint();
  });
  if (!scans && (target === 'project' || target === 'workspace')) {
    need('tagRules', targetQuery(card)).then((t) => { if (st.dead) return; st.tags = t || null; paint(); });
  }

  function templateOf() {
    const list = st.options && Array.isArray(st.options.workflows) ? st.options.workflows : [];
    return list.find((w) => w && w.id === card.workflowId) || null;
  }
  function paintSteps() {
    const names = workflowStepNames(templateOf()).slice(0, MAX_STEP_DOTS);
    const n = Math.max(1, names.length);
    steps.replaceChildren(...Array.from({ length: n }, () => make('i', 'rpc-dot')));
    steps.title = names.length ? names.join(', ') : (card.workflowName || '');
  }

  function branchShown() {
    if (scans) return false;
    if (target === 'project') return Boolean(card.projectDir) && gitOn(doc) && !st.folder;
    return target === 'workspace' && gitOn(doc);
  }
  function gateApplies() { return branchShown() && !card.sourceBranch && !chainsOnPrevious(card); }
  function gateLoading() { return gateApplies() && st.gate === undefined && !st.forced; }
  function needsPick() {
    if (target !== 'project' || !gateApplies()) return false;
    if (st.forced) return true;
    return Boolean(st.gate) && st.gate.needs.length > 0;
  }
  function fixedSource() { return target === 'project' && gateApplies() && Boolean(st.gate) && st.gate.mode === 'fixed'; }
  function memberNeeds() {
    if (target !== 'workspace' || !gateApplies()) return [];
    const members = Array.isArray(card.members) ? card.members : [];
    const nameOf = (key) => (members.find((m) => m && m.projectKey === key) || {}).name || key;
    let needs;
    if (st.forced) needs = st.forced.map((k) => (typeof k === 'string' ? { key: k, name: nameOf(k) } : k));
    else if (!st.gate) return [];
    else needs = st.gate.needs;
    const byKey = isObj(card.sourceBranchByKey) ? card.sourceBranchByKey : {};
    return needs.filter((n) => n && !(n.key && byKey[n.key])).map((n) => n.name || n.key);
  }
  function loadCurrent() {
    branchBlock.branches().then((b) => {
      if (st.dead || !b) return;
      if (b.current && b.current !== 'HEAD') { st.current = b.current; paint(); }
    });
  }
  function pickSole() {
    branchBlock.branches().then((b) => {
      if (st.dead || st.pick || !b || !needsPick()) return;
      const name = soleBranchPick({ need: true, branches: b.branches, want: '' });
      if (name) setPick({ from: 'local', name });
    });
  }
  function changeable() { return target === 'project' && branchShown() && !chainsOnPrevious(card); }
  function ownSource() { return card.sourceBranch || (fixedSource() ? String(st.gate.branch || '') : st.current) || ''; }
  function destOf() {
    const words = (text) => ({ node: make('span', 'rpc-branch-same', text), text });
    if (card.sameAsSource === true) return words('the same branch');
    const feature = String(card.featureBranch || '');
    if (feature) {
      const [head, tail] = splitBranchTail(feature);
      const to = make('span', 'rpc-branch-to');
      to.append(make('span', 'rpc-branch-head', head), make('span', 'rpc-branch-tail', tail));
      return { node: to, text: feature };
    }
    return words(target === 'workspace' ? 'a new branch in each repo' : 'a new branch');
  }
  function paintBranch() {
    if (!branchShown()) { branchBlock.close(); branch.remove(); return; }
    const canPick = changeable();
    const picked = canPick ? st.pick : null;
    const needed = canPick && !picked && needsPick();
    let source;
    if (picked) source = pickText(picked);
    else if (card.sourceBranch) source = card.sourceBranch;
    else if (target === 'workspace') source = 'current branches';
    else if (needed) source = 'Pick a branch';
    else if (fixedSource()) source = fixedBranchLabel(st.gate.branch);
    else source = st.current || 'current branch';
    const dest = destOf();
    let tip = card.sameAsSource === true ? `Commits onto ${source}` : dest ? `${source} → ${dest.text}` : source;
    if (target === 'workspace' && isObj(card.sourceBranchByKey)) {
      const members = Array.isArray(card.members) ? card.members : [];
      for (const [key, br] of Object.entries(card.sourceBranchByKey)) {
        const name = (members.find((m) => m && m.projectKey === key) || {}).name || key;
        tip += ` · ${name}: ${br}`;
      }
    }
    const note = !picked && card.sourceRef ? sourceRefNote(card.sourceRef) : '';
    if (note) tip += ` · ${note}`;
    const own = ownSource();
    const inUse = picked || (own ? { from: card.sourceBranch && card.sourceRef && card.sourceRef.remoteOnly ? 'remote' : 'local', name: own } : null);
    branchBlock.paint({ source, canPick, needed, dest: dest && dest.node, merges: card.sameAsSource === true, tip, inUse });
    if (branch.parentNode !== full) meta.after(branch);
  }

  function tagProblem() {
    const t = st.tags;
    if (!t || !t.enforce || !Array.isArray(t.dims)) return null;
    return tagsProblemText(t.dims, Array.isArray(card.tags) ? card.tags : []);
  }
  function needsRepo() {
    const tpl = templateOf();
    return target === 'none' && Boolean(tpl && tpl.needsRepo);
  }
  function blockers() {
    const out = [];
    if (needsPick() && !st.pick) out.push(SOURCE_BRANCH_TEXT.pick);
    const names = memberNeeds();
    if (names.length) out.push(`${SOURCE_BRANCH_TEXT.members(names)} Advanced has the branches.`);
    const tags = tagProblem();
    if (tags) out.push(`${tags}. Advanced has the tags.`);
    return out;
  }
  function replaced(text) {
    const pick = changeable() ? st.pick : null;
    const own = ownSource();
    return Boolean(pick) && pickText(pick) !== own && namesBranch(text, own);
  }
  function extraLine() {
    const b = blockers();
    if (b.length) return { text: b[0], tone: 'warn' };
    if (card.warning) return { text: String(card.warning), tone: 'warn' };
    if (card.sourceWarning && !(changeable() && st.pick)) return { text: upperFirst(String(card.sourceWarning)), tone: 'warn' };
    if (needsRepo()) return { text: NEEDS_REPO_NOTE, tone: 'warn' };
    if (card.note) return { text: String(card.note), tone: 'note' };
    return null;
  }

  function chipsOf() {
    const d = st.defaults || {};
    const guards = st.options && Array.isArray(st.options.guardrails) ? st.options.guardrails : [];
    const tpl = templateOf();
    const labels = {
      engine: engineLabel,
      execEnv: execEnvLabel,
      guardrails: (id) => { const g = guards.find((x) => x && x.id === id); return (g && g.name) || id; },
      agent: (id) => {
        const node = tpl && Array.isArray(tpl.nodes) ? tpl.nodes.find((n) => n && n.id === id) : null;
        return (node && workflowStepNames({ nodes: [node], wires: [] })[0]) || id;
      },
    };
    return shownChips(proposalChips(card, d, labels));
  }

  function blocked() { return gateLoading() || blockers().length > 0; }
  async function send() {
    const threadId = ctx.threadId();
    const body = runBodyFromCard(card, { threadId, cardId: block.id });
    if (!body) return { ok: false, error: 'This proposal names no project folder.' };
    if (scans) return startRun({ ...body, scanRuns: scanRunsNow() });
    const reqs = !card.source && typeof ctx.requirementsFor === 'function' ? (ctx.requirementsFor(block.id) || []) : [];
    const files = Array.isArray(card.attachments) ? card.attachments.filter((a) => a && a.id) : [];
    if (files.length) {
      const ex = await ctx.cardExtras(files, threadId);
      if (!ex || ex.error) return { ok: false, plain: true, error: String((ex && ex.error) || 'could not read the attachments') };
      if (ex.extras.length) body.extras = ex.extras;
    }
    if (reqs.length) body.requirements = reqs;
    if (st.pick && changeable() && !body.sourceFromPrevious) Object.assign(body, pickStart(st.pick));
    return startRun(body);
  }
  async function startRun(body) {
    try { return await ctx.startRun(body); } catch (err) { return { ok: false, error: 'network error', cause: err }; }
  }

  async function pressAdvanced() {
    if (st.dead || st.starting || st.declining || st.opening) return;
    st.opening = true;
    try {
      const p = await prefillFromProposal(block, ctx, { sourceBranch: st.pick && changeable() ? st.pick.name : '', scanRuns: st.pick?.scanRuns ?? null });
      if (p && !st.dead) ctx.openNewRun(p);
    } catch (err) {
      if (!st.dead) { st.refusal = String((err && err.message) || err); paint(); }
    } finally {
      st.opening = false;
    }
  }

  function titleText() { return (st.cur.card && st.cur.card.title) || card.title || ''; }
  function rowIdent() {
    const none = cardTarget(card) === 'none';
    return { runId: st.cur.runId || null, pipelineId: null, projectKey: none ? NO_PROJECT_KEY : (card.projectKey || null),
      workspaceId: card.workspaceId || null };
  }
  function whenText() {
    const { cur } = st;
    const sch = (cur.card && cur.card.schedule) || card.schedule || null;
    const tz = scheduleZone(sch);
    if (cur.scheduleId || (sch && sch.kind === 'repeat')) {
      const own = sch && sch.kind === 'repeat' ? scheduleShortText(sch, tz) : '';
      return cur.sentence && (!own || cur.sentence !== sch.sentence) ? String(cur.sentence) : own;
    }
    if (cur.after || (sch && sch.kind === 'after')) return scheduleShortText(cur.after ? { kind: 'after', after: cur.after } : sch, tz);
    const ms = Date.parse(cur.scheduledFor || (sch && sch.runAt) || '');
    return Number.isFinite(ms) ? formatInstant(ms, tz) : '';
  }
  function openSchedule() {
    const { cur } = st;
    call(ctx.openSchedules, { scheduleId: cur.scheduleId || null, ticketId: cur.scheduleId ? null : (cur.runId || null) });
  }
  function call(fn, ...args) { return typeof fn === 'function' ? fn(...args) : undefined; }
  function relayout() {
    if (!brief || root.hasAttribute('data-expanded') || !brief.clientHeight) return;
    const over = brief.scrollHeight > brief.clientHeight + 1;
    if (over && !more) brief.parentNode.appendChild(makeMore(brief));
    else if (!over && more) { more.remove(); more = null; }
  }
  return shell.begin();
}

const SEQ_CHIP_KEYS = new Set(['engine', 'execEnv', 'guardrails', 'models', 'tags']);
function sequenceLineKind(block) {
  const state = block && block.state;
  if (startingNow(block)) return 'started';
  return state === 'started' || state === 'failed' || state === 'dismissed' || state === 'superseded' ? state : null;
}
function titleOf(card) {
  const c = isObj(card) ? card : {};
  if (c.title) return String(c.title);
  const first = isObj(c.plansFirst) && Array.isArray(c.members) ? c.members.find(isObj) : null;
  return first ? String(first.title || '') : '';
}
function memberFacts(m) {
  const out = [];
  const deps = Array.isArray(m.dependsOn) ? m.dependsOn.filter((d) => Number.isInteger(d)) : [];
  if (deps.length) out.push(`builds on ${andList(deps.map(String))}`);
  const files = m.plan && Array.isArray(m.plan.files) ? m.plan.files.length : 0;
  if (files) out.push(files === 1 ? '1 file' : `${files} files`);
  return out.join(' · ');
}

export function buildRunSequenceCard(block, ctx, controls = registeredControls) {
  const { doc } = ctx;
  const card = (block && block.card) || {};
  const members = Array.isArray(card.members) ? card.members.filter(isObj) : [];
  const n = members.length;
  const plansFirst = isObj(card.plansFirst);
  const make = (tag, cls, text) => h(doc, tag, cls, text);
  const shell = createProposalShell({ block, ctx, controls, cls: 'rpc-card rpc-seq',
    label: plansFirst ? `Proposal, plans first: ${titleOf(card)}` : `Proposal for ${n} runs: ${titleOf(card)}`,
    kindOf: sequenceLineKind, titleText: () => (st.cur.card && titleOf(st.cur.card)) || titleOf(card),
    paintBranch, extraLine, replaced, chipsOf, blocked,
    startLabel: () => (st.starting ? 'Starting…' : plansFirst ? 'Start' : `Start ${n} runs`),
    startSaid: plansFirst ? 'Starting: plans first' : `Starting ${n} runs`, send,
    forced: () => true,
    refusalText: (r) => refusalLine('start the runs', 'The runs may not have started', r),
    row: () => (st.cur.sequenceId ? { ident: { sequenceId: st.cur.sequenceId } } : null),
    onAnswered: closeMembers, relayout });
  const { st, root, full, actions, branchBlock, need, paint, setPick } = shell;
  const title = make('p', 'rpc-title', titleOf(card));
  title.title = titleOf(card);
  full.appendChild(title);

  const wrap = make('div', 'rpc-brief-wrap');
  let list = null;
  let brief = null;
  let more = null;
  if (plansFirst) {
    const text = members.length ? String(members[0].brief || '') : '';
    brief = make('p', 'rpc-brief', text);
    brief.id = `${block.id}-brief`;
    wrap.appendChild(brief);
    if (text.length > BRIEF_MORE_CHARS || /\n/.test(text)) wrap.appendChild(makeMore());
    full.appendChild(wrap);
  } else {
    const titles = members.map((m) => String(m.title || ''));
    const plans = make('p', 'rpc-brief rpc-seq-plans', titles.length ? `${titles[0]}${titles.length > 1 ? `, then ${titles.slice(1).join(', ')}` : ''}.` : '');
    list = make('ol', 'rpc-members');
    list.id = `${block.id}-members`;
    list.hidden = true;
    members.forEach((m, i) => {
      const row = make('li', 'rpc-member');
      row.append(make('span', 'rpc-member-n', String(m.position || i + 1)), make('span', 'rpc-member-title', String(m.title || '')),
        make('span', 'rpc-member-facts', memberFacts(m)));
      list.appendChild(row);
    });
    wrap.append(plans, makeMore());
    full.append(wrap, list);
  }
  function makeMore() {
    more = button(doc, 'More', { cls: 'link-btn rpc-more' });
    more.setAttribute('aria-expanded', 'false');
    more.setAttribute('aria-controls', list ? list.id : brief.id);
    more.addEventListener('click', () => {
      if (st.starting) return;
      const open = !root.hasAttribute('data-expanded');
      if (list) list.hidden = !open;
      root.toggleAttribute('data-expanded', open);
      more.textContent = open ? 'Less' : 'More';
      more.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    return more;
  }

  const meta = make('p', 'rpc-meta');
  const sep = () => { const s = make('span', 'rpc-sep', '·'); s.setAttribute('aria-hidden', 'true'); return s; };
  const wf = make('span', 'rpc-wf');
  const steps = make('span', 'rpc-steps');
  steps.setAttribute('aria-hidden', 'true');
  const names = (Array.isArray(card.steps) ? card.steps.filter((s) => typeof s === 'string' && s) : []).slice(0, MAX_STEP_DOTS);
  steps.replaceChildren(...Array.from({ length: Math.max(1, names.length) }, () => make('i', 'rpc-dot')));
  steps.title = names.length ? names.join(', ') : (card.workflowName || '');
  wf.append(steps, card.workflowName || card.workflowId || '');
  if (plansFirst) meta.append(make('span', 'rpc-target', card.projectName || ''), sep(), make('span', 'rpc-seq-count', 'plans first, then'), wf);
  else meta.append(make('span', 'rpc-target', card.projectName || ''), sep(), make('span', 'rpc-seq-count', `${n} runs`), sep(), wf);
  full.appendChild(meta);

  const branch = branchBlock.el;
  full.appendChild(actions);

  const target = card.projectDir ? { projectDir: card.projectDir } : {};
  need('runDefaults', target).then((d) => {
    if (st.dead) return;
    st.defaults = d || null;
    const g = d && d.chatSourceBranch;
    st.gate = g && Array.isArray(g.needs) ? g : null;
    if (gateApplies() && !needsPick() && !fixedSource()) {
      branchBlock.branches().then((b) => {
        if (st.dead || !b || !b.current || b.current === 'HEAD') return;
        st.current = b.current;
        paint();
      });
    }
    if (needsPick() && !st.pick) {
      branchBlock.branches().then((b) => {
        if (st.dead || st.pick || !b || !needsPick()) return;
        const name = soleBranchPick({ need: true, branches: b.branches, want: '' });
        if (name) setPick({ from: 'local', name });
      });
    }
    paint();
  });

  function branchShown() { return Boolean(card.projectDir) && gitOn(doc); }
  function gateApplies() { return branchShown() && !card.sourceBranch; }
  function gateLoading() { return gateApplies() && st.gate === undefined && !st.forced; }
  function needsPick() {
    if (!gateApplies()) return false;
    if (st.forced) return true;
    return Boolean(st.gate) && st.gate.needs.length > 0;
  }
  function fixedSource() { return gateApplies() && Boolean(st.gate) && st.gate.mode === 'fixed'; }
  function ownSource() { return card.sourceBranch || (fixedSource() ? String(st.gate.branch || '') : st.current) || ''; }
  function paintBranch() {
    if (!branchShown()) { branchBlock.close(); branch.remove(); return; }
    const needed = !st.pick && needsPick();
    const source = st.pick ? pickText(st.pick)
      : card.sourceBranch || (needed ? 'Pick a branch' : fixedSource() ? fixedBranchLabel(st.gate.branch) : (st.current || 'current branch'));
    const runs = plansFirst ? 'a branch per plan, each on the one before' : `${n} branches, each on the one before`;
    const own = ownSource();
    branchBlock.paint({ source, canPick: true, needed, dest: make('span', 'rpc-seq-branches', runs), tip: `${source} → ${runs}`,
      inUse: st.pick || (own ? { from: 'local', name: own } : null) });
    if (branch.parentNode !== full) meta.after(branch);
  }
  function replaced(text) {
    const own = ownSource();
    return Boolean(st.pick) && pickText(st.pick) !== own && namesBranch(text, own);
  }
  function extraLine() {
    if (needsPick() && !st.pick) return { text: SOURCE_BRANCH_TEXT.pick, tone: 'warn' };
    if (card.warning) return { text: String(card.warning), tone: 'warn' };
    if (card.note) return { text: String(card.note), tone: 'note' };
    return null;
  }
  function chipsOf() {
    const d = st.defaults || {};
    const pr = isObj(card.pr) ? card.pr : {};
    const list = [];
    if (pr.mode === 'stacked') list.push({ key: 'stacked', icon: 'pull-request', label: 'A PR per run' });
    if (pr.open === 'none' && d.prOpen !== 'none') list.push({ key: 'pr', icon: 'pull-request', label: 'No PR' });
    list.push(...proposalChips(card, d, { engine: engineLabel, execEnv: execEnvLabel }).filter((c) => SEQ_CHIP_KEYS.has(c.key)));
    return shownChips(list);
  }
  function blocked() { return gateLoading() || (needsPick() && !st.pick); }
  async function send() {
    const opts = st.pick ? pickStart(st.pick) : {};
    let r;
    try { r = await ctx.startSequence(block, opts); } catch (err) { return { ok: false, error: 'network error', cause: err }; }
    return r && typeof r === 'object' ? r : { ok: false, error: 'The start was not answered.' };
  }
  function closeMembers() {
    if (list) list.hidden = true;
    if (more) {
      more.textContent = 'More';
      more.setAttribute('aria-expanded', 'false');
    }
  }
  function relayout() {
    if (!brief || root.hasAttribute('data-expanded') || !brief.clientHeight) return;
    const over = brief.scrollHeight > brief.clientHeight + 1;
    if (over && !more) wrap.appendChild(makeMore());
    else if (!over && more) { more.remove(); more = null; }
  }
  return shell.begin();
}
