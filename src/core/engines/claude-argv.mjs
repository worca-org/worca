// Why: Windows refuses a command line over 32,767 characters, and Linux one argument over 128 KiB.
export const ARGV_INLINE_LIMIT = 20000;

// Why: Windows refuses a command line over 32,767 characters, and the path of the exe counts too.
export const ARGV_FINAL_LIMIT = process.platform === 'win32' ? 30_000 : null;

export const SUBAGENT_PROMPT_INLINE_LIMIT = 8000;

function quoteEscapeLength(s) {
  let extra = 0;
  let backslashes = 0;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '\\') { backslashes += 1; continue; }
    if (ch === '"') extra += backslashes + 1;
    backslashes = 0;
  }
  return extra + backslashes;
}

export function argvLength(bin, args) {
  return String(bin || '').length
    + args.reduce((n, a) => n + String(a).length + 3 + quoteEscapeLength(String(a)), 0);
}

const ARGV_VALUE_FLAGS = new Set([
  '-p', '--output-format', '--permission-mode', '--resume',
  '--system-prompt', '--append-system-prompt', '--system-prompt-file', '--append-system-prompt-file',
  '--model', '--effort', '--settings', '--mcp-config', '--allowedTools', '--disallowedTools',
  '--tools', '--setting-sources', '--thinking-display', '--max-turns', '--max-budget-usd',
  '--append-subagent-system-prompt', '--append-subagent-system-prompt-file', '--agents',
  '--plugin-dir', '--add-dir',
]);
const ARGV_BOOLEAN_FLAGS = new Set([
  '--verbose', '--include-hook-events', '--strict-mcp-config', '--disable-slash-commands',
  '--no-session-persistence', '--include-partial-messages', '--forward-subagent-text',
]);
export const configuredEffortFlag = () => (process.env.WORCA_EFFORT_FLAG || '--effort').trim() || '--effort';
const isKnownArgvFlag = (t) => ARGV_VALUE_FLAGS.has(t) || ARGV_BOOLEAN_FLAGS.has(t) || t === configuredEffortFlag();

function argvFlagOwners(args) {
  const owners = new Array(args.length).fill(null);
  for (let i = 0; i < args.length; i += 1) {
    const t = String(args[i]);
    if (ARGV_BOOLEAN_FLAGS.has(t)) { owners[i] = t; continue; }
    if (!(ARGV_VALUE_FLAGS.has(t) || (t.startsWith('-') && t.length > 1))) continue;
    owners[i] = t;
    const next = i + 1 < args.length ? String(args[i + 1]) : null;
    if (next !== null && !isKnownArgvFlag(next)) { owners[i + 1] = t; i += 1; }
  }
  return owners;
}

export function largestArgvToken(args) {
  let index = -1;
  let best = -1;
  for (let i = 0; i < args.length; i += 1) {
    const s = String(args[i]);
    const cost = s.length + quoteEscapeLength(s);
    if (cost > best) { best = cost; index = i; }
  }
  if (index === -1) return { flag: null, index: -1, length: 0 };
  const owner = argvFlagOwners(args)[index];
  return { flag: owner && isKnownArgvFlag(owner) ? owner : null, index, length: String(args[index]).length };
}

export function assertArgvWithinLimit(bin, args, { limit = ARGV_FINAL_LIMIT } = {}) {
  if (limit === null || limit === Infinity) return;
  const total = argvLength(bin, args);
  if (total <= limit) return;
  const { flag, length, index } = largestArgvToken(args);
  const raw = index >= 0 ? String(args[index]) : '';
  const escaped = raw.length + quoteEscapeLength(raw);
  const size = `${length} chars${escaped !== length ? `, ${escaped} after Windows escaping` : ''}`;
  const largest = flag ? `${flag.slice(0, 64)} (${size})` : `an argument with no flag (${size})`;
  const err = new Error(
    `[worca] claude command line too long: ${total} chars (limit ${limit}). The largest argument is `
    + `${largest}. A Claude Code >= 2.1.281 reads a sub-agent system prompt from a file instead of `
    + `the command line: if the largest argument is --append-subagent-system-prompt, check the run's CLI version; `
    + `otherwise that argument must be shortened.`,
  );
  err.errorClass = null;
  throw err;
}

const ARGV_VALUE_PREVIEW = 64;

export function redactArgvForLog(args) {
  return args.map((a) => {
    const v = String(a);
    return v.length > ARGV_VALUE_PREVIEW ? `${v.slice(0, ARGV_VALUE_PREVIEW)}…(${v.length} chars)` : v;
  });
}
