// ui/public/design/chat.mjs — the Design chat (C-10, L5.11), in two halves. The thin client, with no DOM: the chat the
// design is attached to (designs.thread_id, a plain Ask thread) over the Ask panel's ask-model.mjs reducer, the send path with the
// design payload, the stop and card routes, the frames app.js fans out to it, the mid-build question state from C-5
// frames, and the receipt row's fixed copy. Modelled on workflows/chat-client.mjs. The dock (`createDesignChat`): what a
// design adds to its chat on the Chat page, in studio.mjs's `.dz-chat-slot`. The chat draws the messages and sends them; the dock
// draws the design's cards into the chat's hosts (paintCard), shows the plan, the build's questions and its feed under the
// newest round's card, and lends the chat's composer its pins, Point and gear. Nothing runs when this file loads.
import { createThreadModel } from '../ask-model.mjs';
import { chatEngineOf, engineOfEntry } from '../ask-engine.mjs';
import { fmtElapsed } from './stage-model.mjs';
import { icon } from '../icons.mjs';
import { makeSwitch } from '../switch.mjs';
import { buildChatQuestion, buildChatReceipt } from '../chat/question.mjs';
import { createDotOrbs } from '../dot-orb.mjs';
import { DESIGN_FAST_LABEL, DESIGN_PICTURES_DEFAULT } from '../../../src/shared/design-names.mjs';
import { createModelPills } from './model-pills.mjs';
import { createComposerSettings, createPicturesRow, createSoundRow } from './composer-settings.mjs';
import { createBuildNarration } from './narration.mjs';
import { createPictureStrip, openPictureViewer } from './pictures.mjs';
import { buildSoundCard } from './sound-card.mjs';
import { renderAskForm } from '../ask/form-renderer.mjs';

const enc = encodeURIComponent;
const readJson = async (res) => { try { return await res.json(); } catch { return {}; } };
const postJson = (fetchFn, url, body) => fetchFn(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
/** A question card's picks (`Map<qid, value>`, as buildChatQuestion hands them) as C-2 answers. */
const answersOf = (picks) => [...(picks instanceof Map ? picks : new Map())].map(([id, value]) => ({ id, value }));
/** What a pin sends (L5.2, Task 3's validator): P4's `label` and box stay in the dock. */
const trimPins = (pins) => (Array.isArray(pins) ? pins : [])
  .filter((p) => p && typeof p === 'object')
  .map((p) => ({ id: p.id, path: p.path, tag: p.tag, text: p.text, html: p.html }));

/**
 * The design's chat thread. The thread comes from the design row (no storage, no New chat): a thread that is gone
 * (404) or no longer has this design is dropped, and the next send asks the server for the design's thread again.
 * @param {{designId: string, threadId?: string|null, fetch: Function, sendWs?: Function, onChange?: Function}} o
 */
export function createDesignChatClient({ designId, threadId: initial = null, fetch: fetchFn, sendWs = () => {}, onChange = () => {} } = {}) {
  const post = (url, body) => postJson(fetchFn, url, body);
  let threadId = typeof initial === 'string' && initial ? initial : null;
  let model = null;
  let catalog = null;
  let sending = false;
  let awaiting = null;                           // the assistant message a 202 promised, until its first frame lands
  let gen = 0;                                   // a newer load or a drop wins over a slower load
  let resyncing = null;                          // the reload a seq gap started: later frames wait for it

  /** The thread is gone (deleted, or not a design thread): forget it; the next send recreates or recovers it. */
  function drop() {
    gen += 1;
    threadId = null;
    model = null;
    awaiting = null;
    onChange('structure');
  }

  async function load(id) {
    const my = ++gen;
    let res;
    try { res = await fetchFn(`/api/ask/threads/${enc(id)}`); } catch { return false; }
    if (my !== gen) return false;
    if (!res.ok) { if (res.status === 404) drop(); return false; }
    const snap = await readJson(res);
    if (my !== gen) return false;
    // A chat can hold several designs: this design's chat is the one that lists it (an older answer names one designId).
    const listed = snap.thread && (Array.isArray(snap.thread.designs) ? snap.thread.designs.some((d) => d && d.id === designId) : snap.thread.designId === designId);
    if (!listed) { drop(); return false; }
    model = createThreadModel({ threadId: id });
    model.load(snap);
    awaiting = null;                             // the snapshot's inFlight speaks for any turn in progress
    if (snap.inFlight) sendWs({ type: 'subscribe', threadId: id });
    onChange('structure');
    return true;
  }

  async function defaultPick() {
    if (!catalog) {
      try { const r = await fetchFn('/api/ask/models'); catalog = r.ok ? await readJson(r) : null; } catch { catalog = null; }
    }
    // The server locks a chat to the engine of its first reply: a thread keeps its engine's default.
    const engine = model && model.thread() ? model.thread().engine : null;
    const own = engine && catalog && catalog.defaults ? catalog.defaults[engine] : null;
    const d = own || (catalog && catalog.default);
    return d && typeof d.model === 'string' && typeof d.effort === 'string' ? { model: d.model, effort: d.effort } : null;
  }

  /** The design's thread, loaded: the known one, else a new one (201), else the one another tab made (409). */
  async function ensureThread() {
    if (threadId && !model) {
      await load(threadId);
      if (threadId && !model) return 'This chat could not be loaded. Try again.';
    }
    if (threadId) return null;
    const r = await post('/api/ask/threads', { mode: 'design', designId });
    const body = await readJson(r);
    if (r.status === 201 && body.thread && typeof body.thread.id === 'string') {
      threadId = body.thread.id;
      model = createThreadModel({ threadId });
      model.load({ thread: body.thread, messages: [], attachments: [], runLinks: [], inFlight: null });
      return null;
    }
    if (r.status === 409 && typeof body.threadId === 'string' && body.threadId) {
      threadId = body.threadId;
      if (await load(threadId)) return null;
      return 'This chat could not be loaded. Try again.';
    }
    return body.error || `HTTP ${r.status}`;
  }

  return {
    threadId: () => threadId,
    model: () => model,
    // `awaiting` covers the gap between the 202 and the turn's first frame: a second Enter there would get a 409.
    busy: () => sending || Boolean(awaiting) || Boolean(model && model.live()),
    /** True once the thread loaded as a design thread; false with no thread, a gone one or one of another mode. */
    async open() {
      if (!threadId) return false;
      if (model) return true;
      return load(threadId);
    },
    /** The engine the next message runs on: the chat's lock once it has a reply, else the default pick's engine. */
    async engine() {
      if (threadId && !model) await load(threadId);
      const pick = await defaultPick();
      if (!pick) return null;
      const t = model && model.thread() ? model.thread() : null;
      const entry = catalog && Array.isArray(catalog.models) ? catalog.models.find((x) => x && x.id === pick.model) || null : null;
      return chatEngineOf(model ? model.messages() : [], pick.model, catalog, t && t.engine) || engineOfEntry(entry);
    },
    /** Every message says the design, an empty pin list included. `attachments`: the files the design start took
     *  ({name, dataBase64, bytes, attKind, mime}); only name and base64 go up. */
    async send(text, { pins = [], attachments = [] } = {}) {
      if (sending) return { ok: false, error: 'A message is already on its way.' };
      sending = true;
      onChange('sending');
      try {
        const refused = await ensureThread();
        if (refused) return { ok: false, error: refused };
        const pick = await defaultPick();
        if (!pick) return { ok: false, error: 'No model is available for the chat.' };
        const tid = threadId;
        const m = model;
        const files = (Array.isArray(attachments) ? attachments : []).filter((f) => f && typeof f.name === 'string' && typeof f.dataBase64 === 'string');
        const r = await post(`/api/ask/threads/${enc(tid)}/messages`, { text, model: pick.model, effort: pick.effort,
          context: { view: 'design' }, design: { designId, pins: trimPins(pins) },
          ...(files.length ? { attachments: files.map((f) => ({ name: f.name, dataBase64: f.dataBase64 })) } : {}) });
        const body = await readJson(r);
        if (r.status !== 202) return { ok: false, error: body.error || `HTTP ${r.status}` };
        // A drop or reload while the POST was out: the message went to the thread it was sent to; its rows arrive
        // over the socket, never written into the model now showing.
        if (threadId !== tid || model !== m) return { ok: true };
        const echo = Array.isArray(body.attachments)
          ? body.attachments.map((a) => ({ id: a.id, name: a.name, bytes: a.bytes, attKind: a.kind ?? 'text', mime: a.mime ?? null }))
          : files.map((f) => ({ name: f.name, bytes: f.bytes, attKind: f.attKind, mime: f.mime }));
        m.noteLocalUserMessage({ id: body.userMessageId, text, attachments: echo });
        awaiting = body.assistantMessageId || null;
        sendWs({ type: 'subscribe', threadId: tid });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: `Worca did not answer (${e && e.message ? e.message : e}).` };
      } finally {
        sending = false;
        onChange('structure');
      }
    },
    async stop() { if (threadId) { try { await post(`/api/ask/threads/${enc(threadId)}/stop`, {}); } catch { /* the turn ends anyway */ } } },
    /** A clarifying card's answers (Task 9's card route). A refusal throws the server's words, which the question card
     *  shows in its `.chat-rc-q-err`. */
    async answerCard(cardId, picks) {
      if (!threadId) throw new Error('Answer not sent');
      const r = await post(`/api/ask/threads/${enc(threadId)}/cards/${enc(cardId)}`, { answers: answersOf(picks) });
      const body = await readJson(r);
      if (!r.ok) throw new Error(body.error || 'Answer not sent');
      return body;
    },
    /** A `fields` card's values (`{fieldId: value}`). A refusal throws the server's words; one that names fields (422)
     *  carries them as `err.errors` for the form's own marks. */
    async answerForm(cardId, values) {
      if (!threadId) throw new Error('Answer not sent');
      const r = await post(`/api/ask/threads/${enc(threadId)}/cards/${enc(cardId)}`, { answers: values });
      const body = await readJson(r);
      if (!r.ok) {
        const err = new Error(body.error || 'Answer not sent');
        if (Array.isArray(body.errors)) err.errors = body.errors;
        throw err;
      }
      return body;
    },
    pushFrame(frame) {
      // Settings › Delete all chat history deletes design chats too (L5.3): drop the dead thread, or every next
      // message posts to it and fails. A shared clear names its threads.
      if (frame && frame.type === 'ask-history-cleared') {
        if (threadId && (!Array.isArray(frame.threadIds) || frame.threadIds.includes(threadId))) drop();
        return;
      }
      if (!model || !frame || frame.threadId !== threadId) return;
      const r = model.apply(frame);
      if (awaiting && frame.messageId === awaiting) awaiting = null;      // the turn is live: live() takes over busy()
      // Every frame after a gap gaps too, until the reload lands: ONE GET, not one per frame.
      if (r && r.gap) { if (!resyncing) resyncing = load(threadId).finally(() => { resyncing = null; }); return; }
      onChange('frame');
    },
    onHello() { if (threadId) void load(threadId); },
    resync() { return threadId ? load(threadId) : Promise.resolve(false); },
  };
}

// C-5 build statuses that end every open question: P2 answers 409 for a question of a paused build (routes.mjs), and
// Resume asks again through a frame or the snapshot.
const QUESTION_END = Object.freeze(['paused', 'done', 'stopped', 'error', 'interrupted']);
/** A C-5 question (`design-question`'s fields, or one of `design-snapshot.questions`) as an open entry of `buildId`. */
const openQuestion = (q, buildId) => ({ buildId, agentId: q.agentId, askId: q.askId, job: q.job, heading: q.heading, questions: q.questions, state: 'open' });

/**
 * The mid-build questions of one design, from C-5 frames only: `design-question` opens one, `design-snapshot` replaces
 * them all, an agent that moves on closes its open ones, and a build that ends or pauses clears them.
 * Entries are `{...question fields, buildId, state: 'open'|'answered'|'closed', picks?}`.
 */
export function createQuestionState({ designId } = {}) {
  let items = [];
  return {
    push(frame) {
      if (!frame || typeof frame !== 'object' || frame.designId !== designId) return;
      switch (frame.type) {
        case 'design-question':
          items = [...items.filter((q) => q.askId !== frame.askId), openQuestion(frame, frame.buildId)];
          break;
        case 'design-snapshot':
          items = (Array.isArray(frame.questions) ? frame.questions : [])
            .filter((q) => q && typeof q === 'object')
            .map((q) => openQuestion(q, frame.buildId));
          break;
        case 'design-agent':
          if (frame.status === 'waiting') break;
          items = items.map((q) => (q.state === 'open' && q.agentId === frame.agentId ? { ...q, state: 'closed' } : q));
          break;
        case 'design-build':
          if (QUESTION_END.includes(frame.status)) items = [];
          break;
        default:
          break;
      }
    },
    list: () => items.map((q) => ({ ...q })),
    /** The dock's verdict on an answer: `answered` keeps the picks the card shows; `closed` when the agent moved on. */
    mark(askId, state, picks) {
      items = items.map((q) => (q.askId === askId ? { ...q, state, ...(picks instanceof Map ? { picks } : {}) } : q));
    },
  };
}

/**
 * Answers a mid-build question (C-8 `POST /api/design/:id/builds/:bid/answer`). `closed` when the build no longer
 * waits on it (409); any other refusal throws the server's words for the card, the 409 `credential-missing` included
 * (P8: the person has not added their key yet, and the agent still waits).
 * @returns {Promise<'answered'|'closed'>}
 */
export async function answerBuildQuestion({ designId, fetch: fetchFn }, q, picks) {
  const r = await postJson(fetchFn, `/api/design/${enc(designId)}/builds/${enc(q.buildId)}/answer`, { askId: q.askId, answers: answersOf(picks) });
  if (r.ok) return 'answered';
  const body = await readJson(r);
  if (r.status === 409 && body?.code !== 'credential-missing') return 'closed';
  throw new Error(body?.error || 'Answer not sent');
}

const SEP = ' · ';
const costText = (card) => (card.costKnown && Number.isFinite(card.costUsd) ? `$${card.costUsd.toFixed(2)}` : 'cost unknown');
const agentsText = (n) => {
  const count = Number.isSafeInteger(n) && n > 0 ? n : 0;
  return `${count} agent${count === 1 ? '' : 's'}`;
};

/** A round receipt's row text (L5.17): the done line is the HUD's (`Built`/`Changed by N agents in T · $c`). */
export function roundRowText(card, state) {
  const head = `Round ${card.round}`;
  switch (state) {
    case 'running': return `${head}: building`;
    case 'paused': return `${head}: paused${SEP}${costText(card)}`;
    case 'done': return `${card.kind === 'change' ? 'Changed' : 'Built'} by ${agentsText(card.agents)} in ${fmtElapsed(card.elapsedMs)}${SEP}${costText(card)}`;
    case 'stopped': return `${head}: stopped${SEP}${costText(card)}`;
    case 'failed': return `${head}: failed`;
    case 'interrupted': return `${head}: interrupted by a restart`;
    default: return head;
  }
}

const BACK_FROM = Object.freeze(['done', 'stopped', 'failed', 'interrupted']);

/** Whether a round's receipt offers `Back to before this` (M2): a finished round with a version before it, and no
 *  build open on the design. */
export function canGoBack(block, { buildLive } = {}) {
  return !buildLive && BACK_FROM.includes(block?.state) && block.card?.baseVersion >= 1;
}

// ── The dock ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** At most six pins per message (L5.2): a seventh is refused in the dock and leaves the stage too. */
const MAX_PINS = 6;
// The build statuses with a round open, `paused` included (P4's LIVE_BUILD leaves it out): no going back meanwhile.
const BUILD_LIVE = Object.freeze(['planning', 'building', 'integrating', 'paused']);
// M6: the crew Build fast allows, shown off too (board BuildCalm). P8: the server's caps (`GET /api/design/limits`,
// `limits`) once it has answered, else DESIGN_FAST_LABEL on and `up to 3` off.
const LIMITS_URL = '/api/design/limits';
const fastCap = (on, limits) => (limits ? `up to ${on ? limits.fast : limits.calm}` : (on ? DESIGN_FAST_LABEL : 'up to 3'));
/** The limits answer as `{fast, calm}` when both are whole numbers, else null. */
const limitsOf = (body) => (body && Number.isInteger(body.fast) && Number.isInteger(body.calm) ? { fast: body.fast, calm: body.calm } : null);
const answerLabel = (qs) => (qs.length > 1 ? 'Send answers' : 'Send answer');
/** A chip's words: P4's `pinLabel` (never sent), else the pin's id and tag. */
const pinText = (p) => (typeof p.label === 'string' && p.label ? p.label : `${p.id} · ${p.tag}`);
const activityLabel = (label) => { const l = String(label || 'Thinking'); return l.endsWith('…') ? l : `${l}…`; };
/** How many of a build's milestone lines the thread shows before `Show all`. */
const LINES_SHOWN = 4;
const errorOf = (body, fallback) => (body && typeof body.error === 'string' && body.error ? body.error : fallback);
// The mockup's pin glyph (icons.mjs has none).
const PIN_PATH = 'M12 17v5M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.8l-1.8-.9A2 2 0 0 1 15 10.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z';

/**
 * The Design chat's dock (studio.mjs `createChat`): the thread (`.dsc-scroll.ask-transcript > .dsc-thread.ask-transcript-col`)
 * with the Plan list, the mid-build questions and the build's feed, then the build's live line and the note. Every string reaches the DOM through `textContent`.
 * @param {{doc: Document, host: HTMLElement, design: object, fetch: Function, sendWs?: Function,
 *   confirm?: Function|null, setPick?: (on: boolean) => void,
 *   onRestored?: (r: {version: number, restoredFrom: number}) => void, planList?: {el: HTMLElement}|null,
 *   unpin?: (id: string, path: string) => void, initial?: {text: string, files: object[]}|null,
 *   onBusy?: (on: boolean) => void, pictures?: object|null, onCards?: () => void, onComposerChange?: () => void,
 *   restore?: (text: string) => void}} o  `confirm` is app.js's
 *   confirmModal (absent = go ahead, a throw = no). `initial` is the design start's first message (library.mjs takeStart): once the
 *   thread has loaded the dock sends it, files included; a refusal hands its words to `restore` (the chat's composer) and
 *   says why in the note.
 *   `pictures` is the design's picture log (pictures.mjs `createPictureLog`; the studio feeds it): a live round's
 *   pictures sit after the feed's lines, a finished or paused round's under its receipt row. `onCards`: the dock painted,
 *   so the chat paints its design cards again; `onComposerChange`: that first message went out or came back.
 * @returns {{client: object, composer: object, paintCard: Function, dropCard: Function, pushAskFrame: Function,
 *   pushDesignFrame: Function, addPin: Function, onHello: Function, destroy: Function}}
 */
export function createDesignChat({ doc, host, design, fetch: fetchFn, sendWs = () => {}, confirm: confirmFn = null,
  setPick = () => {}, onRestored = () => {}, planList = null, unpin = () => {}, initial = null, onBusy = () => {}, pictures = null,
  onCards = () => {}, onComposerChange = () => {}, restore = () => {} }) {
  const win = doc.defaultView || globalThis;
  const row0 = design && typeof design === 'object' ? design : {};
  const designId = typeof row0.id === 'string' ? row0.id : '';
  const h = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const iconBtn = (cls, label, name) => {
    const b = h('button', cls);
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.append(icon(doc, name, 16));
    return b;
  };
  const planEl = planList && planList.el && planList.el.nodeType === 1 ? planList.el : null;

  let destroyed = false;
  let pins = [];                // the next message's pins, as P4 hands them over (label included)
  let pointing = false;
  let fast = row0.fast === true;
  let limits = null;            // the server's Build fast caps (P8), asked once per dock: null until they answer
  let buildLive = BUILD_LIVE.includes(row0.status);
  // The build the stage's round belongs to: `design.currentBuild` stays set after a round ends (store.mjs).
  let roundBuild = typeof row0.currentBuild === 'string' && row0.currentBuild ? row0.currentBuild : null;
  let queued = false;
  let wasLive = false;
  let liveId = null;
  const roundHosts = new Map();   // round card id -> {host, round}, the chat's round cards (placeRoot)
  let sentOut = [];             // the pins the chat's last message carried (composer.payload)
  const cardEls = new Map();    // card id -> {sig, el}: a frame never swaps a tile under the pointer
  const askEls = new Map();     // mid-build askId -> {sig, el}
  const restoring = new Set();  // round card ids whose restore is out
  const restoreErr = new Map(); // round card id -> the refusal shown in its row
  const questions = createQuestionState({ designId });
  const narration = createBuildNarration({ designId, kind: row0.kind });
  // A frame or a row that changes what the log shows repaints the thread (its tiles), whatever reached the dock.
  const unsubscribe = pictures ? pictures.subscribe(() => schedule()) : () => {};
  let viewer = null;            // the open picture viewer
  let allLines = false;         // the build's milestone lines: every one, or the last few
  let buildEl = null;
  let buildSig = '';
  let busyTold = null;
  const client = createDesignChatClient({ designId, threadId: row0.threadId, fetch: fetchFn, sendWs, onChange: () => schedule() });
  const orbs = createDotOrbs({ doc, win });

  const root = h('div', 'dsc-root dsc-inline');
  const scroller = h('div', 'dsc-scroll ask-transcript');
  const thread = h('div', 'dsc-thread ask-transcript-col');
  thread.setAttribute('role', 'log');
  // role=log implies polite, and a frame repaints the thread: `sr` says one line per finished reply or question.
  thread.setAttribute('aria-live', 'off');
  thread.setAttribute('aria-label', 'Design chat');
  thread.tabIndex = -1;         // takes the focus of a part that went away
  scroller.append(thread);
  const sr = h('div', 'sr-only dsc-sr');
  sr.setAttribute('aria-live', 'polite');
  const liveEl = h('div', 'dsc-act');
  liveEl.hidden = true;
  const orb = orbs.create(16, 'dsc-orb');
  const liveLabelEl = h('span', 'dsc-act-l');
  liveEl.append(orb, liveLabelEl);
  const noteEl = h('p', 'dsc-note');
  noteEl.hidden = true;
  const pinRow = h('div', 'chat-composer-lead dsc-pins');
  pinRow.setAttribute('role', 'group');
  pinRow.setAttribute('aria-label', 'Pinned parts of the page');
  const pointBtn = iconBtn('btn btn-quiet btn-icon dsc-point', 'Point at the page', 'cursor');
  const sw = makeSwitch(doc, { label: 'Build fast', checked: fast, rowClass: 'dsc-fast dz-fast', inputClass: 'dsc-fast-input' });
  const capEl = h('span', 'dsc-fast-cap dz-fast-n');
  sw.row.append(capEl);
  // Pictures under Build fast, read from the design row; the image service's state is asked for when the dock is made
  // and at each open of the gear. The popup opens upward, so a row that appears while it is open places it again.
  const pics = createPicturesRow({ doc, fetch: fetchFn, checked: typeof row0.pictures === 'boolean' ? row0.pictures : DESIGN_PICTURES_DEFAULT });
  const loadPics = () => pics.load().then((c) => { if (c) settings.reposition(); });
  // A video's Sound row under Pictures (SPEC U6), asked for at the same times: Change puts the sound card in this chat
  // and closes the popup, or says in the dock's note why it did not.
  const sound = createSoundRow({ doc, fetch: fetchFn, designId, kind: row0.kind, onResult: ({ close, note }) => {
    if (destroyed) return;
    if (close) settings.close();
    setNote(note);
  } });
  const loadSound = () => sound.load().then((c) => { if (c) settings.reposition(); });
  // The models and Build fast sit in one popup behind a gear: the chat's composer takes Point and the gear, no more.
  const settings = createComposerSettings({ doc, win, mode: 'up-end', onOpen: () => { void loadPics(); void loadSound(); } });
  // The lead's and the builders' models, remembered on the design (PATCH): a change applies from the next round.
  const pills = createModelPills({ doc, win, fetch: fetchFn, mode: 'beside', parent: settings.panel, url: () => (designId ? `/api/design/${enc(designId)}/models` : null),
    save: async (role, pick) => {
      setNote('');
      try {
        const r = await fetchFn(`/api/design/${enc(designId)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ models: { [role]: pick } }) });
        if (r.ok) return '';
        const error = errorOf(await readJson(r), `The model was not saved (HTTP ${r.status}).`);
        if (!destroyed) setNote(error);
        return error;
      } catch {
        if (!destroyed) setNote('The model was not saved.');
        return 'The model was not saved.';
      }
    } });
  settings.fill(pills.el, settings.divider(), sw.row, pics.el, sound.divider, sound.el);
  const foot = h('div', 'ask-composer dsc-composer');
  foot.append(liveEl, noteEl);
  root.append(scroller, foot, sr);
  host.replaceChildren(root);

  /** Why something did not happen ('' clears it), said once through the live region. */
  function setNote(text) {
    noteEl.textContent = text || '';
    noteEl.hidden = !text;
    if (text) sr.replaceChildren(h('div', null, text));
  }

  // ── pins (C-6 `picked` plus P4's `label`) ───────────────────────────────────────────────────────────────────
  function pinIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const s = doc.createElementNS(NS, 'svg');
    const attrs = { viewBox: '0 0 24 24', width: '13', height: '13', fill: 'none', stroke: 'currentColor', 'stroke-width': '2',
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
    for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
    const path = doc.createElementNS(NS, 'path');
    path.setAttribute('d', PIN_PATH);
    s.append(path);
    return s;
  }
  function paintPins() {
    const at = [...pinRow.querySelectorAll('.dsc-pin-x')].indexOf(doc.activeElement);
    pinRow.replaceChildren(...pins.map((p) => {
      const words = pinText(p);
      const el = h('span', 'dsc-pin dz-pin-chip');
      el.title = words;
      el.append(pinIcon(), h('span', null, words));
      const x = h('button', 'dz-pin-x dsc-pin-x');
      x.type = 'button';
      x.title = 'Remove';
      x.setAttribute('aria-label', `Remove ${words}`);
      x.append(icon(doc, 'x', 12));
      x.addEventListener('click', () => removePin(p));
      el.append(x);
      return el;
    }));
    if (at >= 0) {
      const xs = [...pinRow.querySelectorAll('.dsc-pin-x')];
      (xs[Math.min(at, xs.length - 1)] || thread).focus({ preventScroll: true });
    }
  }
  /** A chip's × also takes its box off the stage. */
  function removePin(p) {
    pins = pins.filter((x) => x !== p);
    unpin(p.id, p.path);
    paintPins();
  }
  function paintPoint() { pointBtn.setAttribute('aria-pressed', String(pointing)); }
  pointBtn.addEventListener('click', () => {
    pointing = !pointing;
    paintPoint();
    setPick(pointing);
  });
  /** One click, one pin: a landed pick turns Point off. A seventh, refused, leaves the stage too; a pin already
   *  chipped (same id and path) is not added twice. */
  function addPin(p) {
    if (destroyed || !p || typeof p !== 'object' || typeof p.id !== 'string' || typeof p.path !== 'string') return;
    pointing = false;
    paintPoint();
    setPick(false);
    if (pins.some((x) => x.id === p.id && x.path === p.path)) return;
    if (pins.length >= MAX_PINS) {
      setNote(`At most ${MAX_PINS} pins`);
      unpin(p.id, p.path);
      return;
    }
    pins = [...pins, p];
    paintPins();
  }
  /** P4's stage starts a fresh round on a new build (stage-model.mjs freshRound: no pins, no pick): so does the dock. */
  function onBuildFrame(f) {
    if (typeof f.buildId !== 'string' || !f.buildId || typeof f.status !== 'string') return;
    buildLive = BUILD_LIVE.includes(f.status);
    if (f.buildId === roundBuild) return;
    roundBuild = f.buildId;
    if (pins.length) { pins = []; paintPins(); }
    if (pointing) { pointing = false; paintPoint(); }
  }
  /** A late joiner's (or a reconnect's) `design-snapshot` says the build's status (C-5 `build.status`): the receipt
   *  rows' Back follows it. Only the dock's own round: the stage takes only its own build's snapshot. */
  function onSnapshotFrame(f) {
    if (typeof f.buildId === 'string' && f.buildId === roundBuild && f.build && typeof f.build.status === 'string') {
      buildLive = BUILD_LIVE.includes(f.build.status);
    }
  }
  /** What a design frame can change on screen: the mid-build questions (their cards, the `sr` line), the build's feed and
   *  whether a build is open (each receipt row's Back). A new round's chips and Point repaint in onBuildFrame. */
  const frameShown = () => JSON.stringify([buildLive, questions.list().map((q) => [q.askId, q.state, q.buildId, q.heading, q.questions]), feedShown()]);
  /** The live round's tiles (a quiet one per picture in the making, else the last made one of its name). */
  const livePics = (v) => (v.live && pictures && Number.isSafeInteger(v.round) ? pictures.shown(v.round, { live: true }) : []);
  /** The build's milestone lines and live tiles the thread shows now: none while no build runs, or it has neither. */
  function feedShown(v = narration.view()) {
    const pics = livePics(v);
    return v.live && (v.lines.length || pics.length) ? [v.lines, pics.map((p) => [p.name, p.state, p.id])] : null;
  }
  /** A round that is not live now: its pictures sit under its receipt row (a live one's are in the feed, a paused one is
   *  not live). */
  const settled = (r) => { const v = narration.view(); return !(v.live && v.round === r); };

  // ── Build fast (L5.10): remembered on the design ─────────────────────────────────────────────────────────────
  function paintFast() {
    sw.input.checked = fast;
    capEl.textContent = fastCap(fast, limits);
  }
  sw.input.addEventListener('change', async () => {
    const want = sw.input.checked;
    fast = want;
    paintFast();
    setNote('');
    sw.input.disabled = true;
    let error = '';
    try {
      const r = await fetchFn(`/api/design/${enc(designId)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fast: want }) });
      if (!r.ok) error = errorOf(await readJson(r), `Build fast was not saved (HTTP ${r.status}).`);
    } catch {
      error = 'Build fast was not saved.';
    }
    if (destroyed) return;
    sw.input.disabled = false;
    if (error) {
      fast = !want;
      paintFast();
      setNote(error);
    }
  });

  // ── Pictures (SPEC D7): remembered on the design, as Build fast. A round already running takes off at its next ask
  // (the build asks the switch before each one) and on from the next round (its picture desk opens as a round starts).
  pics.input.addEventListener('change', async () => {
    const want = pics.input.checked;
    setNote('');
    pics.input.disabled = true;
    let error = '';
    try {
      const r = await fetchFn(`/api/design/${enc(designId)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pictures: want }) });
      if (!r.ok) error = errorOf(await readJson(r), `The Pictures switch was not saved (HTTP ${r.status}).`);
    } catch {
      error = 'The Pictures switch was not saved.';
    }
    if (destroyed) return;
    pics.input.disabled = false;
    if (error) {
      pics.input.checked = !want;
      setNote(error);
    }
  });

  // ── the first message (the chat's own send carries every other: `composer.payload`) ───────────────────────────
  /** The design start's message, with the pins on screen. Pins clear only once it is in; a refusal says why in the note. */
  async function sendNow(text, files) {
    if (destroyed || client.busy()) return { ok: false, error: 'A message is already on its way.' };
    setNote('');
    onComposerChange();
    const out = pins.slice();
    const r = await client.send(text, { pins: out, attachments: files });
    onComposerChange();
    if (destroyed) return r;
    if (r && r.ok) {
      if (out.length) {
        // P4 keeps a pin's box until unpin or the next round, and a reply may start no round.
        pins = pins.filter((p) => !out.includes(p));
        for (const p of out) unpin(p.id, p.path);
        paintPins();
      }
    } else {
      setNote((r && r.error) || 'Not sent.');
    }
    schedule();
    return r;
  }

  // ── round receipts: `Back to before this` (M2, L5.7) ────────────────────────────────────────────────────────
  async function goBack(b) {
    const c = b.card;
    if (restoring.has(b.id) || !canGoBack(b, { buildLive })) return;
    // Marked before the question: a second press while it is open asks nothing and posts nothing, and the row's
    // Back waits disabled.
    restoring.add(b.id);
    schedule();
    let yes = true;
    if (typeof confirmFn === 'function') {
      try {
        yes = Boolean(await confirmFn({ title: 'Go back to before this round?', message: `The page returns to how it was before round ${c.round}.`,
          confirmLabel: 'Go back', cancelLabel: 'Stay' }));
      } catch { yes = false; }
    }
    if (destroyed) return;
    // A build that started while the question was open: no going back during a build.
    if (!yes || !canGoBack(b, { buildLive })) {
      restoring.delete(b.id);
      schedule();
      return;
    }
    restoreErr.delete(b.id);
    schedule();
    let error = '';
    let body = {};
    try {
      const r = await postJson(fetchFn, `/api/design/${enc(designId)}/versions/${enc(String(c.baseVersion))}/restore`, { round: c.round });
      body = await readJson(r);
      if (!r.ok) error = errorOf(body, `The page was not restored (HTTP ${r.status}).`);
    } catch {
      error = 'The page was not restored.';
    }
    restoring.delete(b.id);
    if (destroyed) return;
    if (error) restoreErr.set(b.id, error);
    else onRestored({ version: body.version, restoredFrom: body.restoredFrom });
    schedule();
  }
  function roundRow(b) {
    const el = h('div', 'dsc-round dz-reply dz-reply-meta');
    el.append(h('span', 'dsc-round-text', roundRowText(b.card, b.state)));
    if (canGoBack(b, { buildLive })) {
      const back = h('button', 'btn btn-sm btn-quiet dsc-back', 'Back to before this');
      back.type = 'button';
      back.disabled = restoring.has(b.id);
      back.addEventListener('click', () => { void goBack(b); });
      el.append(back);
    }
    const err = h('span', 'dsc-round-err', restoreErr.get(b.id) || '');
    err.setAttribute('role', 'status');
    err.hidden = !restoreErr.has(b.id);
    el.append(err);
    return el;
  }

  // ── question cards: only buildChatQuestion and buildChatReceipt ──────────────────────────────────────────────
  /** A `fields` card (design_questions' second shape): the ask-forms renderer inside the ask-card grammar: the heading
   *  with its `?` disc, one white panel holding the components, the pill footer. Answered, it stays with what was
   *  given, read-only; closed unanswered, one line. */
  function formCard(b) {
    const c = b.card;
    if (b.state !== 'asking' && b.state !== 'answered') return buildChatReceipt(doc, 'Not answered');
    const answered = b.state === 'answered';
    const el = h('section', answered ? 'chat-rc-q chat-q dsc-form is-answered' : 'chat-rc-q chat-q dsc-form');
    const head = h('h3', 'chat-rc-q-head', typeof c.heading === 'string' ? c.heading : '');
    head.id = `chat-q-${b.id}-h`;
    el.setAttribute('aria-labelledby', head.id);
    const panel = h('div', 'qpanel');
    panel.dataset.kind = 'form';
    const body = h('div', 'qbody');
    const count = h('span', 'qanswered');
    const go = h('button', 'btn btn-primary', 'Send answers');
    go.type = 'button';
    go.dataset.qpanelSubmit = '';
    const err = h('div', 'chat-rc-q-err');
    err.setAttribute('role', 'status');
    err.hidden = true;
    let busy = false;
    const paintCount = () => {
      const p = form.progress();
      count.textContent = p.total ? `${p.done} of ${p.total} answered` : '';
      count.hidden = !p.total;
      go.disabled = busy;
    };
    const form = renderAskForm({ answerSchema: c.form.answerSchema, layout: c.form.layout, data: {}, files: [] }, {
      doc, readonly: answered, values: answered && c.answers && typeof c.answers === 'object' && !Array.isArray(c.answers) ? c.answers : null,
      onChange: () => paintCount(),
    });
    body.append(form.el);
    if (!answered) {
      const foot = h('div', 'qpanel-foot');
      foot.append(count, go);
      body.append(foot);
      go.addEventListener('click', async () => {
        if (busy) return;
        const out = form.collect();
        form.setErrors(out.errors);            // the marks always show the last verdict
        if (out.errors.length) return;
        busy = true;
        err.hidden = true;
        paintCount();
        try {
          await client.answerForm(b.id, out.values);   // the card stays busy: it waits for its answered state
        } catch (e) {
          busy = false;
          if (Array.isArray(e && e.errors)) form.setErrors(e.errors);
          err.textContent = (e && e.message) || 'Answer not sent';
          err.hidden = false;
          paintCount();
          go.focus();
        }
      });
      paintCount();
    }
    panel.append(body);
    const wrap = h('div', 'chat-rc-qbody');
    wrap.append(panel);
    el.append(head, wrap, err);
    el.__dispose = () => form.dispose();
    return el;
  }
  function clarifyCard(b) {
    const c = b.card;
    if (c.form && typeof c.form === 'object' && Array.isArray(c.form.layout)) return formCard(b);
    const qs = Array.isArray(c.questions) ? c.questions : [];
    const spec = { id: `chat-q-${b.id}`, heading: c.heading, questions: qs, submitLabel: () => answerLabel(qs) };
    if (b.state === 'asking') return buildChatQuestion(doc, { ...spec, onSubmit: (p) => client.answerCard(b.id, p) }).el;
    if (b.state === 'answered') {
      const answers = (Array.isArray(c.answers) ? c.answers : []).filter((a) => a && typeof a.id === 'string');
      return buildChatQuestion(doc, { ...spec, answered: new Map(answers.map((a) => [a.id, a.value])) }).el;
    }
    return buildChatReceipt(doc, 'Not answered');
  }
  /** A `design-sound` card (sound-card.mjs): answered through the card route, a voice's sample from the sound route. */
  function soundCard(b) {
    return buildSoundCard(doc, { block: b, onSubmit: (v) => client.answerForm(b.id, v), sampleUrl: (id) => `/api/sound/voices/${enc(id)}/sample` });
  }
  function buildQuestion(q) {
    if (q.state === 'closed') return buildChatReceipt(doc, 'Closed: the agent moved on');
    const qs = Array.isArray(q.questions) ? q.questions : [];
    const spec = { id: `design-q-${q.askId}`, heading: q.heading, questions: qs, submitLabel: () => answerLabel(qs) };
    if (q.state === 'answered') return buildChatQuestion(doc, { ...spec, answered: q.picks instanceof Map ? q.picks : new Map() }).el;
    return buildChatQuestion(doc, { ...spec, onSubmit: async (p) => {
      questions.mark(q.askId, await answerBuildQuestion({ designId, fetch: fetchFn }, q, p), p);
      schedule();
    } }).el;
  }
  /** A card's element, reused while its signature holds (chat-dock.mjs): a frame never swaps a tile under the pointer.
   *  An element it replaces is disposed (a sound card's sample stops). */
  function cached(map, key, sig, make, seen) {
    seen.add(key);
    const hit = map.get(key);
    if (hit && hit.sig === sig) return hit.el;
    if (hit && hit.el && typeof hit.el.__dispose === 'function') hit.el.__dispose();
    const el = make();
    map.set(key, { sig, el });
    return el;
  }
  function prune(map, seen) {
    for (const k of [...map.keys()]) {
      if (seen.has(k)) continue;
      const gone = map.get(k).el;
      if (gone && typeof gone.__dispose === 'function') gone.__dispose();
      map.delete(k);
    }
  }
  // buildLive in the signature: a `building` frame must not reuse a row whose Back is still enabled.
  const roundSig = (b) => JSON.stringify([b.state, b.card, buildLive, restoring.has(b.id), restoreErr.get(b.id) || '']);
  /** A design card of the Chat page's transcript (`host` is the card's own element there), drawn once and kept while
   *  nothing it shows changed: a question, a sound card, or a round's receipt with its Back and, once the round ended, its
   *  pictures. */
  function paintCard(host, b) {
    if (destroyed || !host || !b || typeof b.id !== 'string' || !b.card || typeof b.card !== 'object') return;
    // Another design's card (several designs per chat): never this design's pictures or a Back that restores this
    // design. Declined, its receipt line is drawn instead (chat-cards.mjs). A card naming no design is drawn as before.
    if (typeof b.card.designId === 'string' && b.card.designId !== designId) return false;
    const t = b.card.type;
    const r = b.card.round;
    const tiles = t === 'design-round' && pictures && Number.isSafeInteger(r) && settled(r) ? pictures.shown(r, { live: false }) : [];
    // A sound card by its state and step only: a saved key's refusal flips `keyNeeded` before its 422 lands, and a new
    // element would lose the pick, the error line and the focus.
    const sig = t === 'design-round' ? JSON.stringify([roundSig(b), tiles.length ? pictures.sig(r) : ''])
      : t === 'design-sound' ? `${b.state}|${b.card.step}` : JSON.stringify([b.state, b.card]);
    const make = () => {
      if (t === 'design-questions') return clarifyCard(b);
      if (t === 'design-sound') return soundCard(b);
      const row = roundRow(b);
      if (!tiles.length) return row;
      const box = h('div', 'dsc-round-box');
      box.append(row, createPictureStrip({ doc, designId, pictures: tiles, onOpen: openViewer }));
      return box;
    };
    const el = cached(cardEls, b.id, sig, make, new Set());
    if (host.firstChild !== el) host.replaceChildren(el);
    if (t === 'design-round') roundHosts.set(b.id, { host, round: Number.isSafeInteger(r) ? r : 0 });
    placeRoot();
  }
  /** The plan, the build's questions and its feed belong to the newest round, so they sit under that round's
   *  card in the chat (later messages follow them); with no round card on screen yet, in the dock's own slot. */
  function placeRoot() {
    if (destroyed) return;
    let best = null;
    // A card's host is built before the chat puts it in place: not on screen yet still counts. The chat drops a card
    // it took away (dropCard), which leaves this list.
    for (const e of roundHosts.values()) if (!best || e.round >= best.round) best = e;
    const target = best ? best.host : host;
    if (root.parentNode !== target || target.lastChild !== root) target.append(root);
  }

  // ── render ─────────────────────────────────────────────────────────────────────────────────────────────────
  /** The running build in sentences (narration.mjs): its milestones so far, the last few unless asked for all, then
   *  the round's pictures so far (boards BuildMaking, DeckDone). What it does right now is the live line under it.
   *  Null when no build runs, or it has neither a line nor a picture to show. */
  function buildFeed() {
    const v = narration.view();
    const shown = feedShown(v);
    if (!shown) { buildEl = null; buildSig = ''; return null; }
    const sig = JSON.stringify([shown, allLines]);
    if (buildEl && sig === buildSig) return buildEl;
    const el = h('div', 'dsc-build dz-reply');
    const hiddenN = allLines ? 0 : Math.max(0, v.lines.length - LINES_SHOWN);
    if (v.lines.length > LINES_SHOWN) {
      const more = h('button', 'dsc-build-more', allLines ? 'Show fewer' : `Show all ${v.lines.length}`);
      more.type = 'button';
      more.addEventListener('click', () => { allLines = !allLines; schedule(); });
      el.append(more);
    }
    for (const l of v.lines.slice(hiddenN)) el.append(h('p', l.tone === 'fail' ? 'dsc-build-line is-fail' : 'dsc-build-line', l.text));
    const pics = livePics(v);
    if (pics.length) el.append(createPictureStrip({ doc, designId, pictures: pics, onOpen: openViewer }));
    buildEl = el;
    buildSig = sig;
    return el;
  }
  /** A made picture's viewer (one at a time). Its close hands the focus back to the tile, or to the tile painted in
   *  its place (found by its round and name, never by a selector built from the name), else to the thread. */
  function openViewer(p, tile) {
    if (viewer) viewer.close({ restore: false });
    const key = `${p.round}|${p.name}`;
    const refocus = () => {
      for (const b of thread.querySelectorAll('button.dsc-pic')) {
        if (b.dataset.pic === key) { b.focus(); return; }
      }
      thread.focus();
    };
    viewer = openPictureViewer({ doc, designId, picture: p, opener: tile, refocus });
  }
  /** The live line and its orb: the running build in one sentence (`3 agents are working on Hero, Pricing and Footer · 2 of
   *  12 done…`), else nothing. The chat's own turn is the chat's to show. */
  function paintPhase() {
    const { phase } = narration.view();
    const text = phase ? activityLabel(phase) : '';
    if (liveLabelEl.textContent !== text) liveLabelEl.textContent = text;
    liveEl.hidden = !phase;
    orbs.set(orb, phase ? 'tool' : 'rest');
  }
  /** Tells the stage whether the chat is at work, so an empty stage can say so. */
  function tellBusy() {
    const busy = client.busy();
    if (busy !== busyTold) { busyTold = busy; try { onBusy(busy); } catch { /* the stage's line is cosmetic */ } }
  }
  const announced = new Set();   // mid-build askIds already said
  function announce(msgs, finishedId) {
    const lines = [];
    const done = finishedId ? msgs.find((x) => x && x.id === finishedId) : null;
    if (done) lines.push(done.status === 'error' ? 'The reply failed.' : 'Reply finished.');
    for (const q of questions.list()) {
      if (q.state !== 'open' || announced.has(q.askId)) continue;
      announced.add(q.askId);
      lines.push(typeof q.heading === 'string' && q.heading ? q.heading : 'A build question');
    }
    if (lines.length) sr.replaceChildren(...lines.map((line) => h('div', null, line)));
  }
  /** The thread's parts in order, moving only what is out of place: a reused part is never taken out and put back, so a
   *  selection or the focus inside it survives the repaint. */
  function placeKids(kids) {
    const keep = new Set(kids);
    for (const n of [...thread.childNodes]) if (!keep.has(n)) n.remove();
    let at = thread.firstChild;
    for (const k of kids) {
      if (k === at) { at = at.nextSibling; continue; }
      thread.insertBefore(k, at);
    }
  }
  /** The thread again: the Plan list (plan-list.mjs paints it), the build's questions and its feed, each reused while
   *  it shows the same; then the live line, and the chat's own design cards (`onCards`). */
  function render() {
    if (destroyed) return;
    const m = client.model();
    const live = m ? m.live() : null;
    const finishedId = wasLive && !live ? liveId : null;
    wasLive = Boolean(live);
    liveId = live ? live.messageId : null;
    const focused = thread.contains(doc.activeElement) ? doc.activeElement : null;
    const seenAsks = new Set();
    const kids = planEl ? [planEl] : [];
    for (const q of questions.list()) {
      kids.push(cached(askEls, q.askId, JSON.stringify([q.state, q.buildId, q.heading, q.questions]), () => buildQuestion(q), seenAsks));
    }
    prune(askEls, seenAsks);
    const feed = buildFeed();
    if (feed) kids.push(feed);
    placeKids(kids);
    paintPhase();
    tellBusy();
    if (focused && focused.isConnected) { if (doc.activeElement !== focused) focused.focus({ preventScroll: true }); }
    else if (focused) thread.focus({ preventScroll: true });
    announce(m ? m.messages() : [], finishedId);
    try { onCards(); } catch { /* the Chat page's own trouble */ }   // a Back's state, a build going live
  }
  /** One repaint for everything that changed in this tick. */
  function schedule() {
    if (destroyed || queued) return;
    queued = true;
    Promise.resolve().then(() => { queued = false; render(); });
  }

  paintPoint();
  paintFast();
  paintPins();
  render();
  void pills.load();
  void loadPics();
  void loadSound();
  (async () => {
    let body = null;
    try {
      const r = await fetchFn(LIMITS_URL);
      body = r.ok ? await readJson(r) : null;
    } catch {
      body = null;
    }
    const got = limitsOf(body);
    if (destroyed || !got) return;
    limits = got;
    paintFast();
  })();
  client.open().then(async () => {
    if (destroyed || !initial || typeof initial.text !== 'string' || !initial.text.trim()) return;
    const files = (Array.isArray(initial.files) ? initial.files : []).filter((f) => f && typeof f.name === 'string' && typeof f.dataBase64 === 'string');
    const r = await sendNow(initial.text, files);
    if (!(r && r.ok) && !destroyed) restore(initial.text);
  }).catch(() => {});
  return {
    client,
    /** What the chat's composer shows and calls (ask-panel setComposerExt): the pin chips in its lead row, Point and the
     *  gear in its row, and this design with its pins on the chat's own message. */
    composer: {
      lead: pinRow,
      nodes: [pointBtn],
      endNodes: [settings.el],
      // The pins on screen ride the message; they clear once it is in.
      payload: () => { sentOut = pins.slice(); return { design: { designId, pins: trimPins(sentOut) } }; },
      sent: () => {
        const out = sentOut;
        sentOut = [];
        if (destroyed || !out.length) return;
        pins = pins.filter((p) => !out.includes(p));
        for (const p of out) unpin(p.id, p.path);
        paintPins();
      },
    },
    paintCard,
    /** The Chat page dropped a design card: its element goes (a sound card's sample stops). */
    dropCard(id) {
      if (roundHosts.delete(id)) Promise.resolve().then(placeRoot);   // a rebuilt card paints its new host first
      const hit = cardEls.get(id);
      if (!hit) return;
      if (hit.el && typeof hit.el.__dispose === 'function') hit.el.__dispose();
      cardEls.delete(id);
    },
    pushAskFrame(f) { if (!destroyed) client.pushFrame(f); },
    /** C-5 frames of this design: questions, the open build and a new round. Text-only `design-delta` frames change
     *  nothing here; the rest repaint only when they changed what the thread shows (M5). */
    pushDesignFrame(f) {
      if (destroyed || !f || typeof f !== 'object' || f.designId !== designId || f.type === 'design-delta') return;
      const was = frameShown();
      const phaseWas = narration.view().phase;
      questions.push(f);
      narration.push(f);
      if (f.type === 'design-build') onBuildFrame(f);
      else if (f.type === 'design-snapshot') onSnapshotFrame(f);
      // Most of a build's frames (design-agent, -file, -section, -plan, a design-build's stats) change nothing drawn here.
      if (frameShown() !== was) schedule();
      // What the build does right now changes with most agent frames: only the live line, never the thread.
      else if (narration.view().phase !== phaseWas) paintPhase();
    },
    addPin,
    onHello() { if (!destroyed) client.onHello(); },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      // No focus goes into a dock being taken down.
      if (viewer) viewer.close({ restore: false });
      // A sound card's sample never outlives its card.
      for (const { el } of cardEls.values()) if (el && typeof el.__dispose === 'function') el.__dispose();
      unsubscribe();
      orbs.destroy();
      pills.destroy();
      settings.destroy();
      root.remove();
    },
  };
}
