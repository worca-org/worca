// src/cli/args.mjs
// The flag parser subcommands share. Not node:util parseArgs: that one refuses a value that starts with a dash, drops a
// bare `--` and words its errors differently from what each command prints today.

/**
 * Positionals (in order, under `_`) plus the declared flags, keyed without their two dashes. `--k v` and `--k=v` are the
 * same, the last value wins, and a value may start with a dash. A lone `-` is a positional (stdin).
 *
 * Errors go to `onError`, so each caller keeps its own words and exit code. When it returns instead of throwing, the
 * parse goes on: an unknown flag is left out, and a flag whose value is missing keeps its key with `undefined`.
 *
 * A bool flag takes no value: `--clear=false` is an error of the kind `inline`, and the switch stays off, because turning
 * it on would do the opposite of what was typed. A caller whose switches always counted, whatever stood after the `=`,
 * answers `true` to keep that.
 * @param {string[]} argv
 * @param {{value?: string[], bool?: string[], repeat?: string[], strict?: boolean}} flags  `repeat` keeps every occurrence,
 *   as an array. `strict`: a word that starts with `--` is the next flag, so the flag before it is `missing` its value
 *   (`--k=--v` still gives one).
 * @param {(error: {kind: 'unknown'|'missing'|'inline', flag: string, word: string}) => (boolean|void)} onError
 *   `flag` is the flag alone, `word` the whole word as typed
 */
export function flagArgs(argv, { value = [], bool = [], repeat = [], strict = false }, onError) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i];
    let a = word;
    let inline;
    const eq = a.indexOf('=');
    if (a.startsWith('--') && eq !== -1) {
      inline = a.slice(eq + 1);
      a = a.slice(0, eq);
    }
    const name = a.slice(2);
    if (repeat.includes(a) || value.includes(a)) {
      const next = inline === undefined && !(strict && argv[i + 1]?.startsWith('--')) ? argv[++i] : undefined;
      const v = inline ?? next;
      if (v === undefined) onError({ kind: 'missing', flag: a, word });
      if (repeat.includes(a)) (out[name] || (out[name] = [])).push(v);
      else out[name] = v;
    } else if (bool.includes(a)) {
      if (inline === undefined || onError({ kind: 'inline', flag: a, word }) === true) out[name] = true;
    } else if (a.startsWith('-') && a !== '-') {
      onError({ kind: 'unknown', flag: a, word });
    } else {
      out._.push(a);
    }
  }
  return out;
}

/**
 * The words with each `--k=v` of the named flags as two words, `--k` and `v`. For a command that hands the words it does
 * not know on to another program and so walks them itself; from a bare `--` on they are that program's, and stay.
 * @param {string[]} argv
 * @param {string[]} flags
 * @returns {string[]}
 */
export function splitInline(argv, flags) {
  const end = argv.indexOf('--');
  const own = end === -1 ? argv : argv.slice(0, end);
  const split = own.flatMap((w) => (flags.some((f) => w.startsWith(`${f}=`)) ? [w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1)] : [w]));
  return [...split, ...argv.slice(own.length)];
}
