export const MAX_FILE_SECTION_CODE_UNITS = 500_000;

const HUNK_RANGE_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: [^\n]*)?$/;

export function hunkRange(header) {
  const raw = String(header || '');
  const m = HUNK_RANGE_RE.exec(raw.endsWith('\r') ? raw.slice(0, -1) : raw);
  if (!m) return null;
  const values = [m[1], m[2] ?? '1', m[3], m[4] ?? '1'].map(Number);
  if (!values.every((n) => Number.isSafeInteger(n) && n >= 0)) return null;
  const [oldStart, oldCount, newStart, newCount] = values;
  const safeRange = (start, count) => {
    if (count === 0) return start >= 0;
    return start >= 1 && start <= Number.MAX_SAFE_INTEGER - (count - 1);
  };
  if (!safeRange(oldStart, oldCount) || !safeRange(newStart, newCount)) return null;
  return { oldStart, oldCount, newStart, newCount };
}

export function splitPatchSections(text) {
  const out = [];
  const lines = String(text || '').split('\n');
  let project = null;
  let cur = null;
  const flush = () => {
    if (!cur) return;
    cur.raw = cur.rawLines.join('\n');
    delete cur.rawLines;
    out.push(cur);
    cur = null;
  };
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      flush();
      cur = { project, path: null, oldPath: null, header: line, rawLines: [line] };
      continue;
    }
    if (/^# \S/.test(line)) {
      flush();
      project = line.slice(2).trim();
      continue;
    }
    if (!cur) continue;

    cur.rawLines.push(line);
    if (cur.oldPath == null && line.startsWith('--- ')) {
      const p = stripSide(line.slice(4));
      if (p) cur.oldPath = p;
    } else if (cur.path == null && line.startsWith('+++ ')) {
      const p = stripSide(line.slice(4));
      if (p) cur.path = p;
    } else if (line.startsWith('rename from ')) {
      cur.oldPath = line.slice('rename from '.length).trim();
    } else if (line.startsWith('rename to ')) {
      cur.path = line.slice('rename to '.length).trim();
    }
  }
  flush();
  for (const s of out) {
    if (!s.path) s.path = s.oldPath || pathFromHeader(s.header);
    if (!s.oldPath) s.oldPath = s.path;
    delete s.header;
  }
  return out;
}

function pathFromHeader(header) {
  const rest = String(header || '').slice('diff --git '.length);
  const i = rest.lastIndexOf(' b/');
  if (i <= 0) return null;
  const newSide = rest.slice(i + 3).trim();
  return newSide || null;
}

function stripSide(s) {
  const t = String(s || '').split('\t')[0].trim();
  if (!t || t === '/dev/null') return null;
  return t.replace(/^[ab]\//, '');
}

export function parseFileSection(raw, { maxCodeUnits = MAX_FILE_SECTION_CODE_UNITS } = {}) {
  let text = String(raw || '');
  let truncated = false;
  if (text.length > maxCodeUnits) {
    const cut = text.lastIndexOf('\n', maxCodeUnits);
    if (cut > 0) {
      text = text.slice(0, cut);
    } else {
      text = text.slice(0, maxCodeUnits);
      const last = text.charCodeAt(text.length - 1);
      if (last >= 0xd800 && last <= 0xdbff) text = text.slice(0, -1);
    }
    truncated = true;
  }
  const res = { binary: false, truncated, hunks: [] };
  let hunk = null;
  let oldNo = null;
  let newNo = null;
  let oldRemaining = 0;
  let newRemaining = 0;
  const rows = text.split('\n');
  while (rows.length && rows[rows.length - 1] === '') rows.pop();
  for (const line of rows) {
    const structuralLine = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (structuralLine.startsWith('Binary files ')
      || structuralLine === 'GIT binary patch') {
      res.binary = true;
      continue;
    }
    if (structuralLine.startsWith('@@')) {
      const range = hunkRange(structuralLine);
      hunk = {
        header: structuralLine,
        oldStart: range?.oldStart ?? null,
        oldCount: range?.oldCount ?? null,
        newStart: range?.newStart ?? null,
        newCount: range?.newCount ?? null,
        lines: [],
      };
      oldNo = range?.oldStart ?? null;
      newNo = range?.newStart ?? null;
      oldRemaining = range?.oldCount ?? 0;
      newRemaining = range?.newCount ?? 0;
      res.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    if (line.startsWith('\\')) continue;

    const kind = line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'ctx';
    const source = kind === 'ctx'
      ? (line.startsWith(' ') ? line.slice(1) : line)
      : line.slice(1);
    const numbered = { kind, text: source, oldNo: null, newNo: null };
    if (kind !== 'add' && oldNo != null && oldRemaining > 0) {
      numbered.oldNo = oldNo++;
      oldRemaining -= 1;
    }
    if (kind !== 'del' && newNo != null && newRemaining > 0) {
      numbered.newNo = newNo++;
      newRemaining -= 1;
    }
    hunk.lines.push(numbered);
  }
  return res;
}

export function sectionKey(project, path) {
  return project ? `${project}\u0000${path}` : String(path || '');
}

export function patchIndex(sections) {
  const m = new Map();
  for (const s of Array.isArray(sections) ? sections : []) {
    if (s && s.path) m.set(sectionKey(s.project, s.path), s);
  }
  return m;
}
