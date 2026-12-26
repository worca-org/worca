const READ_SUBCOMMANDS = new Set([
  'diff', 'log', 'show', 'status', 'blame', 'rev-parse', 'merge-base',
  'grep', 'shortlog', 'describe', 'ls-files', 'ls-tree',
]);
const LIST_ONLY = new Set(['branch', 'tag']);
const NAV = new Set(['checkout', 'switch']);

// Why: git grep --open-files-in-pager runs any command, --contents and -f read
// any file on the disk, --color hides .env from the filter.
const BLOCKED_ANYWHERE = new Set([
  '-c', '--config-env', '--exec-path', '--git-dir', '--work-tree', '-C',
  '--ext-diff', '--textconv', '--output', '-o', '--upload-pack', '--receive-pack',
  '--open-files-in-pager',
  '--no-index', '--contents', '-f', '--file', '--filters', '--color',
]);

const SHAPE_BLOCKED = {
  '--graph': 'it prefixes every output line, which defeats the protected-path filter — use --oneline without --graph',
  '--line-prefix': 'it prefixes every output line, which defeats the protected-path filter',
  '--src-prefix': 'it relabels file paths, which defeats the protected-path filter',
  '--dst-prefix': 'it relabels file paths, which defeats the protected-path filter',
  '--no-prefix': 'it changes the diff header shape the protected-path filter reads',
  '--default-prefix': 'it changes the diff header shape the protected-path filter reads',
  '--relative': 'it strips directories from paths, which defeats slash-anchored protected-path patterns',
  '--submodule': 'submodule patches are not filtered here — open the submodule as its own worktree',
  '--color-words': 'colour output defeats the protected-path filter',
  '--color-moved': 'colour output defeats the protected-path filter',
  '--color-moved-ws': 'colour output defeats the protected-path filter',
};
const LIST_FORMAT_FLAGS = new Set(['--format', '--pretty']);
const LIST_FORMAT_SUBS = new Set(['ls-tree', 'ls-files']);
// Why: A letter that takes no value on one allowed subcommand would hide a file or a
// command from the scan there: `grep -Gf<path>`, `grep -GO<command>`.
const PATCH_VALUE_SHORTS = new Set(['S', 'G', 'L']);

const BRANCH_TAG_MUTATING = new Set([
  '-d', '-D', '--delete', '-m', '-M', '--move', '-c', '-C', '--copy', '-f', '--force',
  '--edit-description', '--set-upstream-to', '-u', '--unset-upstream', '--create-reflog',
  '-s', '--sign', '-F', '--file', '-e', '--edit', '-a',
]);
const LISTY_FLAGS = new Set(['--list', '-l', '--contains', '--no-contains', '--merged', '--no-merged', '--points-at']);
const NAV_BLOCKED = new Set(['-b', '-B', '-c', '-C', '--guess', '--orphan', '--track', '-t', '-f', '--force',
  '--ours', '--theirs', '-p', '--patch', '--pathspec-from-file', '--merge', '-m']);
const FETCH_FLAGS = new Set(['--all', '--prune', '-p']);

const GREP_PATH_SUPPRESSING = new Set(['-h', '--no-filename', '--heading', '-z', '--null']);
const GREP_VALUE_SHORTS = new Set(['e', 'f', 'm', 'A', 'B', 'C', 'O']);

const key = (a) => (a.includes('=') ? a.slice(0, a.indexOf('=')) : a);

const pathSuppressingError = (tok, flag) =>
  `git grep ${flag} (in ${JSON.stringify(tok)}) hides the filename from the output and is not allowed — the protected-path filter needs the path on every line`;

function validateGrep(args) {
  for (const a of args.slice(1)) {
    if (GREP_PATH_SUPPRESSING.has(key(a))) return { ok: false, error: pathSuppressingError(a, key(a)) };
    if (a.startsWith('--') || !a.startsWith('-')) continue;
    for (const ch of a.slice(1)) {
      if (GREP_VALUE_SHORTS.has(ch)) break;
      if (ch === 'h' || ch === 'z') return { ok: false, error: pathSuppressingError(a, `-${ch}`) };
    }
  }
  return { ok: true, args, nav: false, fetch: false };
}

function validateListOnly(sub, args) {
  const rest = args.slice(1);
  for (const a of rest) {
    const k = key(a);
    if (k === '-a' && sub === 'branch') continue;
    if (BRANCH_TAG_MUTATING.has(k)) return { ok: false, error: `git ${sub} ${a} mutates branches/tags and is not allowed` };
  }
  const positionals = rest.filter((a) => !a.startsWith('-'));
  const listy = rest.some((a) => LISTY_FLAGS.has(key(a)));
  if (positionals.length && !listy) {
    return { ok: false, error: `git ${sub} with a positional name creates a ${sub}; use --list <pattern> to filter` };
  }
  return { ok: true, args, nav: false, fetch: false };
}

function validateNav(sub, args) {
  const rest = args.slice(1);
  if (rest.includes('--')) return { ok: false, error: `git ${sub} -- <paths> (file restore) is not allowed` };
  for (const a of rest) {
    if (NAV_BLOCKED.has(key(a))) return { ok: false, error: `git ${sub} ${a} is not allowed (worktrees stay detached, files stay pristine)` };
  }
  const positionals = rest.filter((a) => !a.startsWith('-'));
  if (positionals.length !== 1) return { ok: false, error: `git ${sub} needs exactly one ref` };
  const out = rest.includes('--detach') ? args : [sub, '--detach', ...rest];
  return { ok: true, args: out, nav: true, fetch: false };
}

function validateFetch(args) {
  const rest = args.slice(1);
  for (const a of rest.filter((x) => x.startsWith('-'))) {
    if (!FETCH_FLAGS.has(a)) return { ok: false, error: `git fetch ${a} is not allowed` };
  }
  const positionals = rest.filter((a) => !a.startsWith('-'));
  if (positionals.length > 1) return { ok: false, error: 'git fetch takes at most a remote name — refspecs are not allowed (they can rewrite local branches)' };
  if (positionals.length === 1) {
    const p = positionals[0];
    if (!/^[A-Za-z0-9._-]+$/.test(p) || p.includes(':') || p === '.' || p === '..' || /^[.-]/.test(p)) {
      return { ok: false, error: 'git fetch accepts a configured remote NAME only, never a URL, refspec or path' };
    }
  }
  return { ok: true, args, nav: false, fetch: true };
}

export function validateGitArgs(rawArgs) {
  if (!Array.isArray(rawArgs) || !rawArgs.length || !rawArgs.every((a) => typeof a === 'string')) {
    return { ok: false, error: 'args must be a non-empty array of strings' };
  }
  const args = rawArgs.map((a) => a.trim()).filter((a) => a.length);
  if (!args.length) return { ok: false, error: 'args must be a non-empty array of strings' };
  const sub = args[0];
  // Why: In git grep -G and -L are switches: one shared set of letters would let `-LO<cmd>` run a command.
  const valueShorts = sub === 'grep' ? GREP_VALUE_SHORTS : (READ_SUBCOMMANDS.has(sub) ? PATCH_VALUE_SHORTS : new Set());
  for (const a of args) {
    if (/^-[A-Za-z]/.test(a)) {
      for (const ch of a.slice(1)) {
        if (ch === 'O' || ch === 'f' || ch === 'o') return { ok: false, error: `argument ${JSON.stringify(a)} is not allowed` };
        if (valueShorts.has(ch)) break;
        if (!/[A-Za-z]/.test(ch)) break;
      }
    }
    const k = key(a);
    if (BLOCKED_ANYWHERE.has(k)) return { ok: false, error: `argument ${JSON.stringify(a)} is not allowed` };
    if (Object.prototype.hasOwnProperty.call(SHAPE_BLOCKED, k)) {
      return { ok: false, error: `argument ${JSON.stringify(a)} is not allowed: ${SHAPE_BLOCKED[k]}` };
    }
    if (LIST_FORMAT_SUBS.has(sub) && LIST_FORMAT_FLAGS.has(k)) {
      return { ok: false, error: `git ${sub} ${k} is not allowed — a custom format can hide the path from the protected-path filter; use the default listing` };
    }
  }
  if (sub === 'pull') return { ok: false, error: 'pull is not available (detached worktrees have nothing to merge into) — fetch, then diff/checkout origin/<branch>' };
  if (sub === 'push' || sub === 'remote') return { ok: false, error: `${sub} is not available: the chat cannot publish anything — propose a pipeline instead` };
  if (sub === 'grep') return validateGrep(args);
  if (READ_SUBCOMMANDS.has(sub)) return { ok: true, args, nav: false, fetch: false };
  if (LIST_ONLY.has(sub)) return validateListOnly(sub, args);
  if (NAV.has(sub)) return validateNav(sub, args);
  if (sub === 'fetch') return validateFetch(args);
  return { ok: false, error: `git ${sub} is not in the allowlist` };
}
