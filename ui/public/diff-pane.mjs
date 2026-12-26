import { parseFileSection } from '../../src/shared/diff-view.mjs';
import { langForPath, canHighlightParsed, highlightParsed } from './syntax-highlight.mjs';

export function diffFileRows(results) {
  const rows = [];
  const push = (project, r) => {
    for (const f of r.newFiles || []) rows.push({ project, f, isNew: true });
    for (const f of r.changedFiles || []) rows.push({ project, f, isNew: false });
  };
  if (results.perProject && typeof results.perProject === 'object') {
    for (const [key, r] of Object.entries(results.perProject)) push(key, r || {});
  } else {
    push(null, results);
  }
  return rows;
}

export function fileCountsNode(doc, f) {
  const out = doc.createElement('span');
  out.className = 'mono hd-diff-counts';
  if (f.binary) {
    const binary = doc.createElement('span');
    binary.className = 'hint';
    binary.textContent = 'binary';
    out.appendChild(binary);
    return out;
  }
  if (f.added == null) return out;
  const add = doc.createElement('span');
  add.className = 'diff-add';
  add.textContent = `+${f.added}`;
  const del = doc.createElement('span');
  del.className = 'diff-del';
  del.textContent = `−${f.removed}`;
  out.append(add, doc.createTextNode(' '), del);
  return out;
}

export function diffTotals(doc, results) {
  const sums = results.summary || {};
  const n = (sums.filesNew || 0) + (sums.filesChanged || 0);
  const total = doc.createElement('b');
  total.textContent = `${n} file${n === 1 ? '' : 's'} changed`;
  return [total, fileCountsNode(doc, { added: sums.linesAdded || 0, removed: sums.linesRemoved || 0 })];
}

export function diffSectionMeta(entry, fileKey, section) {
  const path = String(section?.path ?? entry?.f?.path ?? '');
  return {
    fileKey: String(fileKey ?? ''),
    project: String(entry?.project ?? ''),
    path,
    oldPath: String(section?.oldPath ?? entry?.f?.from ?? path),
    newPath: path,
  };
}

function setSectionData(el, meta) {
  el.dataset.fileKey = String(meta.fileKey ?? '');
  el.dataset.project = String(meta.project ?? '');
  el.dataset.path = String(meta.path ?? '');
  el.dataset.oldPath = String(meta.oldPath ?? '');
  el.dataset.newPath = String(meta.newPath ?? '');
}

function diffRow(doc, line, meta) {
  const row = doc.createElement('div');
  row.className = `hd-dl hd-dl-row hd-dl-${line.kind}`;
  setSectionData(row, meta);
  row.dataset.old = line.oldNo == null ? '' : String(line.oldNo);
  row.dataset.new = line.newNo == null ? '' : String(line.newNo);

  const gutter = (side, no) => {
    const cell = doc.createElement('span');
    cell.className = `hd-dl-n hd-dl-n-${side}`;
    if (no == null) {
      cell.setAttribute('aria-hidden', 'true');
    } else {
      const visible = doc.createElement('span');
      visible.className = 'hd-dl-n-v';
      visible.setAttribute('aria-hidden', 'true');
      visible.textContent = String(no);
      const spoken = doc.createElement('span');
      spoken.className = 'sr-only';
      spoken.textContent = `${side === 'old' ? 'Old' : 'New'} line ${no}`;
      cell.append(visible, spoken);
    }
    return cell;
  };

  const code = doc.createElement('span');
  code.className = 'hd-dl-code';
  const sign = doc.createElement('span');
  sign.className = 'hd-dl-sign';
  sign.textContent = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
  const source = doc.createElement('span');
  source.className = 'hd-dl-src';
  source.textContent = line.text;
  code.append(sign, source);
  row.append(gutter('old', line.oldNo), gutter('new', line.newNo), code);
  return { row, source };
}

function afterPaint(win) {
  return new Promise((resolve) => {
    let settled = false;
    let timer;
    const finish = () => {
      if (settled) return;
      settled = true;
      win.clearTimeout(timer);
      resolve();
    };
    timer = win.setTimeout(finish, 50);
    if (typeof win.requestAnimationFrame === 'function') {
      win.requestAnimationFrame(() => win.setTimeout(finish, 0));
    } else {
      win.setTimeout(finish, 0);
    }
  });
}

function diffView(parsed, ownsBody) {
  let totalLines = 0;
  let digits = 3;
  for (const hunk of parsed.hunks) {
    totalLines += hunk.lines.length;
    for (const line of hunk.lines) {
      for (const no of [line.oldNo, line.newNo]) {
        if (Number.isSafeInteger(no)) digits = Math.max(digits, String(no).length);
      }
    }
  }
  return {
    parsed, ownsBody, digits, totalLines,
    refs: new Map(),
    applied: new Set(),
    highlighted: false,
    hunkIndex: 0, lineIndex: 0, renderedLines: 0,
  };
}

function applyHighlights(doc, view) {
  const { parsed, refs, applied, ownsBody } = view;
  for (const hunk of parsed.hunks) {
    if (applied.has(hunk) || !hunk.lines.length) continue;
    if (!hunk.lines.every((line) => Object.hasOwn(line, 'html') && refs.has(line))) continue;
    if (!ownsBody()) return;
    applied.add(hunk);
    const staged = [];
    let valid = true;
    for (const line of hunk.lines) {
      const liveSource = refs.get(line);
      const holder = doc.createElement('span');
      holder.innerHTML = line.html;
      const elements = [...holder.querySelectorAll('*')];
      if (holder.textContent !== line.text
        || elements.some((el) => el.tagName !== 'SPAN'
          || [...el.attributes].some((attribute) => attribute.name !== 'class'))) {
        valid = false;
        break;
      }
      staged.push({ liveSource, nodes: [...holder.childNodes] });
    }
    if (!valid) continue;
    for (const { liveSource, nodes } of staged) liveSource.replaceChildren(...nodes);
  }
}

async function enhanceBody(doc, view, lang, highlight) {
  const loading = highlight.forLanguage(lang);
  await afterPaint(doc.defaultView);
  const loaded = await loading;
  if (!loaded || !view.ownsBody()) return;
  if (!highlightParsed(view.parsed, lang, loaded.highlight) || !view.ownsBody()) return;
  view.highlighted = true;
  applyHighlights(doc, view);
}

function appendWindow(doc, body, view, { meta, tail, windowLines, onWindow }) {
  const { parsed, refs } = view;
  const frag = doc.createDocumentFragment();
  let added = 0;
  while (view.hunkIndex < parsed.hunks.length) {
    if (added >= windowLines && view.renderedLines < view.totalLines) break;
    const hunk = parsed.hunks[view.hunkIndex];
    if (view.lineIndex === 0) {
      const hh = doc.createElement('div');
      hh.className = 'hd-dl hd-dl-hunk';
      setSectionData(hh, meta);
      hh.textContent = hunk.header;
      frag.appendChild(hh);
    }
    while (view.lineIndex < hunk.lines.length && added < windowLines) {
      const line = hunk.lines[view.lineIndex];
      const rendered = diffRow(doc, line, meta);
      refs.set(line, rendered.source);
      frag.appendChild(rendered.row);
      view.lineIndex += 1;
      view.renderedLines += 1;
      added += 1;
    }
    if (view.lineIndex < hunk.lines.length) break;
    view.hunkIndex += 1;
    view.lineIndex = 0;
  }
  if (view.hunkIndex < parsed.hunks.length) {
    const remaining = view.totalLines - view.renderedLines;
    const next = Math.min(remaining, windowLines);
    const more = doc.createElement('div');
    more.className = 'hd-dl hd-dl-more';
    setSectionData(more, meta);
    const hint = doc.createElement('span');
    hint.className = 'hd-dl-more-hint';
    hint.textContent = `${view.renderedLines} of ${view.totalLines} lines shown`;
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'hd-dl-more-btn';
    button.textContent = `Show ${next} more line${next === 1 ? '' : 's'}`;
    button.addEventListener('click', () => {
      if (!view.ownsBody()) return;
      more.remove();
      appendWindow(doc, body, view, { meta, tail, windowLines, onWindow });
      if (view.highlighted) applyHighlights(doc, view);
    });
    more.append(hint, button);
    frag.appendChild(more);
  }
  body.insertBefore(frag, tail);
  onWindow?.(body, meta);
}

export function renderPaneHead(pane, entry) {
  const doc = pane.ownerDocument;
  const head = doc.createElement('div');
  head.className = 'hd-diff-pane-head mono';
  const path = doc.createElement('h3');
  path.className = 'hd-diff-path';
  path.textContent = entry.f.path;
  path.title = entry.f.from ? `${entry.f.from} → ${entry.f.path}` : entry.f.path;
  if (entry.f.from) path.setAttribute('aria-label', `Renamed from ${entry.f.from} to ${entry.f.path}`);
  const headEnd = doc.createElement('span');
  headEnd.className = 'hd-diff-head-end';
  headEnd.append(fileCountsNode(doc, entry.f));
  head.append(path, headEnd);
  pane.appendChild(head);
  return { head, headEnd };
}

export function renderFileBody(pane, section, {
  meta, note = '(no textual diff for this file)', windowLines, maxCodeUnits, owns = () => true, onWindow = null,
  highlight = null, tail = '(large file, diff truncated)',
}) {
  const doc = pane.ownerDocument;
  const body = doc.createElement('div');
  body.className = 'hd-diff-body mono';
  const parsed = section ? parseFileSection(section.raw, { maxCodeUnits }) : null;
  if (!parsed || parsed.binary || !parsed.hunks.length) {
    body.classList.add('hint');
    const line = doc.createElement('div');
    line.className = 'hd-diff-note';
    setSectionData(line, meta);
    line.textContent = note;
    body.appendChild(line);
    onWindow?.(body, meta);
    pane.appendChild(body);
    return { body, parsed };
  }
  const view = diffView(parsed, () => pane.isConnected && pane.contains(body) && owns());
  let cut = null;
  if (parsed.truncated) {
    cut = doc.createElement('div');
    cut.className = 'hint hd-diff-note hd-diff-trunc';
    setSectionData(cut, meta);
    cut.textContent = tail;
    body.appendChild(cut);
  }
  appendWindow(doc, body, view, { meta, tail: cut, windowLines, onWindow });
  body.style.setProperty('--hd-gutter-width', `calc(${view.digits}ch + 16px)`);
  pane.appendChild(body);
  const lang = highlight && langForPath(section.path || meta.path || section.oldPath);
  if (lang && canHighlightParsed(parsed)) void enhanceBody(doc, view, lang, highlight).catch(() => {});
  return { body, parsed };
}

export function renderDiffGrid({ host, rows = null, head, rowOf, keyOf, picked = null, onPick }) {
  const doc = host.ownerDocument;
  const make = (cls) => { const el = doc.createElement('div'); el.className = cls; return el; };
  const grid = make('hd-diff');
  const list = make('hd-diff-list');
  const pane = make('hd-diff-pane');
  grid.append(list, pane);
  host.appendChild(grid);
  const listHead = make('hd-diff-list-head');
  listHead.append(...head);
  const rowsHost = make('hd-diff-rows');
  list.append(listHead, rowsHost);
  if (!rows) return { list, pane, rowsHost };
  const buttons = [];
  const pick = (entry, btn) => {
    for (const b of buttons) b.classList.toggle('active', b === btn);
    pane.replaceChildren();
    onPick(entry, { pane, key: keyOf(entry) });
  };
  let first = null;
  for (const entry of rows) {
    const btn = rowOf(entry);
    btn.addEventListener('click', () => pick(entry, btn));
    buttons.push(btn);
    rowsHost.appendChild(btn);
    if (!first || keyOf(entry) === picked) first = { entry, btn };
  }
  if (first) pick(first.entry, first.btn);
  return { list, pane, rowsHost };
}
