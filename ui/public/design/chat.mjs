import { UNREACHABLE_DETAIL } from '../action-errors.mjs';
import { fmtElapsed } from './stage-model.mjs';
import { button, h as node } from '../dom.mjs';
import { safeJson } from '../http.mjs';
import { icon, strokeSvg } from '../icons.mjs';
import { makeSwitch } from '../switch.mjs';
import { buildChatQuestion, buildChatReceipt } from '../chat/question.mjs';
import { createSurfaceChatClient } from '../chat/surface-client.mjs';
import { createDotOrbs } from '../dot-orb.mjs';
import { DESIGN_FAST_LABEL, DESIGN_PICTURES_DEFAULT, OPEN_BUILD_STATUSES } from '../../../src/shared/design-names.mjs';
import { fmtUsd } from '../../../src/shared/format.mjs';
import { createModelPills } from './model-pills.mjs';
import { createComposerSettings, createPicturesRow, createSoundRow } from './composer-settings.mjs';
import { createBuildNarration } from './narration.mjs';
import { createPictureStrip, openPictureViewer } from './pictures.mjs';
import { buildSoundCard } from './sound-card.mjs';
import { renderAskForm } from '../ask/form-renderer.mjs';

const enc = encodeURIComponent;
const postJson = (fetchFn, url, body) => fetchFn(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
const sendAnswer = async (...a) => {
  try { return await postJson(...a); } catch (err) { throw new Error(`It may not have been sent. ${UNREACHABLE_DETAIL}`, { cause: err }); }
};
const answersOf = (picks) => [...(picks instanceof Map ? picks : new Map())].map(([id, value]) => ({ id, value }));
const trimPins = (pins) => (Array.isArray(pins) ? pins : [])
  .filter((p) => p && typeof p === 'object')
  .map((p) => ({ id: p.id, path: p.path, tag: p.tag, text: p.text, html: p.html }));

export function createDesignChatClient({ designId, threadId: initial = null, fetch: fetchFn, sendWs, onChange } = {}) {
  const client = createSurfaceChatClient({
    fetch: fetchFn, sendWs, onChange,
    initialThreadId: typeof initial === 'string' ? initial : null,
    isOwn: (thread) => (Array.isArray(thread.designs) ? thread.designs.some((d) => d && d.id === designId) : thread.designId === designId),
    async createThread(post) {
      const { status, body } = await post('/api/ask/threads', { mode: 'design', designId });
      if (status === 201 && body.thread && typeof body.thread.id === 'string') return { thread: body.thread };
      if (status === 409 && typeof body.threadId === 'string' && body.threadId) return { threadId: body.threadId };
      return { error: body.error || `HTTP ${status}` };
    },
    loadError: 'This chat could not be loaded. Try again.',
    extraBody: ({ pins = [] }) => ({ context: { view: 'design' }, design: { designId, pins: trimPins(pins) } }),
  });
  async function postAnswers(cardId, answers) {
    const threadId = client.threadId();
    if (!threadId) throw new Error('Answer not sent');
    const r = await sendAnswer(fetchFn, `/api/ask/threads/${enc(threadId)}/cards/${enc(cardId)}`, { answers });
    const body = await safeJson(r);
    if (!r.ok) throw Object.assign(new Error(body.error || 'Answer not sent'), Array.isArray(body.errors) ? { errors: body.errors } : {});
    return body;
  }
  return {
    ...client,
    answerCard: (cardId, picks) => postAnswers(cardId, answersOf(picks)),
    answerForm: (cardId, values) => postAnswers(cardId, values),
  };
}

const QUESTION_END = Object.freeze(['paused', 'done', 'stopped', 'error', 'interrupted']);
const openQuestion = (q, buildId) => ({ buildId, agentId: q.agentId, askId: q.askId, job: q.job, heading: q.heading, questions: q.questions, state: 'open' });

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
    mark(askId, state, picks) {
      items = items.map((q) => (q.askId === askId ? { ...q, state, ...(picks instanceof Map ? { picks } : {}) } : q));
    },
  };
}

export async function answerBuildQuestion({ designId, fetch: fetchFn }, q, picks) {
  const r = await sendAnswer(fetchFn, `/api/design/${enc(designId)}/builds/${enc(q.buildId)}/answer`, { askId: q.askId, answers: answersOf(picks) });
  if (r.ok) return 'answered';
  const body = await safeJson(r);
  if (r.status === 409 && body?.code !== 'credential-missing') return 'closed';
  throw new Error(body?.error || 'Answer not sent');
}

const SEP = ' · ';
const costText = (card) => (card.costKnown && Number.isFinite(card.costUsd) ? fmtUsd(card.costUsd, { round: 'fixed' }) : 'cost unknown');
const agentsText = (n) => {
  const count = Number.isSafeInteger(n) && n > 0 ? n : 0;
  return `${count} agent${count === 1 ? '' : 's'}`;
};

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

export function canGoBack(block, { buildLive } = {}) {
  return !buildLive && BACK_FROM.includes(block?.state) && block.card?.baseVersion >= 1;
}

const MAX_PINS = 6;
const LIMITS_URL = '/api/design/limits';
const fastCap = (on, limits) => (limits ? `up to ${on ? limits.fast : limits.calm}` : (on ? DESIGN_FAST_LABEL : 'up to 3'));
const limitsOf = (body) => (body && Number.isInteger(body.fast) && Number.isInteger(body.calm) ? { fast: body.fast, calm: body.calm } : null);
const answerLabel = (qs) => (qs.length > 1 ? 'Send answers' : 'Send answer');
const pinText = (p) => (typeof p.label === 'string' && p.label ? p.label : `${p.id} · ${p.tag}`);
const activityLabel = (label) => { const l = String(label || 'Thinking'); return l.endsWith('…') ? l : `${l}…`; };
const LINES_SHOWN = 4;
const errorOf = (body, fallback) => (body && typeof body.error === 'string' && body.error ? body.error : fallback);
const PIN_PATH = 'M12 17v5M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.8l-1.8-.9A2 2 0 0 1 15 10.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z';

export function createDesignChat({ doc, host, design, fetch: fetchFn, sendWs = () => {}, confirm: confirmFn = null,
  setPick = () => {}, onRestored = () => {}, planList = null, unpin = () => {}, initial = null, onBusy = () => {}, pictures = null,
  onCards = () => {}, onComposerChange = () => {}, restore = () => {} }) {
  const win = doc.defaultView || globalThis;
  const row0 = design && typeof design === 'object' ? design : {};
  const designId = typeof row0.id === 'string' ? row0.id : '';
  const h = (tag, cls, text) => node(doc, tag, cls, text);
  const planEl = planList && planList.el && planList.el.nodeType === 1 ? planList.el : null;

  let destroyed = false;
  let pins = [];
  let pointing = false;
  let fast = row0.fast === true;
  let limits = null;
  let buildLive = OPEN_BUILD_STATUSES.includes(row0.status);
  let roundBuild = typeof row0.currentBuild === 'string' && row0.currentBuild ? row0.currentBuild : null;
  let queued = false;
  let wasLive = false;
  let liveId = null;
  const roundHosts = new Map();
  let sentOut = [];
  const cardEls = new Map();
  const askEls = new Map();
  const restoring = new Set();
  const restoreErr = new Map();
  const questions = createQuestionState({ designId });
  const narration = createBuildNarration({ designId, kind: row0.kind });
  const unsubscribe = pictures ? pictures.subscribe(() => schedule()) : () => {};
  let viewer = null;
  let allLines = false;
  let buildEl = null;
  let buildSig = '';
  let busyTold = null;
  const client = createDesignChatClient({ designId, threadId: row0.threadId, fetch: fetchFn, sendWs, onChange: () => schedule() });
  const orbs = createDotOrbs({ doc, win });

  const root = h('div', 'dsc-root dsc-inline');
  const scroller = h('div', 'dsc-scroll ask-transcript');
  const thread = h('div', 'dsc-thread ask-transcript-col');
  thread.setAttribute('role', 'log');
  thread.setAttribute('aria-live', 'off');
  thread.setAttribute('aria-label', 'Design chat');
  thread.tabIndex = -1;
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
  const pointBtn = button(doc, null, { variant: 'quiet', cls: 'btn-icon dsc-point', icon: icon(doc, 'cursor', 16),
    title: 'Point at the page', label: 'Point at the page' });
  const sw = makeSwitch(doc, { label: 'Build fast', checked: fast, rowClass: 'dsc-fast dz-fast', inputClass: 'dsc-fast-input' });
  const capEl = h('span', 'dsc-fast-cap dz-fast-n');
  sw.row.append(capEl);
  const pics = createPicturesRow({ doc, fetch: fetchFn, checked: typeof row0.pictures === 'boolean' ? row0.pictures : DESIGN_PICTURES_DEFAULT });
  const loadPics = () => pics.load().then((c) => { if (c) settings.reposition(); });
  const sound = createSoundRow({ doc, fetch: fetchFn, designId, kind: row0.kind, onResult: ({ close, note }) => {
    if (destroyed) return;
    if (close) settings.close();
    setNote(note);
  } });
  const loadSound = () => sound.load().then((c) => { if (c) settings.reposition(); });
  const settings = createComposerSettings({ doc, win, mode: 'up-end', onOpen: () => { void loadPics(); void loadSound(); } });
  const pills = createModelPills({ doc, win, fetch: fetchFn, mode: 'beside', parent: settings.panel, url: () => (designId ? `/api/design/${enc(designId)}/models` : null),
    save: async (role, pick) => {
      setNote('');
      try {
        const r = await fetchFn(`/api/design/${enc(designId)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ models: { [role]: pick } }) });
        if (r.ok) return '';
        const error = errorOf(await safeJson(r), `The model was not saved (HTTP ${r.status}).`);
        if (!destroyed) setNote(error);
        return error;
      } catch {
        const error = `The model may not have been saved. ${UNREACHABLE_DETAIL}`;
        if (!destroyed) setNote(error);
        return error;
      }
    } });
  settings.fill(pills.el, settings.divider(), sw.row, pics.el, sound.divider, sound.el);
  const foot = h('div', 'ask-composer dsc-composer');
  foot.append(liveEl, noteEl);
  root.append(scroller, foot, sr);
  host.replaceChildren(root);

  function setNote(text) {
    noteEl.textContent = text || '';
    noteEl.hidden = !text;
    if (text) sr.replaceChildren(h('div', null, text));
  }

  const pinIcon = () => strokeSvg(doc, PIN_PATH, { size: 13 });
  function paintPins() {
    const at = [...pinRow.querySelectorAll('.dsc-pin-x')].indexOf(doc.activeElement);
    pinRow.replaceChildren(...pins.map((p) => {
      const words = pinText(p);
      const el = h('span', 'dsc-pin dz-pin-chip');
      el.title = words;
      el.append(pinIcon(), h('span', null, words));
      el.append(button(doc, null, { cls: 'dz-pin-x dsc-pin-x', icon: icon(doc, 'x', 12), title: 'Remove', label: `Remove ${words}`,
        onClick: () => removePin(p) }));
      return el;
    }));
    if (at >= 0) {
      const xs = [...pinRow.querySelectorAll('.dsc-pin-x')];
      (xs[Math.min(at, xs.length - 1)] || thread).focus({ preventScroll: true });
    }
  }
  function removePin(p) {
    pins = pins.filter((x) => x !== p);
    unpin(p.id, p.path);
    paintPins();
  }
  function paintPoint() {
    pointBtn.setAttribute('aria-pressed', String(pointing));
    pointBtn.classList.toggle('is-picked', pointing);
  }
  pointBtn.addEventListener('click', () => {
    pointing = !pointing;
    paintPoint();
    setPick(pointing);
  });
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
  function onBuildFrame(f) {
    if (typeof f.buildId !== 'string' || !f.buildId || typeof f.status !== 'string') return;
    buildLive = OPEN_BUILD_STATUSES.includes(f.status);
    if (f.buildId === roundBuild) return;
    roundBuild = f.buildId;
    if (pins.length) { pins = []; paintPins(); }
    if (pointing) { pointing = false; paintPoint(); }
  }
  function onSnapshotFrame(f) {
    if (typeof f.buildId === 'string' && f.buildId === roundBuild && f.build && typeof f.build.status === 'string') {
      buildLive = OPEN_BUILD_STATUSES.includes(f.build.status);
    }
  }
  const frameShown = () => JSON.stringify([buildLive, questions.list().map((q) => [q.askId, q.state, q.buildId, q.heading, q.questions]), feedShown()]);
  const livePics = (v) => (v.live && pictures && Number.isSafeInteger(v.round) ? pictures.shown(v.round, { live: true }) : []);
  function feedShown(v = narration.view()) {
    const pics = livePics(v);
    return v.live && (v.lines.length || pics.length) ? [v.lines, pics.map((p) => [p.name, p.state, p.id])] : null;
  }
  const settled = (r) => { const v = narration.view(); return !(v.live && v.round === r); };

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
      if (!r.ok) error = errorOf(await safeJson(r), `Build fast was not saved (HTTP ${r.status}).`);
    } catch {
      error = `Build fast may not have been saved. ${UNREACHABLE_DETAIL}`;
    }
    if (destroyed) return;
    sw.input.disabled = false;
    if (error) {
      fast = !want;
      paintFast();
      setNote(error);
    }
  });

  pics.input.addEventListener('change', async () => {
    const want = pics.input.checked;
    setNote('');
    pics.input.disabled = true;
    let error = '';
    try {
      const r = await fetchFn(`/api/design/${enc(designId)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pictures: want }) });
      if (!r.ok) error = errorOf(await safeJson(r), `The Pictures switch was not saved (HTTP ${r.status}).`);
    } catch {
      error = `The Pictures switch may not have been saved. ${UNREACHABLE_DETAIL}`;
    }
    if (destroyed) return;
    pics.input.disabled = false;
    if (error) {
      pics.input.checked = !want;
      setNote(error);
    }
  });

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

  async function goBack(b) {
    const c = b.card;
    if (restoring.has(b.id) || !canGoBack(b, { buildLive })) return;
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
      body = await safeJson(r);
      if (!r.ok) error = errorOf(body, `The page was not restored (HTTP ${r.status}).`);
    } catch {
      error = `The page may not have been restored. ${UNREACHABLE_DETAIL}`;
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
        form.setErrors(out.errors);
        if (out.errors.length) return;
        busy = true;
        err.hidden = true;
        paintCount();
        try {
          await client.answerForm(b.id, out.values);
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
  const roundSig = (b) => JSON.stringify([b.state, b.card, buildLive, restoring.has(b.id), restoreErr.get(b.id) || '']);
  function paintCard(host, b) {
    if (destroyed || !host || !b || typeof b.id !== 'string' || !b.card || typeof b.card !== 'object') return;
    if (typeof b.card.designId === 'string' && b.card.designId !== designId) return false;
    const t = b.card.type;
    const r = b.card.round;
    const tiles = t === 'design-round' && pictures && Number.isSafeInteger(r) && settled(r) ? pictures.shown(r, { live: false }) : [];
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
  function placeRoot() {
    if (destroyed) return;
    let best = null;
    for (const e of roundHosts.values()) if (!best || e.round >= best.round) best = e;
    const target = best ? best.host : host;
    if (root.parentNode !== target || target.lastChild !== root) target.append(root);
  }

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
  function paintPhase() {
    const { phase } = narration.view();
    const text = phase ? activityLabel(phase) : '';
    if (liveLabelEl.textContent !== text) liveLabelEl.textContent = text;
    liveEl.hidden = !phase;
    orbs.set(orb, phase ? 'tool' : 'rest');
  }
  function tellBusy() {
    const busy = client.busy();
    if (busy !== busyTold) { busyTold = busy; try { onBusy(busy); } catch {} }
  }
  const announced = new Set();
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
  function placeKids(kids) {
    const keep = new Set(kids);
    for (const n of [...thread.childNodes]) if (!keep.has(n)) n.remove();
    let at = thread.firstChild;
    for (const k of kids) {
      if (k === at) { at = at.nextSibling; continue; }
      thread.insertBefore(k, at);
    }
  }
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
    try { onCards(); } catch {}
  }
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
      body = r.ok ? await safeJson(r) : null;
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
    composer: {
      lead: pinRow,
      nodes: [pointBtn],
      endNodes: [settings.el],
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
    dropCard(id) {
      if (roundHosts.delete(id)) Promise.resolve().then(placeRoot);
      const hit = cardEls.get(id);
      if (!hit) return;
      if (hit.el && typeof hit.el.__dispose === 'function') hit.el.__dispose();
      cardEls.delete(id);
    },
    pushAskFrame(f) { if (!destroyed) client.pushFrame(f); },
    pushDesignFrame(f) {
      if (destroyed || !f || typeof f !== 'object' || f.designId !== designId || f.type === 'design-delta') return;
      const was = frameShown();
      const phaseWas = narration.view().phase;
      questions.push(f);
      narration.push(f);
      if (f.type === 'design-build') onBuildFrame(f);
      else if (f.type === 'design-snapshot') onSnapshotFrame(f);
      if (frameShown() !== was) schedule();
      else if (narration.view().phase !== phaseWas) paintPhase();
    },
    addPin,
    onHello() { if (!destroyed) client.onHello(); },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (viewer) viewer.close({ restore: false });
      for (const { el } of cardEls.values()) if (el && typeof el.__dispose === 'function') el.__dispose();
      unsubscribe();
      orbs.destroy();
      pills.destroy();
      settings.destroy();
      root.remove();
    },
  };
}
