import { auxTextCall, modelReady } from '../title.mjs';
import { resolveJobModel } from '../model-roles.mjs';
import { chatDescriptor } from '../engines/chat.mjs';
import { CHAT_MODEL } from '../engines/chat-descriptor.mjs';
import { redactHead, redactTail } from './redact.mjs';

export const SUGGESTION_TIMEOUT_MS = 30_000;
export const CODEX_SUGGESTION_MODEL = chatDescriptor('codex').suggestionModel;
const MAX_LEN = 120;
const MAX_WORDS = 20;

const SYSTEM = [
  "You suggest the user's NEXT message in a chat with Worca's assistant.",
  'Output ONE short prompt the user is likely to send next, written as the user speaking to the assistant,',
  "2-8 words is the target; a short answer like 'Yes, plan it' is best; never more than one short sentence. Single line, no quotes, no markdown, no trailing period (e.g. 'Start the run', 'Open a PR', 'Show the failing test').",
  'It must follow from the last exchange.',
  "If the assistant's reply ends by asking the user something, or by offering to do something for them, output the user's answer to that ending: accept the offer, or pick one of the options it names (e.g. 'Yes, search for current events', 'Yes, plan it', 'Start with orders only'). Do not ask a new, unrelated question then, and never output NONE then.",
  'Otherwise, if no follow-up is clearly useful, output NONE.',
  'Never explain, never apologize, never ask the user a question about the task itself.',
  'Write it in the language the user wrote in.',
].join(' ');

let refusalWarned = false;
export function suggestionModel(engine, { ready = modelReady, chatModel = null, ...deps } = {}) {
  const e = engine || 'claude';
  const d = e === 'claude' ? null : chatDescriptor(e)?.suggestionModel ?? null;
  if (e !== 'claude' && d === null) return null;
  const floor = d === CHAT_MODEL ? (typeof chatModel === 'string' && chatModel ? chatModel : null) : d;
  let p;
  try { p = resolveJobModel('chatSuggestion', { ...deps, engine: e, floor }); } catch { return null; }
  if (p.refusal) {
    if (!refusalWarned) { refusalWarned = true; console.warn(`[worca] chat suggestions are off: ${p.refusal.message}`); }
    return null;
  }
  if (!p.model) return null;
  if (e === 'claude') { try { if (!ready(p.model)) return null; } catch { return null; } }
  return p.model;
}

const NONE_RE = /^(?:none|n\/a)\b/i;
const REFUSAL_RE = /^(?:sorry\b|apolog|unfortunately\b|as an ai\b|nothing\b|i(?:['’]m| am) (?:not sure|unsure|sorry|afraid|unable|not able)|i (?:can['’]?t|cannot|can not|won['’]t|don['’]t know|do not know|have no idea)|i['’]d need more)/i;

export function judgeSuggestion(raw) {
  const none = { text: '', reason: 'none' };
  if (!raw || typeof raw !== 'string') return none;
  let t = raw.replace(/```[\s\S]*?```/g, (m) => m.replace(/```/g, ''));
  t = t.split(/\r?\n/).map((l) => l.trim()).find((l) => l) || '';
  t = t.replace(/^(?:suggestion|next(?: prompt)?|prompt|user)\s*[:\-]\s*/i, '');
  t = t.replace(/^["'“”`]+|(?<!["'“”`])["'“”`]+$/g, '').trim();
  t = t.replace(/\s+/g, ' ').replace(/(?<!\.)\.+$/, '').trim();
  if (!t || NONE_RE.test(t)) return none;
  if (REFUSAL_RE.test(t)) return { text: '', reason: 'refusal' };
  if (t.split(' ').length > MAX_WORDS) return { text: '', reason: 'too-long' };
  if (t.length > MAX_LEN) {
    const cut = t.slice(0, MAX_LEN + 1);
    const sp = cut.lastIndexOf(' ');
    t = (sp >= 20 ? cut.slice(0, sp) : t.slice(0, MAX_LEN)).replace(/[\s,;:–—-]+$/, '');
  }
  return { text: t, reason: null };
}

export function sanitizeSuggestion(raw) { return judgeSuggestion(raw).text; }

export function suggestionDropLine(threadId, reason) {
  return `[worca-ask] thread ${threadId}: suggestion dropped (${reason})`;
}

export function deliverSuggestion({ store, logSuggestionDrop, onOutOfTurn }, threadId, messageId, text) {
  let stored = false;
  try { stored = !!store.storeSuggestion(threadId, messageId, text); } catch {}
  if (!stored) { logSuggestionDrop(threadId, 'stale'); return; }
  try { onOutOfTurn({ type: 'ask-suggestion', messageId, text }); } catch {}
}

export function suggestionPrompt(userText, replyText) {
  const user = redactHead(String(userText || '').trim(), 2000);
  const reply = String(replyText || '').trim();
  const tail = reply.length > 4000 ? redactTail(reply, 4000) : reply;
  const ending = tail.slice(-300).split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).pop() || '';
  return `The user wrote:\n${user || '(nothing)'}\n\nThe assistant replied:\n${tail}\n\nWrite the user's next message.\n\nThe reply ends with:\n${ending}\n\nIf that ending asks the user something or offers to do something, write the user's answer to it (accept the offer or pick an option). Otherwise write the next message, or NONE.`;
}

export async function generateSuggestion({ userText, replyText }, opts = {}) {
  if (!String(replyText || '').trim() || !opts.model) return '';
  const drop = (reason) => { if (typeof opts.onDrop === 'function') { try { opts.onDrop(reason); } catch {} } };
  try {
    const out = await auxTextCall({
      systemPrompt: SYSTEM,
      prompt: suggestionPrompt(userText, replyText),
      model: opts.model,
      engine: opts.engine && opts.engine !== 'claude' ? opts.engine : null,
    }, opts);
    const j = judgeSuggestion(out);
    if (!j.text) drop(j.reason);
    return j.text;
  } catch (err) {
    if (opts.signal?.aborted) {
      if (opts.signal.reason?.name === 'TimeoutError') drop('timeout');
    } else if (err?.name !== 'AbortError') drop('failed');
    if (err?.name !== 'AbortError' && typeof opts.onError === 'function') { try { opts.onError(err); } catch {} }
    return '';
  }
}

const pending = new Map();

export function claimSuggestion(threadId) {
  cancelSuggestion(threadId);
  const c = new AbortController();
  pending.set(threadId, c);
  return c;
}
export function releaseSuggestion(threadId, c) {
  if (pending.get(threadId) === c) pending.delete(threadId);
}
export function cancelSuggestion(threadId) {
  const c = pending.get(threadId);
  if (!c) return;
  pending.delete(threadId);
  try { c.abort(); } catch {}
}
