export function createAllowlistGuard(allowedIds, log = {}, allowedUserIds = []) {
  const set = new Set((allowedIds || []).map((s) => String(s).trim()).filter(Boolean));
  const users = new Set((allowedUserIds || []).map((s) => String(s).trim()).filter(Boolean));
  const debug = log.debug ?? (() => {});

  return {
    isAllowed({ platform, chatId }) {
      if (set.has(String(chatId))) return true;
      debug(`[allowlist] drop inbound message; platform=${platform} chatId=${chatId} not in allowlist`);
      return false;
    },
    isSenderAllowed({ platform, chatId, userId }) {
      if (!users.size || users.has(String(userId ?? ''))) return true;
      debug(`[allowlist] drop inbound message: platform=${platform} chatId=${chatId} sender=${userId} not in allowedUserIds`);
      return false;
    },
    isListedSender(userId) {
      return users.has(String(userId ?? ''));
    },
  };
}

export function parseIdList(value) {
  return String(value ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

const MEMBER_BAD_CHARS = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029<>]');

export function parseChatMembers(raw) {
  const out = new Map();
  for (const item of String(raw ?? '').split(/[,\n]/)) {
    const eq = item.indexOf('=');
    if (eq <= 0) continue;
    const id = item.slice(0, eq).trim();
    const who = item.slice(eq + 1).trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || !who || who.length > 200 || MEMBER_BAD_CHARS.test(who)) continue;
    out.set(id, who);
  }
  return out;
}
