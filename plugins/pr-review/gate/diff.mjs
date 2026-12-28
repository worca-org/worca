const MAX_LINE = 2000;
const HEADER = /^diff --git a\/(.+)$/;
const HEADER_QUOTED = /^diff --git "a\/(?:[^"\\]|\\.)*" "b\/((?:[^"\\]|\\.)*)"$/;
const ESCAPES = { t: '\t', n: '\n', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', '"': '"', '\\': '\\' };

function unquote(s) {
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '\\') {
      bytes.push(...Buffer.from(s[i]));
      continue;
    }
    const oct = /^[0-3][0-7]{2}/.exec(s.slice(i + 1, i + 4));
    if (oct) {
      bytes.push(parseInt(oct[0], 8));
      i += 3;
    } else {
      bytes.push(...Buffer.from(ESCAPES[s[i + 1]] ?? s[i + 1]));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function plainPath(rest) {
  const mid = (rest.length - 3) / 2;
  if (Number.isInteger(mid) && rest.slice(mid, mid + 3) === ' b/' && rest.slice(0, mid) === rest.slice(mid + 3)) {
    return rest.slice(0, mid);
  }
  const parts = rest.split(' b/');
  return parts.length === 2 ? parts[1] : null;
}

function headerPath(line) {
  const q = HEADER_QUOTED.exec(line);
  if (q) return { key: unquote(q[1]), ambiguous: false };
  const h = HEADER.exec(line);
  if (h && !h[1].includes('"')) {
    const p = plainPath(h[1]);
    if (p !== null) return { key: p, ambiguous: false };
  }
  return { key: line.slice('diff --git '.length), ambiguous: true };
}
const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)/;

export function parseNameStatus(text) {
  const parts = String(text).split('\0');
  const sections = [];
  const all = [];
  const renames = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const typeChange = parts[i].startsWith('T');
    const renamed = parts[i].startsWith('R');
    if (/^[RC]/.test(parts[i])) i += 1;
    sections.push(parts[i + 1]);
    if (typeChange) sections.push(parts[i + 1]);
    if (renamed) {
      all.push(parts[i]);
      renames.push({ from: parts[i], to: parts[i + 1] });
    }
    all.push(parts[i + 1]);
  }
  return { sections, paths: [...new Set(all)], renames };
}

export function parseUnifiedDiff(text, paths = null) {
  const entries = [];
  let cur = null;
  let n = 0;
  let sections = 0;
  let merged = false;
  let inHunk = false;
  for (const raw of String(text).split('\n')) {
    const line = raw.length > MAX_LINE + 1 ? raw.slice(0, MAX_LINE + 1) : raw;
    if (line.startsWith('diff --git ')) {
      const h = paths ? { key: paths[sections] ?? line.slice('diff --git '.length), ambiguous: false } : headerPath(line);
      sections += 1;
      inHunk = false;
      const twin = paths && sections > 1 && paths[sections - 2] === h.key ? entries[entries.length - 1] : null;
      merged = !!twin;
      if (twin) {
        cur = twin.file;
        cur.status = 'M';
        continue;
      }
      cur = { status: 'M', added: [], removed: [] };
      entries.push({ key: h.key, ambiguous: h.ambiguous, file: cur });
      continue;
    }
    if (!cur) continue;
    const hunk = HUNK.exec(line);
    if (hunk) {
      n = Number(hunk[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk) {
      const entry = entries[entries.length - 1];
      const moved = paths ? null : /^(?:rename to |copy to )(.+)$/.exec(line);
      const named = moved || /^\+\+\+ b\/(.+)$/.exec(line);
      if (named && (moved || entry.ambiguous)) {
        entry.key = named[1];
        entry.ambiguous = false;
      }
      if (merged) continue;
      if (line.startsWith('new file mode')) cur.status = 'A';
      else if (line.startsWith('deleted file mode')) cur.status = 'D';
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++')) {
      cur.added.push({ n, text: line.slice(1) });
      n += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      cur.removed.push(line.slice(1));
    } else if (line.startsWith(' ')) {
      n += 1;
    }
  }
  for (const p of (paths || []).slice(sections)) entries.push({ key: p, file: { status: 'M', added: [], removed: [] } });
  return new Map(entries.map((e) => [e.key, e.file]));
}

// Why: a reader that numbers the diff file's own lines gives a place that is not in the new file.
export function numberDiff(text) {
  let oldLeft = 0;
  let newLeft = 0;
  let at = 0;
  const pad = (n) => String(n).padStart(6);
  return text.split('\n').map((line, i, all) => {
    if (i === all.length - 1 && line === '') return line;
    if (line.startsWith('diff --git ')) { oldLeft = 0; newLeft = 0; }
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith('\\')) return `${pad('')} ${line}`;
      if (line.startsWith('-')) { oldLeft--; return `${pad('')} ${line}`; }
      if (!line.startsWith('+')) oldLeft--;
      newLeft--;
      return `${pad(at++)} ${line}`;
    }
    const h = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (h) { oldLeft = Number(h[1] ?? 1); at = Number(h[2]); newLeft = Number(h[3] ?? 1); }
    return `${pad('')} ${line}`;
  }).join('\n');
}
