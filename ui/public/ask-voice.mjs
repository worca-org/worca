// Why: The browser's own speech recognition is no option here: Chrome sends that audio to Google.
import { encodeWav, cleanTranscript, createSpeechChunker, createSpokenFallback, pauseProfile, sentenceUnfinished, fillerOnly, joinTranscripts, UNFINISHED_HOLD_MS } from '../../src/shared/speech.mjs';
import { READ_ONLY_ASK_TOOLS, mergeSafeBlock } from '../../src/shared/ask-merge-safe.mjs';
import { createBrowserSpeech } from './speech-browser.mjs';

export const VAD_ASSETS = Object.freeze({
  vad: '/vendor/vad/bundle.min.js',
  base: '/vendor/vad/',
  wasm: '/vendor/ort/',
});
const LISTEN_THRESHOLDS = Object.freeze({ positiveSpeechThreshold: 0.5, negativeSpeechThreshold: 0.35 });
const BARGE_IN_THRESHOLDS = Object.freeze({ positiveSpeechThreshold: 0.8, negativeSpeechThreshold: 0.6 });
const PREFETCH = 2;
const PRE_FRAMES = 10;
const DRAFT_MIN_SPEECH_FRAMES = 8;
export const MERGE_GRACE_MS = 10_000;
export { READ_ONLY_ASK_TOOLS, mergeSafeBlock };
const CONVERSATIONS = new Set(['handsfree', 'talk']);
const IDLE_RELEASE_MS = 30 * 60_000;
export const ACK_PHRASES = Object.freeze([
  'Okay, let me look into that.',
  'Hmm, let me think.',
  'Sure, one moment.',
  'Got it, let me check.',
  'Alright, give me a second.',
  'On it.',
]);
const ACK_AFTER_MS = 4000;
export const HOLD_BACKSTOP_MARGIN_MS = 2000;

export function voiceSupport(win) {
  if (!win || !win.isSecureContext) return { ok: false, reason: 'Voice needs a secure page. Open worca over https or http://localhost, not a LAN IP over plain http.' };
  if (!win.navigator || !win.navigator.mediaDevices || typeof win.navigator.mediaDevices.getUserMedia !== 'function') return { ok: false, reason: 'This browser gives the page no microphone access.' };
  if (!win.AudioContext && !win.webkitAudioContext) return { ok: false, reason: 'This browser has no Web Audio support.' };
  return { ok: true };
}

export function loadVadLibrary(win, doc) {
  if (win.vad && win.vad.MicVAD) return Promise.resolve(win.vad);
  const add = (src) => new Promise((resolve, reject) => {
    const prior = doc.querySelector(`script[data-voice-src="${src}"]`);
    if (prior && prior.dataset.loaded === '1') { resolve(); return; }
    const s = prior || doc.createElement('script');
    s.addEventListener('load', () => { s.dataset.loaded = '1'; resolve(); }, { once: true });
    s.addEventListener('error', () => reject(new Error(`voice activity detection unavailable (${src} did not load)`)), { once: true });
    if (!prior) { s.src = src; s.async = false; s.dataset.voiceSrc = src; doc.head.appendChild(s); }
  });
  return add(VAD_ASSETS.vad).then(() => {
    if (!win.vad || !win.vad.MicVAD) throw new Error('voice activity detection unavailable');
    return win.vad;
  });
}

// Why: Safari plays a later reply only through a context resumed inside the click, never a new Audio().
export function webAudioPlayer(win, { resumeTimeoutMs = 1000 } = {}) {
  let ctx = null;
  const context = () => (ctx ||= new (win.AudioContext || win.webkitAudioContext)());
  const play = (blob) => {
    let settle;
    let src = null;
    let finished = false;
    const ended = new Promise((r) => { settle = r; });
    const h = { ended, error: null, stop: () => done('stopped') };
    function done(why) {
      if (finished) return;
      finished = true;
      if (src) {
        src.onended = null;
        if (why !== 'ended') try { src.stop(); } catch {}
        try { src.disconnect(); } catch {}
      }
      settle(why);
    }
    (async () => {
      const c = context();
      const buffer = await c.decodeAudioData(await blob.arrayBuffer());
      if (finished) return;
      if (c.state !== 'running') {
        await Promise.race([c.resume(), new Promise((r) => win.setTimeout(r, resumeTimeoutMs))]);
        if (c.state !== 'running') throw new Error('the browser blocked audio playback');
        if (finished) return;
      }
      src = c.createBufferSource();
      src.buffer = buffer;
      src.connect(c.destination);
      src.onended = () => done('ended');
      src.start();
    })().catch((err) => { h.error = err; done('error'); });
    return h;
  };
  play.unlock = () => { const c = context(); if (c.state !== 'running') c.resume().catch(() => {}); };
  play.close = () => { if (ctx) { const c = ctx; ctx = null; try { Promise.resolve(c.close()).catch(() => {}); } catch {} } };
  return play;
}

function loadingDetail(loaded, downloading) {
  if (!downloading) return 'Starting voice…';
  return loaded >= 1e6 ? `Downloading speech model… ${Math.round(loaded / 1e6)} MB` : 'Downloading speech model…';
}

async function errorOf(res, fallback) {
  try { const b = await res.json(); if (b && b.error) return b.error; } catch {}
  return `${fallback} (${res.status})`;
}

function micError(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Microphone permission was denied. Allow it in the browser to use voice.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found.';
  return err && err.message ? err.message : String(err);
}

export function createVoiceController({ win, doc, fetch: request, loadVad, playAudio, browserSpeech, onState, onTranscript, onBargeIn, onNotice, idleReleaseMs = IDLE_RELEASE_MS, ackPhrases = ACK_PHRASES, ackAfterMs = ACK_AFTER_MS, random = Math.random, now = () => Date.now(), mergeGraceMs = MERGE_GRACE_MS, unfinishedHoldMs = UNFINISHED_HOLD_MS, holdBackstopMs = null }) {
  const load = loadVad || (() => loadVadLibrary(win, doc));
  const play = playAudio || webAudioPlayer(win);
  const makeBrowser = browserSpeech || ((kind) => createBrowserSpeech(win, kind));
  const browser = {};
  const browserEngine = (kind) => (browser[kind] ||= makeBrowser(kind));
  const ackAudio = new Map();
  let idleTimer = null;
  function releaseEngines() {
    win.clearTimeout(idleTimer);
    idleTimer = null;
    ackAudio.clear();
    for (const e of Object.values(browser)) { try { e.release(); } catch {} }
    if (play.close) play.close();
  }
  function releaseWhenIdle() {
    win.clearTimeout(idleTimer);
    idleTimer = win.setTimeout(releaseEngines, idleReleaseMs);
  }
  const s = {
    mode: null, state: 'off', vad: null, gen: 0, ttsEnabled: false, cfg: null,
    sttCtrl: null, turnId: null, fallback: null, turnEnded: false, awaitingTurn: false,
    spokenChunker: null, spokenSoFar: '', spokenMode: false,
    doneIds: new Set(), queue: [], playing: null, ttsCtrl: null,
    nextAck: null, ackArmed: false, ackTimer: null, toolIds: new Set(),
    adaptive: false, pause: pauseProfile(), redemption: null, pos: LISTEN_THRESHOLDS.positiveSpeechThreshold,
    neg: LISTEN_THRESHOLDS.negativeSpeechThreshold, pre: [], seg: null, drafting: false, draftCtrl: null,
    slowDrafts: 0, chain: Promise.resolve(), busy: 0, carry: null, sent: null, pending: null, hold: false, ackHeld: false,
    heldTimer: null, speechEndAt: null, holdTimer: null,
    endedIds: new Set(),
    unsafeIds: new Set(),
    // Why: Never reset: a late answer from an earlier session would tie a new message to the wrong turn.
    sendSeq: 0,
  };
  const ENDED_IDS_MAX = 32;

  function set(state, detail) {
    s.state = state;
    try { onState(state, { mode: s.mode, detail: detail || null }); } catch {}
    if (state === 'listening') prepareAck();
  }

  async function openVad() {
    const lib = await load();
    return lib.MicVAD.new({
      model: 'v5',
      baseAssetPath: VAD_ASSETS.base,
      onnxWASMBasePath: VAD_ASSETS.wasm,
      startOnLoad: false,
      ...LISTEN_THRESHOLDS,
      redemptionMs: (s.redemption = baseRedemption()),
      minSpeechMs: 250,
      preSpeechPadMs: 300,
      ortConfig: (ort) => { ort.env.logLevel = 'error'; ort.env.wasm.numThreads = 1; },
      onSpeechRealStart: () => onSpeechStart(),
      onSpeechEnd: (audio) => { onUtterance(audio); },
      onVADMisfire: () => onMisfire(),
      onFrameProcessed: (p, f) => onAudioFrame(p, f),
    });
  }

  async function start(mode) {
    const sup = voiceSupport(win);
    if (!sup.ok) { fail(sup.reason); return; }
    // Why: Safari plays replies only if audio is unlocked inside the click: keep this above every await.
    if (mode === 'handsfree' && play.unlock) { try { play.unlock(); } catch {} }
    if (s.mode) await stop();
    win.clearTimeout(idleTimer);
    const gen = ++s.gen;
    s.mode = mode;
    s.ttsEnabled = false;
    set('loading');
    try {
      const r = await request('/api/speech');
      if (!r || !r.ok) throw new Error('could not read the voice settings');
      const cfg = await r.json();
      if (gen !== s.gen) return;
      s.cfg = cfg;
      s.pause = pauseProfile(cfg.stt && cfg.stt.pause);
      s.adaptive = CONVERSATIONS.has(mode) && !!cfg.stt && cfg.stt.engine === 'browser';
      const tts = cfg.tts || {};
      s.ttsEnabled = mode === 'handsfree' && (tts.engine === 'browser' || (tts.engine !== 'off' && !!tts.configured && !tts.keyMissing));
      if (s.ttsEnabled && tts.engine === 'browser') {
        browserEngine('tts').load().catch(() => {});
      }
      if (cfg.stt && cfg.stt.engine === 'browser') {
        const downloading = !(cfg.downloaded && cfg.downloaded.stt);
        await browserEngine('stt').load((loaded) => { if (gen === s.gen) set('loading', loadingDetail(loaded, downloading)); });
        if (gen !== s.gen) return;
      }
      const vad = await openVad();
      if (gen !== s.gen) { releaseVad(vad); return; }
      s.vad = vad;
      await vad.start();
      if (gen !== s.gen) return;
      set('listening');
    } catch (err) {
      if (gen === s.gen) fail(micError(err));
    }
  }

  function baseRedemption() {
    return s.adaptive ? s.pause.unfinishedMs : s.pause.fixedMs;
  }

  function heldMs() {
    return Math.max(s.pause.finishedMs, unfinishedHoldMs);
  }

  function setRedemption(ms) {
    if (s.redemption === ms) return;
    s.redemption = ms;
    if (s.vad) s.vad.setOptions({ redemptionMs: ms });
  }

  function setThresholds(t) {
    s.pos = t.positiveSpeechThreshold;
    s.neg = t.negativeSpeechThreshold;
    if (s.vad) s.vad.setOptions(t);
  }

  function newSeg(frames) {
    return { frames, speechFrames: 0, silentMs: 0, lastSpeechAt: -1, idx: frames.length - 1, realStart: false, resume: false, ignored: false, draft: null, ending: false };
  }

  function mergeable(sent, at = now()) {
    return !sent.spoke && !sent.unsafe && (!sent.ended || at - sent.at <= mergeGraceMs);
  }

  function onAudioFrame(probs, frame) {
    if (!CONVERSATIONS.has(s.mode) || s.state === 'off' || s.state === 'loading' || s.state === 'error' || !frame) return;
    const p = (probs && probs.isSpeech) || 0;
    const speech = p >= s.pos;
    let seg = s.seg;
    if (!seg) {
      if (!speech) {
        s.pre.push(frame);
        if (s.pre.length > PRE_FRAMES) s.pre.shift();
        return;
      }
      seg = s.seg = newSeg(s.pre);
      s.pre = [];
    }
    seg.frames.push(frame);
    seg.idx = seg.frames.length - 1;
    if (speech) {
      seg.speechFrames += 1;
      seg.silentMs = 0;
      seg.lastSpeechAt = seg.idx;
      if (seg.ending) { seg.ending = false; setRedemption(s.pause.unfinishedMs); }
    } else if (p < s.neg) {
      seg.silentMs += frame.length / 16;
    }
    maybeDraft(seg);
  }

  function maybeDraft(seg) {
    if (!s.adaptive || seg.ignored || seg.speechFrames < DRAFT_MIN_SPEECH_FRAMES || seg.silentMs < s.pause.finishedMs) return;
    if (seg.draft && seg.draft.upTo >= seg.lastSpeechAt) return;
    if (s.drafting) return;
    startDraft(seg);
  }

  function concatFrames(frames) {
    let n = 0;
    for (const f of frames) n += f.length;
    const out = new Float32Array(n);
    let o = 0;
    for (const f of frames) { out.set(f, o); o += f.length; }
    return out;
  }

  function startDraft(seg) {
    const gen = s.gen;
    const stt = (s.cfg && s.cfg.stt) || {};
    if (!s.draftCtrl) s.draftCtrl = new AbortController();
    const draft = { upTo: seg.idx, text: null, failed: false, startedAt: now(), promise: null };
    seg.draft = draft;
    s.drafting = true;
    const audio = concatFrames(seg.frames);
    const signal = s.draftCtrl.signal;
    draft.promise = Promise.resolve()
      .then(() => browserEngine('stt').transcribe(audio, stt.language, signal))
      .then((t) => { draft.text = cleanTranscript(t); return draft.text; }, () => { draft.failed = true; return null; });
    draft.promise.then(() => {
      if (gen !== s.gen) return;
      s.drafting = false;
      if (!draft.failed) {
        s.slowDrafts = now() - draft.startedAt > s.pause.unfinishedMs - s.pause.finishedMs ? s.slowDrafts + 1 : 0;
        if (s.slowDrafts >= 2 && s.adaptive) { s.adaptive = false; setRedemption(s.pause.fixedMs); }
      }
      const current = s.seg === seg && seg.lastSpeechAt <= draft.upTo;
      const worded = !draft.failed && !fillerOnly(draft.text);
      if (current && !draft.failed && s.adaptive) {
        if (!worded) {
          setRedemption(s.pause.unfinishedMs);
        } else if (!sentenceUnfinished(draft.text)) {
          seg.ending = true;
          setRedemption(s.pause.finishedMs);
        } else {
          setRedemption(Math.max(heldMs(), s.pause.unfinishedMs));
        }
      }
      if (current && worded && s.hold) armBackstop();
      if (s.seg) maybeDraft(s.seg);
    });
  }

  function onSpeechStart() {
    const seg = CONVERSATIONS.has(s.mode) ? (s.seg ||= newSeg([])) : null;
    if (seg) { seg.realStart = true; clearHeld(); }
    if (s.mode === 'handsfree' && s.state === 'speaking') {
      stopPlayback();
      if (s.turnId) s.doneIds.add(s.turnId);
      s.turnId = null;
      s.sent = null;
      try { onBargeIn(); } catch {}
      set('listening');
      return;
    }
    if (!seg) return;
    if (s.playing && s.playing.ack) { seg.ignored = true; return; }
    if ((s.sent && (!s.sent.ended || now() - s.sent.at <= mergeGraceMs)) || s.pending || s.busy > 0) {
      seg.resume = true;
      if (!s.hold) holdFor();
      else armBackstop();
      set('listening');
    }
  }

  function onMisfire() {
    if (!CONVERSATIONS.has(s.mode)) return;
    s.seg = null;
    setRedemption(baseRedemption());
    if (s.carry && !s.busy) { deliver('', newSeg([])); return; }
    if (s.hold && !s.busy) releaseHold();
  }

  async function onUtterance(audio) {
    if (s.mode === 'dictate') { await dictateUtterance(audio); return; }
    if (!s.mode) return;
    const seg = s.seg || newSeg([]);
    s.seg = null;
    s.speechEndAt = now() - (s.redemption ?? baseRedemption());
    setRedemption(baseRedemption());
    if (seg.ignored || (s.state !== 'listening' && !seg.resume)) {
      if (s.carry && s.carry.held && !s.busy) armHeld(Math.max(0, holdRemaining()));
      else if (s.hold && !s.busy && !s.carry) releaseHold();
      return;
    }
    const gen = s.gen;
    s.busy += 1;
    set('transcribing');
    const text = utteranceText(seg, audio, gen);
    text.catch(() => {});
    s.chain = s.chain.then(async () => {
      let t;
      try { t = await text; } catch (err) {
        if (gen === s.gen) fail(err && err.plain ? err.message : `transcription failed: ${err && err.message ? err.message : err}`);
        return;
      }
      if (gen !== s.gen) return;
      try { deliver(t, seg); } finally { s.busy -= 1; }
    });
  }

  async function utteranceText(seg, audio, gen) {
    const d = seg.draft;
    if (d && d.upTo >= seg.lastSpeechAt) {
      const t = await d.promise;
      if (t != null) return t;
    }
    if (gen !== s.gen) return '';
    return transcribe(audio, gen);
  }

  async function transcribe(audio, gen) {
    if (!s.sttCtrl) s.sttCtrl = new AbortController();
    const stt = (s.cfg && s.cfg.stt) || {};
    if (stt.engine === 'browser') return cleanTranscript(await browserEngine('stt').transcribe(audio, stt.language, s.sttCtrl.signal));
    const r = await request('/api/speech/transcribe', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: encodeWav(audio, 16000), signal: s.sttCtrl.signal });
    if (gen !== s.gen) return '';
    if (!r.ok) { const e = new Error(await errorOf(r, 'transcription failed')); e.plain = true; throw e; }
    return cleanTranscript((await r.json()).text);
  }

  async function dictateUtterance(audio) {
    if (s.state !== 'listening') return;
    const gen = s.gen;
    set('transcribing');
    let text = '';
    try {
      text = await transcribe(audio, gen);
    } catch (err) {
      if (gen === s.gen) fail(err && err.plain ? err.message : `transcription failed: ${err && err.message ? err.message : err}`);
      return;
    }
    if (gen !== s.gen) return;
    if (!text) { set('listening'); return; }
    onTranscript(text, { autoSend: false });
    await stop();
  }

  function holdRemaining() {
    return s.speechEndAt == null ? 0 : heldMs() - (now() - s.speechEndAt);
  }

  function clearHeld() {
    if (s.heldTimer) { win.clearTimeout(s.heldTimer); s.heldTimer = null; }
  }

  function armHeld(remaining) {
    clearHeld();
    const gen = s.gen;
    s.heldTimer = win.setTimeout(() => flushHeld(gen), remaining);
  }

  function flushHeld(gen) {
    if (gen !== s.gen) return;
    s.heldTimer = null;
    if (s.busy) return;
    deliver('', newSeg([]), { force: true });
  }

  function deliver(T, seg, { force = false } = {}) {
    if ((s.seg && s.seg.realStart && !s.seg.ignored) || s.busy > 1) {
      const prev = s.carry;
      s.carry = { text: joinTranscripts(prev && prev.text, T), resume: !!((prev && prev.resume) || seg.resume),
        ...(prev && prev.held ? { held: true, heldAt: prev.heldAt } : {}) };
      return;
    }
    const carry = s.carry;
    s.carry = null;
    let F = joinTranscripts(carry && carry.text, T);
    let resume = !!((carry && carry.resume) || seg.resume);
    if (resume && fillerOnly(T)) {
      F = (carry && carry.text) || '';
      resume = !!(carry && carry.resume);
    }
    if (!F) { releaseHold(); return; }
    let remaining;
    if (!force && CONVERSATIONS.has(s.mode) && sentenceUnfinished(F) && (remaining = holdRemaining()) > 0) {
      s.carry = { text: F, resume, held: true, heldAt: carry && carry.heldAt != null ? carry.heldAt : now() };
      armHeld(remaining);
      set('listening');
      return;
    }
    if (s.pending) {
      const p = s.pending;
      if (p.merged != null) p.merged = joinTranscripts(p.merged, F);
      p.plain = joinTranscripts(p.plain, F);
      if (p.ready) { dropHold(); sendPending(p); return; }
      releaseHold();
      return;
    }
    if (resume && s.sent) {
      const sent = s.sent;
      const ok = mergeable(sent, carry && carry.heldAt != null && carry.heldAt >= sent.at ? carry.heldAt : now());
      if (sent.ended) {
        stopPlayback();
        dropHold();
        if (ok) send(joinTranscripts(sent.text, F), { supersede: true }); else send(F);
        return;
      }
      stopForMerge(ok ? joinTranscripts(sent.text, F) : null, F);
      return;
    }
    dropHold();
    send(F);
  }

  function send(text, { supersede = false } = {}) {
    s.ackHeld = false;
    s.awaitingTurn = true;
    set('thinking');
    armAck();
    const sendId = `v${++s.sendSeq}`;
    onTranscript(text, supersede ? { autoSend: true, supersede: true } : { autoSend: true }, { sendId });
    s.sent = { text, at: now(), turnId: null, ended: false, spoke: false, unsafe: false, sendId, userMessageId: null, bound: false };
  }

  function stopForMerge(merged, plain) {
    const sent = s.sent;
    stopPlayback();
    if (sent.turnId) s.doneIds.add(sent.turnId);
    s.pending = { turnId: sent.turnId, merged, plain, unsafe: sent.unsafe, sendId: sent.sendId, userMessageId: sent.userMessageId, bound: sent.bound };
    s.sent = null;
    s.turnId = null;
    s.awaitingTurn = true;
    s.ackHeld = false;
    releaseHold();
    set('thinking');
    try { onBargeIn(); } catch {}
  }

  function sendPending(p) {
    s.pending = null;
    if (!p.unsafe && p.merged != null) send(p.merged, { supersede: true }); else send(p.plain);
  }

  function armBackstop() {
    clearBackstop();
    const gen = s.gen;
    s.holdTimer = win.setTimeout(() => {
      s.holdTimer = null;
      if (gen !== s.gen || !s.hold) return;
      releaseHold();
    }, holdBackstopMs ?? heldMs() + HOLD_BACKSTOP_MARGIN_MS);
  }

  function clearBackstop() {
    if (s.holdTimer) { win.clearTimeout(s.holdTimer); s.holdTimer = null; }
  }

  function holdFor() {
    s.hold = true;
    s.ackHeld = s.ackArmed;
    disarmAck();
    armBackstop();
  }

  function dropHold() {
    s.hold = false;
    clearBackstop();
  }

  function releaseHold() {
    const held = s.hold;
    s.hold = false;
    clearBackstop();
    if (held && s.ackHeld && !(s.sent && s.sent.spoke) && !s.queue.length && !s.playing && (s.awaitingTurn || s.turnId)) armAck();
    s.ackHeld = false;
    if (CONVERSATIONS.has(s.mode)) set(s.awaitingTurn || s.turnId ? 'thinking' : 'listening');
    pump();
  }

  function pickAck(except) {
    const pool = ackPhrases.length > 1 ? ackPhrases.filter((p) => p !== except) : ackPhrases;
    return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
  }

  function ackBlob(text) {
    const key = `${JSON.stringify((s.cfg && s.cfg.tts) || {})}\n${text}`;
    let p = ackAudio.get(key);
    if (!p) {
      p = render(text).catch((err) => { ackAudio.delete(key); throw err; });
      p.catch(() => {});
      ackAudio.set(key, p);
    }
    return p;
  }

  function prepareAck() {
    if (s.mode !== 'handsfree' || !s.ttsEnabled || !ackPhrases.length) return;
    if (!s.nextAck) s.nextAck = pickAck();
    ackBlob(s.nextAck);
  }

  function armAck() {
    disarmAck();
    if (s.mode !== 'handsfree' || !s.ttsEnabled || !ackPhrases.length) return;
    const gen = s.gen;
    s.ackArmed = true;
    s.ackTimer = win.setTimeout(() => { s.ackTimer = null; if (gen === s.gen) acknowledge(); }, ackAfterMs);
  }

  function disarmAck() {
    s.ackArmed = false;
    if (s.ackTimer) { win.clearTimeout(s.ackTimer); s.ackTimer = null; }
  }

  function acknowledge() {
    if (!s.ackArmed || !s.ttsEnabled) return;
    disarmAck();
    const text = s.nextAck || pickAck();
    s.nextAck = pickAck(text);
    if (!s.ttsCtrl) s.ttsCtrl = new AbortController();
    s.queue.push({ text, audio: ackBlob(text), ack: true });
    pump();
  }

  function noteSent(info) {
    const { sendId, userMessageId, assistantMessageId: real } = info || {};
    if (!s.mode || typeof sendId !== 'string' || typeof userMessageId !== 'string' || typeof real !== 'string') return;
    const p = s.pending;
    if (p && p.sendId === sendId) {
      p.userMessageId = userMessageId;
      p.bound = true;
      p.turnId = real;
      if (s.unsafeIds.has(real)) p.unsafe = true;
      s.doneIds.add(real);
      // Why: That turn is already over, so no later frame would send these words: they would be lost.
      if (s.endedIds.has(real)) {
        if (s.carry && s.carry.held) p.ready = true; else sendPending(p);
      } else p.ready = false;
      return;
    }
    const sent = s.sent;
    if (!sent || sent.sendId !== sendId) return;
    sent.userMessageId = userMessageId;
    sent.bound = true;
    if (!sent.turnId) {
      sent.turnId = real;
      if (s.endedIds.has(real)) { sent.ended = true; s.awaitingTurn = false; disarmAck(); maybeListen(); }
      return;
    }
    if (sent.turnId === real) return;
    const foreign = sent.turnId;
    s.doneIds.add(foreign);
    if (s.turnId === foreign) { stopPlayback(); s.turnId = null; }
    sent.turnId = real;
    sent.ended = s.endedIds.has(real);
    sent.unsafe = s.unsafeIds.has(real);
    if (s.turnId !== real) sent.spoke = false;
    s.awaitingTurn = !s.endedIds.has(real) && s.turnId !== real;
    if (s.awaitingTurn && !s.playing) set('thinking'); else maybeListen();
  }

  function owner() {
    if (s.pending) return s.pending.bound ? s.pending : null;
    return s.sent && s.sent.bound && !s.sent.ended ? s.sent : null;
  }

  function foreignFrame(frame) {
    const o = owner();
    if (!o || frame.messageId === o.turnId) return false;
    return !(o === s.sent && frame.userMessageId && frame.userMessageId === o.userMessageId);
  }

  function onFrame(frame, liveText, liveSpoken = null) {
    if (!CONVERSATIONS.has(s.mode) || !frame) return;
    if (frame.type === 'ask-start') {
      if (s.doneIds.has(frame.messageId)) return;
      if (s.pending && !s.pending.bound && !s.pending.turnId) {
        s.pending.turnId = frame.messageId;
        s.doneIds.add(frame.messageId);
        return;
      }
      if (foreignFrame(frame)) return;
      if (s.sent && !s.sent.turnId) s.sent.turnId = frame.messageId;
      s.awaitingTurn = false;
      if (frame.messageId !== s.turnId) {
        s.turnId = frame.messageId;
        s.fallback = createSpokenFallback();
        s.spokenChunker = createSpeechChunker();
        s.spokenSoFar = '';
        s.spokenMode = false;
        s.toolIds.clear();
      }
      s.turnEnded = false;
      if (s.state === 'listening') set('thinking');
      return;
    }
    if ((frame.type === 'ask-block' || frame.type === 'ask-card') && (frame.type === 'ask-card' || !mergeSafeBlock(frame.block))) {
      s.unsafeIds.add(frame.messageId);
      if (s.unsafeIds.size > ENDED_IDS_MAX) s.unsafeIds.delete(s.unsafeIds.values().next().value);
      if (s.pending && s.pending.turnId && frame.messageId === s.pending.turnId) s.pending.unsafe = true;
      if (s.sent && s.sent.turnId && frame.messageId === s.sent.turnId) s.sent.unsafe = true;
    }
    const ends = frame.type === 'ask-done' || frame.type === 'ask-error';
    if (ends) {
      s.endedIds.add(frame.messageId);
      if (s.endedIds.size > ENDED_IDS_MAX) s.endedIds.delete(s.endedIds.values().next().value);
    }
    if (ends && s.pending
      && (frame.messageId === s.pending.turnId || (!s.pending.bound && !s.pending.turnId && !s.doneIds.has(frame.messageId)))) {
      s.doneIds.add(frame.messageId);
      s.pending.turnId = frame.messageId;
      if (s.carry && s.carry.held) { s.pending.ready = true; return; }
      sendPending(s.pending);
      return;
    }
    if (ends && s.sent && s.sent.turnId && frame.messageId === s.sent.turnId) s.sent.ended = true;
    const mine = s.turnId && frame.messageId === s.turnId;
    if (frame.type === 'ask-spoken' && mine && s.ttsEnabled) {
      s.spokenMode = true;
      s.spokenSoFar = liveSpoken ?? s.spokenSoFar;
      for (const t of s.spokenChunker.push(s.spokenSoFar)) enqueue(t);
    } else if (frame.type === 'ask-delta' && mine && s.ttsEnabled) {
      if (!s.spokenMode) for (const t of s.fallback.push(liveText || '')) enqueue(t);
    } else if (frame.type === 'ask-block' && mine && s.ttsEnabled && isNewTool(frame.block)) {
      if (s.spokenMode) for (const t of s.spokenChunker.push(s.spokenSoFar, true)) enqueue(t);
      else if (liveText != null) for (const t of s.fallback.push(liveText, true)) enqueue(t);
      acknowledge();
    } else if (ends) {
      if (mine && s.ttsEnabled && frame.type === 'ask-done' && frame.status !== 'stopped') {
        const flushed = s.spokenMode ? s.spokenChunker.push(s.spokenSoFar, true) : s.fallback.push(frame.text ?? liveText ?? '', true);
        for (const t of flushed) enqueue(t);
      }
      // Why: A turn can end with no ask-start: without this the voice waits for its reply forever.
      if (!s.doneIds.has(frame.messageId) && !foreignFrame(frame)) { s.awaitingTurn = false; disarmAck(); }
      if (mine) s.doneIds.add(s.turnId);
      if (mine || !s.turnId) { s.turnEnded = true; s.turnId = null; }
      maybeListen();
    }
  }

  function isNewTool(block) {
    if (!block || (block.kind !== 'tool' && block.kind !== 'agent') || s.toolIds.has(block.id)) return false;
    s.toolIds.add(block.id);
    return true;
  }

  function enqueue(text) {
    disarmAck();
    if (!s.ttsCtrl) s.ttsCtrl = new AbortController();
    s.queue.push({ text, audio: null });
    pump();
  }

  function synth(item) {
    item.audio = render(item.text, s.ttsCtrl.signal);
    item.audio.catch(() => {});
  }

  async function render(text, signal) {
    const tts = (s.cfg && s.cfg.tts) || {};
    if (tts.engine === 'browser') {
      return browserEngine('tts').speak(text, { voice: tts.voice, speed: tts.speed }, signal)
        .then(({ audio, rate }) => new win.Blob([encodeWav(audio, rate)], { type: 'audio/wav' }));
    }
    return request('/api/speech/synthesize', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), signal })
      .then(async (r) => { if (!r.ok) throw new Error(await errorOf(r, 'speech failed')); return r.blob(); });
  }

  async function pump() {
    for (const it of s.queue.slice(0, PREFETCH)) if (!it.audio) synth(it);
    if (s.playing || !s.queue.length || s.hold) return;
    const item = s.queue[0];
    const gen = s.gen;
    s.playing = item;
    let blob;
    try { blob = await item.audio; } catch (err) {
      if (gen !== s.gen || s.playing !== item) return;
      return ttsFailed(err, gen);
    }
    if (gen !== s.gen || s.playing !== item) return;
    if (s.hold) { s.playing = null; return; }
    if (!item.ack && s.sent) s.sent.spoke = true;
    if (!item.ack && s.state !== 'speaking') { set('speaking'); setThresholds(BARGE_IN_THRESHOLDS); }
    const h = play(blob);
    item.stop = h.stop;
    const why = await h.ended;
    if (gen !== s.gen || s.playing !== item) return;
    s.playing = null;
    s.queue.shift();
    if (why === 'error') return ttsFailed(h.error || new Error('the browser could not play the audio'), gen);
    if (s.queue.length) pump(); else maybeListen();
  }

  function ttsFailed(err, gen) {
    if (gen !== s.gen) return;
    stopPlayback();
    s.ttsEnabled = false;
    try { onNotice(`Voice replies are text only for now: ${err && err.message ? err.message : err}`); } catch {}
    maybeListen();
  }

  function stopPlayback() {
    if (s.ttsCtrl) { s.ttsCtrl.abort(); s.ttsCtrl = null; }
    const p = s.playing;
    s.playing = null;
    s.queue = [];
    if (p && p.stop) p.stop();
    if (s.vad && s.state === 'speaking') setThresholds(LISTEN_THRESHOLDS);
  }

  function maybeListen() {
    if (!CONVERSATIONS.has(s.mode) || s.playing || s.queue.length) return;
    if (s.state === 'speaking' && s.vad) setThresholds(LISTEN_THRESHOLDS);
    if (s.awaitingTurn) { if (s.state === 'speaking') set('thinking'); return; }
    if (s.turnEnded || !s.turnId) set('listening');
    else if (s.state === 'speaking') set('thinking');
  }

  function fail(message) {
    s.gen += 1;
    teardown();
    releaseWhenIdle();
    s.mode = null;
    set('error', message);
  }

  function teardown() {
    if (s.sttCtrl) { s.sttCtrl.abort(); s.sttCtrl = null; }
    if (s.draftCtrl) { s.draftCtrl.abort(); s.draftCtrl = null; }
    stopPlayback();
    s.turnId = null; s.fallback = null; s.spokenChunker = null; s.spokenSoFar = ''; s.spokenMode = false; s.turnEnded = false; s.awaitingTurn = false; s.nextAck = null;
    s.seg = null; s.pre = []; s.carry = null; s.sent = null; s.pending = null; s.hold = false; s.ackHeld = false; clearBackstop();
    s.endedIds.clear(); s.unsafeIds.clear();
    s.slowDrafts = 0; s.drafting = false; s.busy = 0; s.chain = Promise.resolve(); s.redemption = null;
    clearHeld(); s.speechEndAt = null;
    s.pos = LISTEN_THRESHOLDS.positiveSpeechThreshold; s.neg = LISTEN_THRESHOLDS.negativeSpeechThreshold;
    disarmAck();
    if (s.vad) { const v = s.vad; s.vad = null; releaseVad(v); }
  }

  function releaseVad(v) {
    try { Promise.resolve(v.destroy()).catch(() => {}); } catch {}
  }

  async function stop() {
    if (!s.mode && s.state === 'off') return;
    s.gen += 1;
    teardown();
    releaseWhenIdle();
    s.mode = null;
    set('off');
  }

  async function preload() {
    if (s.mode) return;
    let cfg;
    try {
      const r = await request('/api/speech');
      if (!r || !r.ok) return;
      cfg = await r.json();
    } catch { return; }
    if (s.mode) return;
    const kinds = ['stt', 'tts'].filter((k) => cfg[k] && cfg[k].engine === 'browser' && cfg.downloaded && cfg.downloaded[k]);
    if (!kinds.length) return;
    releaseWhenIdle();
    await Promise.all(kinds.map((k) => browserEngine(k).load().catch(() => {})));
  }

  async function destroy() {
    await stop();
    releaseEngines();
  }

  return {
    start, stop, destroy, onFrame, preload, noteSent,
    fail: (m) => { if (s.mode) fail(m); },
    active: () => !!s.mode,
    mode: () => s.mode,
    state: () => s.state,
    speaks: () => s.mode === 'handsfree' && !!s.ttsEnabled,
  };
}
