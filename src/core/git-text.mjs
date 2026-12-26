import { redactCredentialShapes } from '../shared/secret-redact.mjs';

const withoutHints = (text) => text.split('\n').filter((l) => !/^hint:/.test(l)).join('\n').trim() || text;
function endOf(text, max) {
  if (text.length <= max) return text;
  const tail = text.slice(-max);
  const line = tail.indexOf('\n');
  return line >= 0 && line < max / 2 ? tail.slice(line + 1) : tail;
}
export function scrubGitText(s, max = 2000) {
  const scrubbed = String(s ?? '')
    .replace(/(:\/\/)[^\s/]+@/g, '$1***@')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '<redacted>')
    .replace(/\b(?:[A-Za-z0-9]{76}AZDO[A-Za-z0-9]{4}|[a-z2-7]{52})\b/g, '<redacted>');
  const all = redactCredentialShapes(scrubbed).trim();
  if (all.length <= max) return all;
  const text = withoutHints(all);
  if (text.length <= max) return text;
  const head = text.slice(0, Math.floor(max / 3)).split('\n', 1)[0];
  return `${head}\n…\n${endOf(text.slice(head.length), max - head.length - 3).trim()}`;
}
export const scrubGitTail = (s, max = 1900) => endOf(withoutHints(scrubGitText(s, Infinity)), max);
export function classifyFetchError(stderr) {
  const s = String(stderr || '');
  const notRepo = /'([^']*)' does not appear to be a git repository/i.exec(s);
  if (notRepo && /[/\\:]/.test(notRepo[1])) return 'network';
  if (/Authentication failed|could not read (?:Username|Password)|terminal prompts disabled|HTTP 40[13]|returned error: 40[13]|Permission denied \(publickey|Repository not found|correct access rights|Host key verification failed|invalid credentials/i.test(s)) return 'auth';
  if (/No such remote|does not appear to be a git repository/i.test(s)) return 'no-remote';
  if (/Could not resolve host|unable to access|Connection (?:refused|timed out|reset)|Network is unreachable|Operation timed out|early EOF|remote end hung up|SSL|TLS/i.test(s)) return 'network';
  return 'failed';
}
