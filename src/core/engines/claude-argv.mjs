// src/core/engines/claude-argv.mjs
// The `claude` command line as one string of a limited length: how long the operating system sees it, what may ride it
// inline and what must go in a file, the refusal of a line no spawn would take, and the form that is safe to log. The
// flags themselves are buildClaudeArgs' (claude.mjs); the inline limit is every engine's that puts a prompt in an argument.
//
// LEAF MODULE: imports nothing.

/**
 * Largest command line we hand to spawn() inline (GH #380). Windows caps the
 * whole CreateProcess command line at 32,767 chars and Linux caps a single
 * argument at 128 KiB, and a real task prompt (a 1000-line markdown plus the
 * rendered channel artifacts) sails past both — `spawn ENAMETOOLONG` / E2BIG at
 * the first node. Above this limit the prompt travels on stdin and the system
 * prompt / settings as files (planClaudeInvocation); below it the argv is
 * byte-identical to what it always was. The figure leaves ~12K of headroom
 * under the Windows cap for the exe path and anything this measure cannot see
 * (argvLength now counts the escaping of embedded quotes, so the quoting of the
 * arguments themselves is in the measure, not in the headroom), and is
 * deliberately platform-independent so the offload path is exercised (and
 * testable) everywhere, not only on Windows.
 */
export const ARGV_INLINE_LIMIT = 20000;

/** Largest command line we hand to spawn() at all. Windows caps the whole
 *  CreateProcess command line at 32,767 chars; 30,000 leaves ~2,700 chars of
 *  headroom under it for the exe path and whatever argvLength cannot see. The
 *  escaping of embedded quotes is counted by argvLength, so this margin is a
 *  real margin rather than a hidden quote budget. Other platforms have no
 *  default final-argv cap: the child is started as before the PR. */
export const ARGV_FINAL_LIMIT = process.platform === 'win32' ? 30_000 : null;

/** Largest sub-agent system prompt (the memory block) that may ride the command
 *  line inline. Above it the block is staged to a file and delivered with
 *  --append-subagent-system-prompt-file, because Windows caps the whole
 *  CreateProcess command line at 32,767 chars. Platform-independent, like
 *  ARGV_INLINE_LIMIT: the offload path must be exercised (and testable)
 *  everywhere, not only on Windows. */
export const SUBAGENT_PROMPT_INLINE_LIMIT = 8000;

/** The characters Windows escaping ADDS to one argument: every embedded `"` is
 *  escaped as `\"` (+1), and every backslash immediately before a `"` is doubled
 *  (+1 each). Trailing backslashes are doubled before the closing quote too. This
 *  is the growth a quoted argument takes on the single CreateProcess command
 *  line (libuv's quote_cmd_arg), and it is why a raw character count UNDER-counts
 *  a quote-dense prompt. */
function quoteEscapeLength(s) {
  let extra = 0;
  let backslashes = 0;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '\\') { backslashes += 1; continue; }
    if (ch === '"') extra += backslashes + 1;   // n backslashes double to 2n, plus the escaping backslash
    backslashes = 0;
  }
  return extra + backslashes;                   // trailing backslashes double before the closing quote
}

/** Conservative size of the command line spawn() would build: every argument
 *  quoted and space-separated, after the binary. Over-counts slightly on purpose
 *  (an argument with no quotes or spaces is charged the surrounding quotes it
 *  will not need), and — the point — counts the characters Windows escaping ADDS
 *  to embedded quotes and the backslashes before them, so a quote-dense argument
 *  is measured at the length CreateProcess actually sees, never under-counted. */
export function argvLength(bin, args) {
  return String(bin || '').length
    + args.reduce((n, a) => n + String(a).length + 3 + quoteEscapeLength(String(a)), 0);
}

// The flags buildClaudeArgs emits that TAKE a value. Pairing an argv token with its
// owning flag from this vocabulary is exact for the builder's own output: flag, then
// value. Do NOT infer ownership from the token's shape — the largest token may itself
// be a flag, and a value (the memory block, a prompt) may begin with `--`. Keep in
// step with buildClaudeArgs: an unrecognised `-`-prefixed token is assumed to take a
// value, like every flag below except the booleans.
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
/** The effort flag's name (see buildEffortArgs): WORCA_EFFORT_FLAG may retarget it. */
export const configuredEffortFlag = () => (process.env.WORCA_EFFORT_FLAG || '--effort').trim() || '--effort';
const isKnownArgvFlag = (t) => ARGV_VALUE_FLAGS.has(t) || ARGV_BOOLEAN_FLAGS.has(t) || t === configuredEffortFlag();

/** The owning flag of every argv token, by the builder's flag/value pairing. A bare
 *  `-p` (prompt on stdin) is followed by a flag, not a value, so a known flag in the
 *  value slot is not consumed as one. */
function argvFlagOwners(args) {
  const owners = new Array(args.length).fill(null);
  for (let i = 0; i < args.length; i += 1) {
    const t = String(args[i]);
    if (ARGV_BOOLEAN_FLAGS.has(t)) { owners[i] = t; continue; }
    if (!(ARGV_VALUE_FLAGS.has(t) || (t.startsWith('-') && t.length > 1))) continue;   // a value with no flag in front of it
    owners[i] = t;
    const next = i + 1 < args.length ? String(args[i + 1]) : null;
    if (next !== null && !isKnownArgvFlag(next)) { owners[i + 1] = t; i += 1; }
  }
  return owners;
}

/** The largest argument of an argv and the flag that OWNS it. Ownership comes from
 *  the builder's flag/value pairs (argvFlagOwners), never from the token's shape:
 *  when the largest token is itself a flag it names itself, and a value that begins
 *  with `--` never names itself. Only a KNOWN flag is ever returned, so the refusal
 *  message can never interpolate user text. Ranked by the SAME measure argvLength
 *  charges (raw chars + Windows quote escaping), so the named flag is the one that
 *  actually costs the line; `length` is the argument's raw character count.
 *  @returns {{flag: string|null, index: number, length: number}} */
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

/** Refuse a command line the OS would refuse. Over the cap, throws an Error
 *  naming the offending flag and its size; under it, returns normally (never a
 *  value). The message's version figure is a literal: the engine must not
 *  depend on the probe module (preflight.mjs). */
export function assertArgvWithinLimit(bin, args, { limit = ARGV_FINAL_LIMIT } = {}) {
  if (limit === null || limit === Infinity) return;   // no cap (the non-Windows default, or an explicit opt-out)
  const total = argvLength(bin, args);
  if (total <= limit) return;
  const { flag, length, index } = largestArgvToken(args);
  // Report the escaped size too when Windows quoting grows the argument, so the named
  // argument's size reconciles with the escaped total that triggered the refusal.
  const raw = index >= 0 ? String(args[index]) : '';
  const escaped = raw.length + quoteEscapeLength(raw);
  const size = `${length} chars${escaped !== length ? `, ${escaped} after Windows escaping` : ''}`;
  // largestArgvToken returns only a known flag name; the cap stays as defence in depth.
  const largest = flag ? `${flag.slice(0, 64)} (${size})` : `an argument with no flag (${size})`;
  const err = new Error(
    `[worca] claude command line too long: ${total} chars (limit ${limit}). The largest argument is `
    + `${largest}. A Claude Code >= 2.1.281 reads a sub-agent system prompt from a file instead of `
    + `the command line: if the largest argument is the memory block, check the run's CLI version; `
    + `otherwise that argument must be shortened.`,
  );
  // A permanent configuration error: stamp it so classifyError never sniffs the message
  // into a retryable class (a size that happens to read as 401/429/500 would be retried and
  // parked as recoverable instead of surfacing the refusal).
  err.errorClass = null;
  throw err;
}

const ARGV_VALUE_PREVIEW = 64;

/** A copy of `args` safe to log: EVERY token longer than ARGV_VALUE_PREVIEW is
 *  shortened to a 64-char prefix + "…(<N> chars)". Token-level, not flag-aware, on
 *  purpose: an inline prompt, the `--settings` JSON (uncapped for a custom rule
 *  set), `--allowedTools`, `--mcp-config` — any free-text value buildClaudeArgs
 *  adds later — is capped without this list having to track it. Flags and short
 *  values pass through verbatim, so argv order is always preserved. Pure. */
export function redactArgvForLog(args) {
  return args.map((a) => {
    const v = String(a);
    return v.length > ARGV_VALUE_PREVIEW ? `${v.slice(0, ARGV_VALUE_PREVIEW)}…(${v.length} chars)` : v;
  });
}
