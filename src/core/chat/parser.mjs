export const MENTION_TOKEN = String.raw`(?:@\S+|<@[!&]?[^\s>]+>)`;
const MENTION_RE = new RegExp(`^${MENTION_TOKEN}$`, 'i');

const COMMAND_RE = /^\/([a-z_][a-z0-9_-]*)(?:@\S+)?$/i;

export function parseCommand(text) {
  if (!text || !text.trim()) return null;

  const tokens = text.trim().split(/\s+/);
  const filtered = tokens.filter((t) => !MENTION_RE.test(t));
  if (filtered.length === 0) return null;

  const match = COMMAND_RE.exec(filtered[0]);
  if (!match) return null;

  return {
    command: match[1].toLowerCase(),
    args: filtered.slice(1),
  };
}
