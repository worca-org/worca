// src/core/git-text.mjs
// What a program printed, or an error said, made fit to show: credentials masked, the length capped, the reason kept.
// A module of its own, so that the git runners can use it without the sync engine (git-sync.mjs hands it on).
import { redactCredentialShapes } from '../shared/secret-redact.mjs';

/** Text without git's `hint:` lines, which are advice and never the reason; as it was when it holds nothing else. */
const withoutHints = (text) => text.split('\n').filter((l) => !/^hint:/.test(l)).join('\n').trim() || text;
/** The last `max` characters, from the start of a line when one starts in the first half. */
function endOf(text, max) {
  if (text.length <= max) return text;
  const tail = text.slice(-max);
  const line = tail.indexOf('\n');
  return line >= 0 && line < max / 2 ? tail.slice(line + 1) : tail;
}
/** Redact URL credentials and known token shapes from a program's output or an error's text, and cap the length. A longer
 *  text loses its middle: it opens with what failed (`Command failed: npm ci …`) and closes with why. */
export function scrubGitText(s, max = 2000) {
  const scrubbed = String(s ?? '')
    .replace(/(:\/\/)[^\s/]+@/g, '$1***@')   // to the last `@`: a password may hold one. No scheme in the pattern: it would read a long run of letters once per letter
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '<redacted>')
    .replace(/\b(?:[A-Za-z0-9]{76}AZDO[A-Za-z0-9]{4}|[a-z2-7]{52})\b/g, '<redacted>');   // Azure DevOps PATs (84-char, legacy 52-char)
  const all = redactCredentialShapes(scrubbed).trim();
  if (all.length <= max) return all;
  const text = withoutHints(all);
  if (text.length <= max) return text;
  const head = text.slice(0, Math.floor(max / 3)).split('\n', 1)[0];
  return `${head}\n…\n${endOf(text.slice(head.length), max - head.length - 3).trim()}`;
}
/** The end of a refused push's output, scrubbed and without git's advice: git and a server's hook say why last. Cut at a
 *  line, and short enough that a caller may scrub it again behind a prefix of its own and lose nothing. */
export const scrubGitTail = (s, max = 1900) => endOf(withoutHints(scrubGitText(s, Infinity)), max);
/** Stable failure kind for a failed fetch's stderr (LC_ALL=C, so English). */
export function classifyFetchError(stderr) {
  const s = String(stderr || '');
  // git adds "make sure you have the correct access rights" to a MISSING repository too: a quoted
  // path or URL that is not a repository is unreachable, not a sign-in problem. A bare name
  // ('upstream') is a remote that is not configured.
  const notRepo = /'([^']*)' does not appear to be a git repository/i.exec(s);
  if (notRepo && /[/\\:]/.test(notRepo[1])) return 'network';
  if (/Authentication failed|could not read (?:Username|Password)|terminal prompts disabled|HTTP 40[13]|returned error: 40[13]|Permission denied \(publickey|Repository not found|correct access rights|Host key verification failed|invalid credentials/i.test(s)) return 'auth';
  if (/No such remote|does not appear to be a git repository/i.test(s)) return 'no-remote';
  if (/Could not resolve host|unable to access|Connection (?:refused|timed out|reset)|Network is unreachable|Operation timed out|early EOF|remote end hung up|SSL|TLS/i.test(s)) return 'network';
  return 'failed';
}
