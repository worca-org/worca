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

export function splitInline(argv, flags) {
  const end = argv.indexOf('--');
  const own = end === -1 ? argv : argv.slice(0, end);
  const split = own.flatMap((w) => (flags.some((f) => w.startsWith(`${f}=`)) ? [w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1)] : [w]));
  return [...split, ...argv.slice(own.length)];
}
