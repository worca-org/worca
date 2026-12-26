export const CLAUDE_AI_RE = /^claude[ ._]ai[ _]/i;

export const plainName = (name) => String(name ?? '').replace(CLAUDE_AI_RE, '').replace(/_/g, ' ').trim();

export function serverName(name) {
  const plain = plainName(name);
  return plain ? `${plain.charAt(0).toUpperCase()}${plain.slice(1)}` : 'a connector';
}
