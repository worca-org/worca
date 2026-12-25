// src/core/chat/chat-context.mjs
// Per-chat persisted state, ported from pre-1.0 integrations/chat_context.js.
// Keys are "platform:chatId"; state is {active_project, mute_until,
// muted_messages}. Atomic writes (fs-atomic.mjs). Default storage lives at
// worcaHome()/chat-context.json (callers may inject a path for tests).

import { join } from 'node:path';
import { isObj } from '../../shared/is.mjs';
import { writeJsonAtomic } from '../json-atomic.mjs';
import { readJsonToChange } from '../json-store.mjs';
import { worcaHome } from '../projects.mjs';

const SCHEMA_VERSION = 1;

const HOLDS = { holds: (v) => isObj(v.chats ?? {}) };

const DEFAULT_CHAT_STATE = {
  active_project: null,
  mute_until: null,
  muted_messages: 0,
};

export function chatContextFile() {
  return join(worcaHome(), 'chat-context.json');
}

/**
 * @param {string} [filePath] absolute path (defaults to worcaHome()/chat-context.json)
 * @returns {{ get, set, isMuted, incrementMuted }}
 */
export function createChatContext(filePath = chatContextFile()) {
  let data = null;   // what get() answers from: read once, then what the last change wrote

  // Throws for a file that cannot be read. A change starts from this, not from `data`: what a person corrected in the
  // file counts without a restart.
  function stored() {
    const raw = readJsonToChange(filePath, HOLDS);
    return raw.chats ? raw : { schema_version: SCHEMA_VERSION, chats: {} };
  }

  function get(chatKey) {
    try { data ??= stored(); } catch { /* it cannot be read: this chat has said nothing */ }
    return { ...DEFAULT_CHAT_STATE, ...data?.chats[chatKey] };
  }

  /** `patch` may be a function of the chat's state. */
  function set(chatKey, patch) {
    const now = stored();
    const chat = { ...DEFAULT_CHAT_STATE, ...now.chats[chatKey] };
    const next = { ...now, chats: { ...now.chats, [chatKey]: { ...chat, ...(typeof patch === 'function' ? patch(chat) : patch) } } };
    writeJsonAtomic(filePath, next);
    data = next;   // once it is on disk: a write that fails has changed nothing
  }

  function isMuted(chatKey) {
    const { mute_until } = get(chatKey);
    if (!mute_until) return false;
    return new Date(mute_until) > new Date();
  }

  function incrementMuted(chatKey) {
    set(chatKey, (chat) => ({ muted_messages: chat.muted_messages + 1 }));
  }

  return { get, set, isMuted, incrementMuted };
}
