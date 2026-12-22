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
 * @param {{value?: string[], bool?: string[], repeat?: string[]}} flags  `repeat` keeps every occurrence, as an array
 * @param {(error: {kind: 'unknown'|'missing'|'inline', flag: string, word: string}) => (boolean|void)} onError
 *   `flag` is the flag alone, `word` the whole word as typed
 */
export function flagArgs(argv, { value = [], bool = [], repeat = [] }, onError) {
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
      const v = inline !== undefined ? inline : argv[++i];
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
