// src/shared/error-text.mjs — the one way to turn a thrown value into text, for the server and the
// browser alike. No imports, so any module can take it (src/core/ask/tools.mjs stays import-free and
// plugins never import it: they keep their own copies).

/** The error's message when it is a non-empty string, '' for null or undefined, else String(value). Never throws: a
 *  thrown value with no text form (`Object.create(null)`) must not break the answer that reports it. */
export function errText(err) {
  if (err == null) return '';
  if (typeof err.message === 'string' && err.message) return err.message;
  try { return String(err); } catch { return 'unknown error'; }
}

/** The first non-blank line of errText(err), trimmed and cut to `max` characters. */
export function firstLine(err, max) {
  const line = errText(err).split(/\r?\n/).find((l) => l.trim()) ?? '';
  return line.trim().slice(0, max);
}

const linesOf = (text) => String(text ?? '').split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean);

/** What git, ssh and the server print around a failure and never the failure itself: where it pushed or fetched, what it
 *  was preparing, progress, warnings, a banner's rules, git's advice, and its closing words under an ssh error. */
const GIT_FRAME = /^(?:(?:To|From|Cloning into|Preparing worktree) |hint:|warning:|Warning: Permanently added |\*\* |(?:remote:)?[^\p{L}]*$|remote: *[A-Z][a-z]+ (?:objects|deltas|packfile|index)\b|fatal: Could not read from remote repository|Please make sure you have the correct access rights|and the repository exists)/u;

/** The lines of a failed git command's stderr that say why; all of them when each only stands around a failure. */
export function gitReasonLines(stderr) {
  const lines = linesOf(stderr);
  const said = lines.filter((l) => !GIT_FRAME.test(l));
  return said.length ? said : lines;
}

/** The lines that are the reason wherever they stand: a server may greet, or a hook report its progress, before them. Not
 *  where git only repeats that the server or its hook said no: their own words, which come first, say more. */
const GIT_VERDICT = /^(?:(?:remote: *)?error: (?!failed to push |hook declined |remote unpack failed|Trace: |See http)|! \[(?:remote )?rejected\](?!.*\b(?:hook declined|unpacker error)\))|Host key verification failed|\S+: Permission denied \()/i;
/** Git's own `fatal:` for a server that said no: what the server said before it tells more. */
const GIT_VAGUE = /^fatal: (?:Authentication failed|repository '.*' not found|the remote end hung up|protocol error|unable to access .*error: 40[134]\b)/i;
/** What the server or git says in its own name, which an ssh banner or a hook of this machine does not. */
const GIT_VOICE = /^(?:(?:remote|fatal): |error: (?!failed to push )|! \[)/i;

/** The one of them that says it best, for a place with room for one line: a verdict, else git's own reason (a server may
 *  only have greeted before it), else what the server says, else the first. '' when git said nothing. */
export function gitReasonLine(stderr) {
  const lines = gitReasonLines(stderr);
  return lines.find((l) => GIT_VERDICT.test(l)) ?? lines.find((l) => /^fatal: /.test(l) && !GIT_VAGUE.test(l))
    ?? lines.find((l) => GIT_VOICE.test(l)) ?? lines[0] ?? '';
}

/** `{ stderr }` for an error whose message is gitReasonLine(stderr), and only when it says more than that line: a dialog
 *  prints both. */
export const moreStderr = (stderr) => (String(stderr || '').trim() === gitReasonLine(stderr) ? {} : { stderr });

/** For a `git add` in the checkout `dir` that failed because it may not read a file there: that file, and git's reason with
 *  the way out. null for any other text. */
export function unreadableFile(stderr, dir) {
  const [why, file] = /^error: open\("(.+)"\): (?:Permission denied|Operation not permitted)/.exec(gitReasonLine(stderr)) ?? [];
  return file ? { file, text: `${why}. Make this file readable or delete it in ${dir}, then try again.` } : null;
}
/** The same for what a `git add` in `dir` left out though it ended well: `why` is git's line about it (notSeenBy). */
export const leftOutText = (why, dir) => `${why}. Make it and its folder accessible or delete it in ${dir}, then try again.`;

/** Node's last words behind a crash. */
const NODE_CLOSING = /^(?:Node\.js v\d|\(Use `node --trace)/;
/** A line of a stack: Node's, Java's or .NET's, or a word for the lines it left out. A sentence that starts with "at" is none. */
const isFrame = (row) => /^\s*(?:at (?:.*(?::\d+:\d+\)?|:line \d+|<anonymous>\)?|\((?:native|index \d+)\))|[^\s(]+\(.*\))(?: \{|,)?|\.\.\. \d+ (?:lines matching .*|more))\s*$/.test(row ?? '');
/** An error without a stack of its own, as Node prints it, a text of the program's before it: `[TypeError: fetch failed] {`. */
const BARE_ERROR = /^(.*?)\[([\w$.]*(?:Error|Exception)\b.*)\](?: \{)?$/;
// Why: BARE_ERROR alone is quadratic: one long line of a dead program's stderr would block the server.
const isBare = (row) => /\](?: \{)?$/.test(row) && BARE_ERROR.test(row);   // its end first: a long line without it is not searched
const ERROR_HEAD = /^(?:\S.* )?[\w$.]*(?:Error|Exception)(?: \[\w+\])?(?::|$)/;

/** The message of the error printed from row `i` on, on one line: all of it up to its stack, for the reason often stands in
 *  a later line of it. */
function messageAt(rows, i, end = i + 1) {
  const stack = rows.findIndex((r, j) => j > i && isFrame(r));
  const whole = isBare(rows[i]) ? [rows[i].replace(BARE_ERROR, '$1$2')] : rows.slice(i, stack < 0 ? end : stack);
  return whole.map((r) => r.trim()).join(' ').replace(/^\[cause\]: /, '').replace(/ \{$/, '');
}

/** Where the error a program died of is printed. Node puts its place, the line of code and a `^` before it (a message can
 *  hold a `^` of its own); one the program printed itself is found from its stack, which stands less deep than the stacks
 *  of the errors under it. -1 when there is none. */
function crashAt(rows, closed) {
  const mark = rows.findLastIndex((r, i) => /^\s*\^+\s*$/.test(r) && /^\S.*:\d+$/.test(rows[i - 2] ?? ''));
  if (mark >= 0 && mark + 1 < rows.length && (closed || rows.slice(mark + 1).some(isFrame))) return mark + 1;
  const stack = rows.findLastIndex((r, i) => i > 0 && isFrame(r) && /^(?: {0,4}|\t)\S/.test(r) && !isFrame(rows[i - 1]));
  const bare = rows.findLastIndex((r) => /^\S.*\{$/.test(r) && isBare(r));
  if (bare > stack || stack < 0) return bare;
  const before = rows.findLastIndex((r, i) => i < stack && isFrame(r));
  const head = rows.findLastIndex((r, i) => i < stack && i > before && ERROR_HEAD.test(r));
  return head < 0 ? stack - 1 : head;
}

/** Whether the text ends with a crash: with a stack, the fields of an error or Node's version. An error with a stack that
 *  the program only logged on its way has other lines behind it, and they say why it ended. */
function endsInCrash(rows) {
  const last = rows.at(-1) ?? '';
  if (last !== '}') return NODE_CLOSING.test(last) || isFrame(last);
  const opened = rows.findLast((r) => r.endsWith('{') && (/^\S/.test(r) || isFrame(r))) ?? '';
  return isFrame(opened) || isBare(opened);
}
const rowsOf = (stderr) => String(stderr ?? '').split(/[\r\n]+/).map((r) => r.trimEnd()).filter(Boolean);
/** How many errors below the first one crashWords names. */
const CAUSES = 5;

/** The message of the error a dead program's stderr ends with, on one line, with the errors under it when it names some:
 *  "fetch failed" alone says nothing. '' when the text does not end with a crash. */
export function crashWords(stderr) {
  const all = rowsOf(stderr);
  const rows = all.filter((r) => !NODE_CLOSING.test(r));
  const at = endsInCrash(all) ? crashAt(rows, rows.length < all.length) : -1;
  if (at < 0) return '';
  let text = messageAt(rows, at, rows.length);
  for (let i = at + 1, first = true, left = CAUSES; i < rows.length && left; i++) {
    const listed = /\[errors\]: \[$/.test(rows[i - 1]);   // of an AggregateError the first one speaks for the others
    if (!/^\s*\[cause\]: /.test(rows[i]) && !(listed && first)) continue;
    if (listed) first = false;
    left -= 1;
    const under = messageAt(rows, i);
    if (!text.includes(under)) text += `${text.endsWith(':') ? '' : ':'} ${under}`;
  }
  return text;
}

/** What a dead program's stderr says went wrong, on one line: its crash, else the last line naming an error (an option of
 *  its usage, `--on-error MODE`, names none), else the last one. '' when it said nothing. */
export function crashLine(stderr) {
  const crash = crashWords(stderr);
  if (crash) return crash;
  const said = rowsOf(stderr).filter((r) => !NODE_CLOSING.test(r) && !isFrame(r)).map((r) => r.trim());
  return said.findLast((l) => /error/i.test(l) && !/^--?[a-z][\w-]*(?![\w:-])/i.test(l)) ?? said.at(-1) ?? '';
}

/** What a dead program said last, on one line: its last line, but the error itself for a crash, which ends with a stack,
 *  the error's fields or Node's version. For a program that says its reason last when it ends by itself. '' when it said
 *  nothing. */
export function lastWords(stderr) {
  const rows = rowsOf(stderr);
  return endsInCrash(rows) ? crashLine(stderr) : (rows.at(-1) ?? '').trim();
}
