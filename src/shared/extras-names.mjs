// Names for the files attached to a run, shared by the server, the New run form, the CLI and createPipeline so they
// all reach the same names. Browser-safe: no imports.

const MAX_BYTES = 255;
const utf8 = new TextEncoder();
const byteLen = (s) => utf8.encode(s).length;

/** The comparison key: NFC, lower-case, trailing dots and spaces dropped. Only the key changes, never the name. */
export function extrasNameKey(name) {
  return String(name).normalize('NFC').toLowerCase().replace(/[. ]+$/, '');
}

/**
 * The server's upload clean-up: trim, basename on both `/` and `\` (as path.win32 does, so a name cannot leave the
 * folder on a Windows server; on POSIX a backslash in a real file name is a separator too), and `extra-N` for an
 * empty, `.` or `..` name.
 */
export function extrasUploadName(raw, idx) {
  const name = String(raw || '').trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  return !name || name === '.' || name === '..' ? `extra-${idx + 1}` : name;
}

function graphemes(s) {
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    return Array.from(new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(s), (x) => x.segment);
  }
  return Array.from(s);
}

/** `stem` cut from its end, whole graphemes at a time, until `stem + tail` fits in 255 bytes. */
function fit(stem, tail) {
  const parts = graphemes(stem);
  while (parts.length && byteLen(parts.join('') + tail) > MAX_BYTES) parts.pop();
  return parts.join('') + tail;
}

function suffixed(name, i) {
  const core = name.replace(/[. ]+$/, '') || name;
  const dot = core.lastIndexOf('.');
  const stem = dot > 0 ? core.slice(0, dot) : core;
  const ext = dot > 0 ? core.slice(dot) : '';
  const tail = `-${i}${ext}`;
  if (byteLen(tail) <= MAX_BYTES) return fit(stem, tail);
  return fit(core, `-${i}`);
}

/** `name` cut to at most 255 bytes: the extension stays and whole graphemes go from the end of the stem; with no extension,
 *  or none that leaves room for a stem grapheme, the whole name is cut from its end. */
function fitName(name) {
  if (byteLen(name) <= MAX_BYTES) return name;
  const core = name.replace(/[. ]+$/, '') || name;
  const dot = core.lastIndexOf('.');
  if (dot > 0) {
    const ext = core.slice(dot);
    const stem = fit(core.slice(0, dot), ext);
    if (stem !== ext) return stem;
  }
  return fit(name, '');
}

/**
 * Distinct names for same-name attachments: the first claim of a name keeps it, later ones get -2, -3, … before the
 * last dot, and every name is cut to 255 bytes first. `reserved` names reach the same folder too: a name is renamed, never replaced by them.
 */
export function uniqueExtrasNames(names, reserved = []) {
  const cut = names.map(fitName);
  const real = new Set([...cut, ...reserved].map(extrasNameKey));
  const taken = new Set(reserved.map(extrasNameKey));
  return cut.map((name) => {
    let pick = name;
    if (taken.has(extrasNameKey(pick))) {
      for (let i = 2; ; i += 1) {
        pick = suffixed(name, i);
        const key = extrasNameKey(pick);
        if (!taken.has(key) && !real.has(key)) break;
      }
    }
    taken.add(extrasNameKey(pick));
    return pick;
  });
}

/** The name a newly added file gets beside `heldNames` (already unique). Held names never change; a freed name can be given again. */
export function addedExtrasName(heldNames, name) {
  return uniqueExtrasNames([...heldNames, name]).at(-1);
}
