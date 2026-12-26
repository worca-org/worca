export function errText(err) {
  if (err == null) return '';
  if (typeof err.message === 'string' && err.message) return err.message;
  try { return String(err); } catch { return 'unknown error'; }
}

export function firstLine(err, max) {
  const line = errText(err).split(/\r?\n/).find((l) => l.trim()) ?? '';
  return line.trim().slice(0, max);
}

const linesOf = (text) => String(text ?? '').split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean);

const GIT_FRAME = /^(?:(?:To|From|Cloning into|Preparing worktree) |hint:|warning:|Warning: Permanently added |\*\* |(?:remote:)?[^\p{L}]*$|remote: *[A-Z][a-z]+ (?:objects|deltas|packfile|index)\b|fatal: Could not read from remote repository|Please make sure you have the correct access rights|and the repository exists)/u;

export function gitReasonLines(stderr) {
  const lines = linesOf(stderr);
  const said = lines.filter((l) => !GIT_FRAME.test(l));
  return said.length ? said : lines;
}

const GIT_VERDICT = /^(?:(?:remote: *)?error: (?!failed to push |hook declined |remote unpack failed|Trace: |See http)|! \[(?:remote )?rejected\](?!.*\b(?:hook declined|unpacker error)\))|Host key verification failed|\S+: Permission denied \()/i;
const GIT_VAGUE = /^fatal: (?:Authentication failed|repository '.*' not found|the remote end hung up|protocol error|unable to access .*error: 40[134]\b)/i;
const GIT_VOICE = /^(?:(?:remote|fatal): |error: (?!failed to push )|! \[)/i;

export function gitReasonLine(stderr) {
  const lines = gitReasonLines(stderr);
  return lines.find((l) => GIT_VERDICT.test(l)) ?? lines.find((l) => /^fatal: /.test(l) && !GIT_VAGUE.test(l))
    ?? lines.find((l) => GIT_VOICE.test(l)) ?? lines[0] ?? '';
}

export const moreStderr = (stderr) => (String(stderr || '').trim() === gitReasonLine(stderr) ? {} : { stderr });

export function unreadableFile(stderr, dir) {
  const [why, file] = /^error: open\("(.+)"\): (?:Permission denied|Operation not permitted)/.exec(gitReasonLine(stderr)) ?? [];
  return file ? { file, text: `${why}. Make this file readable or delete it in ${dir}, then try again.` } : null;
}
export const leftOutText = (why, dir) => `${why}. Make it and its folder accessible or delete it in ${dir}, then try again.`;

const NODE_CLOSING = /^(?:Node\.js v\d|\(Use `node --trace)/;
const isFrame = (row) => /^\s*(?:at (?:.*(?::\d+:\d+\)?|:line \d+|<anonymous>\)?|\((?:native|index \d+)\))|[^\s(]+\(.*\))(?: \{|,)?|\.\.\. \d+ (?:lines matching .*|more))\s*$/.test(row ?? '');
const BARE_ERROR = /^(.*?)\[([\w$.]*(?:Error|Exception)\b.*)\](?: \{)?$/;
// Why: BARE_ERROR alone is quadratic: one long line of a dead program's stderr would block the server.
const isBare = (row) => /\](?: \{)?$/.test(row) && BARE_ERROR.test(row);
const ERROR_HEAD = /^(?:\S.* )?[\w$.]*(?:Error|Exception)(?: \[\w+\])?(?::|$)/;

function messageAt(rows, i, end = i + 1) {
  const stack = rows.findIndex((r, j) => j > i && isFrame(r));
  const whole = isBare(rows[i]) ? [rows[i].replace(BARE_ERROR, '$1$2')] : rows.slice(i, stack < 0 ? end : stack);
  return whole.map((r) => r.trim()).join(' ').replace(/^\[cause\]: /, '').replace(/ \{$/, '');
}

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

function endsInCrash(rows) {
  const last = rows.at(-1) ?? '';
  if (last !== '}') return NODE_CLOSING.test(last) || isFrame(last);
  const opened = rows.findLast((r) => r.endsWith('{') && (/^\S/.test(r) || isFrame(r))) ?? '';
  return isFrame(opened) || isBare(opened);
}
const rowsOf = (stderr) => String(stderr ?? '').split(/[\r\n]+/).map((r) => r.trimEnd()).filter(Boolean);
const CAUSES = 5;

export function crashWords(stderr) {
  const all = rowsOf(stderr);
  const rows = all.filter((r) => !NODE_CLOSING.test(r));
  const at = endsInCrash(all) ? crashAt(rows, rows.length < all.length) : -1;
  if (at < 0) return '';
  let text = messageAt(rows, at, rows.length);
  for (let i = at + 1, first = true, left = CAUSES; i < rows.length && left; i++) {
    const listed = /\[errors\]: \[$/.test(rows[i - 1]);
    if (!/^\s*\[cause\]: /.test(rows[i]) && !(listed && first)) continue;
    if (listed) first = false;
    left -= 1;
    const under = messageAt(rows, i);
    if (!text.includes(under)) text += `${text.endsWith(':') ? '' : ':'} ${under}`;
  }
  return text;
}

export function crashLine(stderr) {
  const crash = crashWords(stderr);
  if (crash) return crash;
  const said = rowsOf(stderr).filter((r) => !NODE_CLOSING.test(r) && !isFrame(r)).map((r) => r.trim());
  return said.findLast((l) => /error/i.test(l) && !/^--?[a-z][\w-]*(?![\w:-])/i.test(l)) ?? said.at(-1) ?? '';
}

export function lastWords(stderr) {
  const rows = rowsOf(stderr);
  return endsInCrash(rows) ? crashLine(stderr) : (rows.at(-1) ?? '').trim();
}
