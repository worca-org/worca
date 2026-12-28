const MAX_BYTES = 255;
const utf8 = new TextEncoder();
const byteLen = (s) => utf8.encode(s).length;
const isFolderName = (name) => !name || name === '.' || name === '..';

export function extrasNameKey(name) {
  return String(name).normalize('NFC').toLowerCase().replace(/[. ]+$/, '');
}

export function extrasUploadName(raw, idx) {
  const name = String(raw || '').trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  return isFolderName(name) ? `extra-${idx + 1}` : name;
}

function graphemes(s) {
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    return Array.from(new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(s), (x) => x.segment);
  }
  return Array.from(s);
}

function leading(parts, room) {
  let out = '';
  let used = 0;
  for (const p of parts) {
    used += byteLen(p);
    if (used > room) break;
    out += p;
  }
  return out;
}

function fit(stem, tail) {
  const room = MAX_BYTES - byteLen(tail);
  const whole = leading(graphemes(stem), room);
  return (extrasNameKey(whole) ? whole : leading(Array.from(stem), room)) + tail;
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

function fitName(name, idx) {
  let cut = name;
  if (byteLen(name) > MAX_BYTES) {
    const core = name.replace(/[. ]+$/, '') || name;
    const dot = core.lastIndexOf('.');
    const ext = dot > 0 ? core.slice(dot) : '';
    cut = fit(core.slice(0, core.length - ext.length), ext);
    if (cut === ext) cut = fit(core, '');
    if (!extrasNameKey(cut)) cut = '';
  }
  return isFolderName(cut) ? `extra-${idx + 1}` : cut;
}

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

export function addedExtrasName(heldNames, name) {
  return uniqueExtrasNames([...heldNames, name]).at(-1);
}
