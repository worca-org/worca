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

export function createChatContext(filePath = chatContextFile()) {
  let data = null;

  function stored() {
    const raw = readJsonToChange(filePath, HOLDS);
    return raw.chats ? raw : { schema_version: SCHEMA_VERSION, chats: {} };
  }

  function get(chatKey) {
    try { data ??= stored(); } catch {}
    return { ...DEFAULT_CHAT_STATE, ...data?.chats[chatKey] };
  }

  function set(chatKey, patch) {
    const now = stored();
    const chat = { ...DEFAULT_CHAT_STATE, ...now.chats[chatKey] };
    const next = { ...now, chats: { ...now.chats, [chatKey]: { ...chat, ...(typeof patch === 'function' ? patch(chat) : patch) } } };
    writeJsonAtomic(filePath, next);
    data = next;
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
