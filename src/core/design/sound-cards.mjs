import { MUSIC_KINDS } from '../../shared/sound-services.mjs';
import { modelEnvRef } from '../model-env.mjs';
import { SoundError } from '../sound.mjs';

const CARD_TYPE = 'design-sound';
const KEY_MAX = 512;
const MUSIC_TEXT_MAX = 300;
const VOICE_NAME_MAX = 80;
const MASKED = '••';

const ASK_HEADING = 'Sound for this video';
const PICK_HEADING = 'Voice and music';
const ENTER_KEY = 'Enter your ElevenLabs API key';
const BAD_KEY = 'ElevenLabs rejected this key';
const BAD_SAVED_KEY = 'ElevenLabs rejected the saved key. Enter a new one.';
const UNREACHABLE = 'ElevenLabs could not be reached';
const NO_VOICES = 'This ElevenLabs account has no voice with a sample';
const PICK_VOICE = 'Pick a voice';
const SAY_MUSIC = 'Say what the music should sound like';
const MUSIC_TOO_LONG = 'Keep the music description under 300 characters';
const PICK_YES_NO = 'Pick Yes or No';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isSoundCard = (b) => !!(b && b.kind === 'card' && b.card && b.card.type === CARD_TYPE);
const refused = (status, error, path) => ({ status, error, ...(path ? { path } : {}) });
const stale = (block) => refused(409, block ? `card is ${block.state}` : 'card vanished');

function voiceNameOf(voice) {
  const name = String(voice.name ?? '').replace(/\s+/g, ' ').trim().slice(0, VOICE_NAME_MAX).trim();
  return name || voice.id;
}

export function createSoundCards({ getDesign, updateDesign, soundState, listVoices, saveKey, appendCardRow, flipCard, findCard, listCards, newCardId, start, log }) {
  const held = new Set();

  const available = (design) => design?.kind === 'video' && soundState().available === true;

  function openCard(threadId) {
    const cards = listCards(threadId);
    for (let i = cards.length - 1; i >= 0; i -= 1) {
      if (isSoundCard(cards[i]) && cards[i].state === 'asking') return cards[i];
    }
    return null;
  }

  function closeGearCards(threadId) {
    for (const b of listCards(threadId)) {
      if (isSoundCard(b) && b.state === 'asking' && b.card.pending == null) flipCard(threadId, b.id, { state: 'closed' });
    }
  }

  function askBlock({ design, pending }) {
    return {
      id: newCardId(),
      state: 'asking',
      card: { type: CARD_TYPE, step: 'ask', designId: design.id, heading: ASK_HEADING, summary: ASK_HEADING, keyNeeded: !soundState().configured, pending },
    };
  }

  const hold = (threadId) => { held.add(threadId); };
  const release = (threadId) => { held.delete(threadId); };
  const holding = (threadId) => held.has(threadId) || openCard(threadId)?.card.pending != null;

  async function openFromGear({ design, threadId }) {
    if (held.has(threadId) || openCard(threadId)) return null;
    const block = askBlock({ design, pending: null });
    appendCardRow(threadId, block);
    return { cardId: block.id };
  }

  async function startPending(pending, threadId, by) {
    if (!pending) return;
    try {
      await start(pending, { threadId, by });
    } catch (err) {
      log(err?.name || 'Error');
    }
  }

  function voicesRefusal(err, typed, threadId, cardId) {
    if (err instanceof SoundError && (err.status === 401 || err.status === 403)) {
      if (typed) return refused(422, BAD_KEY, 'apiKey');
      flipCard(threadId, cardId, { card: { keyNeeded: true } });
      return refused(422, BAD_SAVED_KEY, 'apiKey');
    }
    if (err instanceof SoundError && err.status !== 504) return refused(502, err.message);
    if (!(err instanceof SoundError)) log(err?.name || 'Error');
    return refused(502, UNREACHABLE);
  }

  async function answerAsk({ threadId, block, answers, by }) {
    const { designId, pending = null } = block.card;
    if (answers.sound === 'no') {
      updateDesign(designId, { sound: { on: false } });
      const flipped = flipCard(threadId, block.id, { state: 'answered', card: { answers: { sound: 'no' }, pending: null } });
      if (!flipped) return stale(null);
      await startPending(pending, threadId, by);
      return { status: 200, block: flipped };
    }
    const raw = typeof answers.apiKey === 'string' ? answers.apiKey.trim() : '';
    const typed = raw && !raw.startsWith(MASKED) ? raw : '';
    if (!typed && !soundState().configured) return refused(422, ENTER_KEY, 'apiKey');
    if (typed && (typed.length > KEY_MAX || modelEnvRef(typed))) return refused(422, BAD_KEY, 'apiKey');
    let voices;
    try {
      voices = await listVoices({ key: typed || undefined });
    } catch (err) {
      return voicesRefusal(err, typed, threadId, block.id);
    }
    if (!Array.isArray(voices) || !voices.length) return refused(422, NO_VOICES);
    const checked = findCard(threadId, block.id);
    if (!checked || checked.state !== 'asking') return stale(checked);
    if (typed) {
      try {
        await saveKey(typed);
      } catch (err) {
        if (err?.code === 'BROKER') return refused(422, err.message, 'apiKey');
        throw err;
      }
    }
    const now = findCard(threadId, block.id);
    if (!now || now.state !== 'asking') return stale(now);
    const kept = now.card.pending ?? null;
    const flipped = flipCard(threadId, block.id, { state: 'answered', card: { answers: { sound: 'yes' }, pending: null } });
    if (!flipped) return stale(null);
    appendCardRow(threadId, {
      id: newCardId(),
      state: 'asking',
      card: { type: CARD_TYPE, step: 'pick', designId, heading: PICK_HEADING, summary: PICK_HEADING, voices: voices.map((v) => ({ id: v.id, name: v.name, about: v.about })), pending: kept },
    });
    return { status: 200, block: flipped };
  }

  async function answerPick({ threadId, block, answers, by }) {
    const { designId, pending = null } = block.card;
    const voice = (Array.isArray(block.card.voices) ? block.card.voices : []).find((v) => v.id === answers.voiceId);
    if (!voice) return refused(422, PICK_VOICE, 'voiceId');
    const m = answers.music;
    if (!isObj(m) || !MUSIC_KINDS.includes(m.kind)) return refused(422, SAY_MUSIC, 'music');
    let music = { kind: m.kind };
    if (m.kind === 'custom') {
      const text = typeof m.text === 'string' ? m.text.trim() : '';
      if (!text) return refused(422, SAY_MUSIC, 'music');
      if (text.length > MUSIC_TEXT_MAX) return refused(422, MUSIC_TOO_LONG, 'music');
      music = { kind: 'custom', text };
    }
    const voiceName = voiceNameOf(voice);
    updateDesign(designId, { sound: { on: true, voice: { id: voice.id, name: voiceName }, music } });
    const flipped = flipCard(threadId, block.id, { state: 'answered', card: { answers: { voiceId: voice.id, voiceName, music }, pending: null } });
    if (!flipped) return stale(null);
    await startPending(pending, threadId, by);
    return { status: 200, block: flipped };
  }

  async function answer({ threadId, block, body, by }) {
    try {
      if (block.state !== 'asking') return stale(block);
      const answers = isObj(body) && isObj(body.answers) ? body.answers : null;
      if (block.card.step === 'pick') return await answerPick({ threadId, block, answers: answers || {}, by });
      if (!answers || (answers.sound !== 'yes' && answers.sound !== 'no')) return refused(422, PICK_YES_NO);
      return await answerAsk({ threadId, block, answers, by });
    } catch (err) {
      log(err?.name || 'Error');
      return refused(502, UNREACHABLE);
    }
  }

  return { available, askBlock, hold, release, holding, openCard, closeGearCards, openFromGear, answer };
}

export function cardStart({ getActions, postNotice, log }) {
  return async (pending, { threadId, by }) => {
    try {
      const r = await getActions().apply(pending, { threadId, by, soundDecided: true });
      if (r && r.ok) r.posted(false);
      else postNotice(threadId, r?.notice || 'Could not start the build.');
    } catch (err) {
      log(err?.name || 'Error');
    }
  };
}
