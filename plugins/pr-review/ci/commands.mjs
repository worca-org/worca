const COMMANDS = new Map([['worca review', 'review'], ['worca conflict', 'conflict'], ['worca approve', 'approve']]);
const OLD_FIX_RE = /^\/worca[ \t]+fix[ \t]+conflicts[ \t]*$/i;

export function commandOf(body) {
  const text = String(body ?? '');
  if (OLD_FIX_RE.test(text.split(/\r?\n/)[0])) return 'conflict';
  return COMMANDS.get(text.trim().toLowerCase().replace(/^\//, '')) ?? null;
}
