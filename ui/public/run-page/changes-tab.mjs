import { sectionKey, splitPatchSections, patchIndex } from '../../../src/shared/diff-view.mjs';
import { historyRunUrl } from '../history/history-detail.mjs';
import { gitOnlyResults } from '../history/diff-tab.mjs';
import { RD_TERMINAL } from '../runs/step-model.mjs';
import {
  editorOpenFor, firstChangedLine, buildOpenFileButton, runFolderOpenFor, buildOpenRunButton, clearOpenError,
} from '../diff-open-editor.mjs';
import { diffSectionMeta, renderFileBody, renderPaneHead, fileCountsNode, diffFileRows, diffTotals, renderDiffGrid } from '../diff-pane.mjs';
import { histEmpty, runScopeQuery, cssEscape } from '../page-util.mjs';
import { changesCounts, renderCountsNode, runChangesUrl, CHANGE_SIGN, CHANGE_WORD } from '../folder-changes.mjs';
import { kindChip, folderMembersOf } from '../run-kind.mjs';

function rdDiffRow(entry) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'rd-diff-row';
  btn.dataset.path = entry.f.path;
  if (entry.project) btn.dataset.project = entry.project;
  const name = document.createElement('span');
  name.className = 'rd-diff-row-path mono';
  name.textContent = entry.project ? `${entry.project}/${entry.f.path}` : entry.f.path;
  name.title = name.textContent;
  btn.append(name);
  if (entry.isNew) {
    const tag = document.createElement('span');
    tag.className = 'rd-diff-new';
    tag.textContent = 'new';
    btn.append(tag);
  }
  btn.append(fileCountsNode(document, entry.f));
  return btn;
}

function wsMemberChanges(record, st, key) {
  const m = record && Array.isArray(record.members) ? record.members.find((x) => x && x.memberKey === key) : null;
  return (m && m.changes) || (st && st.branches && st.branches[key] && st.branches[key].changes) || null;
}

export function hdFolderMembers(record, data) {
  const st = data && data.state;
  const list = [record, st].map(folderMembersOf).find((l) => l.length) || [];
  return list.map((m) => ({ ...m, changes: wsMemberChanges(record, st, m.memberKey) }));
}

export function memberChangesTotal(members) {
  return members.reduce((n, m) => n + ((changesCounts(m.changes) || {}).total || 0), 0);
}

export function createChangesTab({ deps }) {
  const {
    rdLoadData, historyKeyForRun, DIFF_BODY, openInEditor, chatPage, diffEditorModel, rdCtx, rdPaintTabBadges, paintFolderBars, rdFolderChanges,
    rdHistoryRecord,
  } = deps;

  async function rdFetchDiff(r) {
    if (!RD_TERMINAL.includes(r.status)) {
      const res = await fetch(`/api/runs/${encodeURIComponent(r.runId)}/live-diff`);
      if (res.status === 404) return { results: null, patch: '', live: true };
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      r._rdLiveDiff = body;
      return { results: body.results, patch: body.patch || '', live: true, capped: !!body.untrackedCapped };
    }
    const data = await rdLoadData(r);
    const results = data && data.results ? gitOnlyResults(data.results, rdFolderMembers(r).map((m) => m.memberKey)) : null;
    const key = historyKeyForRun(r);
    let patch = '';
    if (results && r.pipelineId && (key || r.workspaceId)) {
      const res = await fetch(historyRunUrl(r.pipelineId, r.workspaceId ? r : { projectKey: key }, '/diff'));
      if (res.ok) patch = await res.text();
    }
    return { results, patch, live: false };
  }

  function paintDiffFile(pane, index, entry, openCtx = null, note = undefined) {
    const key = sectionKey(entry.project, entry.f.path);
    const section = index && index.get(key);
    const { headEnd } = renderPaneHead(pane, entry);
    const { parsed } = renderFileBody(pane, section, { ...DIFF_BODY, note, meta: diffSectionMeta(entry, key, section) });
    const pick = openCtx && entry.f.status !== 'D' && !openCtx.protectedKeys.has(key)
      ? editorOpenFor(openCtx.model, { projectKey: entry.project, archived: false }) : null;
    if (pick) {
      const line = firstChangedLine(parsed);
      headEnd.append(buildOpenFileButton(document, { fileName: entry.f.path.split('/').pop(), label: pick.label, mode: pick.mode,
        onOpen: () => openInEditor(openCtx.runId, openCtx.q, { member: pick.member, workspace: !!openCtx.model.workspace,
          file: entry.f.path, line, mode: pick.mode }) }));
    }
  }

  function buildRdDiff(sec, ctx) {
    const r = ctx.run;
    sec.innerHTML = '';
    const note = document.createElement('div');
    note.className = 'rd-diff-note';
    const noteText = document.createElement('span');
    const refresh = document.createElement('button');
    refresh.type = 'button';
    refresh.className = 'btn btn-sm rd-diff-refresh';
    refresh.textContent = 'Refresh';
    const noteEnd = document.createElement('span');
    noteEnd.className = 'rd-diff-note-end';
    noteEnd.append(refresh);
    note.append(noteText, noteEnd);
    const host = document.createElement('div');
    host.className = 'rd-diff-host';
    sec.append(note, host);
    let epoch = 0;
    let picked = null;
    let openBtn = null;
    const load = async () => {
      const mine = ++epoch;
      const live = !RD_TERMINAL.includes(r.status);
      refresh.hidden = !live;
      noteText.textContent = live ? 'Live: the worktree right now, against where the run started.' : 'The final diff of this run.';
      refresh.disabled = true;
      const q = runScopeQuery(r);
      let out;
      let model = null;
      try {
        [out, model] = await Promise.all([rdFetchDiff(r),
          r.pipelineId ? diffEditorModel(r.pipelineId, q, { finishedNow: !live }) : null]);
      } catch (e) { out = { error: e.message }; }
      refresh.disabled = false;
      if (mine !== epoch || !sec.isConnected) return;
      openBtn?.remove();
      openBtn = null;
      clearOpenError(note);
      const folder = live && r.pipelineId ? runFolderOpenFor(model) : null;
      if (folder) {
        noteText.textContent = 'Live: edits you make there go into the run.';
        openBtn = buildOpenRunButton(document, { label: folder.label, onOpen: () => openInEditor(r.pipelineId, q, { mode: 'open' }) });
        noteEnd.append(openBtn);
      }
      const openCtx = r.pipelineId && model ? { runId: r.pipelineId, q, model,
        protectedKeys: new Set(live && Array.isArray(r._rdLiveDiff?.protectedPaths) ? r._rdLiveDiff.protectedPaths : []) } : null;
      host.innerHTML = '';
      if (out.error) { host.appendChild(histEmpty(`Could not load the diff: ${out.error}`)); return; }
      const results = out.results;
      const rows = results ? diffFileRows(results) : [];
      if (!rows.length) {
        const empty = document.createElement('div');
        empty.className = 'hd-diff-empty';
        empty.textContent = live ? 'No changes yet.' : 'No diff captured for this run.';
        host.appendChild(empty);
        return;
      }
      if (out.capped) noteText.textContent += ' Some new files are not listed.';
      const index = out.patch ? patchIndex(splitPatchSections(out.patch)) : null;
      renderDiffGrid({ host, rows, head: diffTotals(document, results), rowOf: rdDiffRow, keyOf: (e) => sectionKey(e.project, e.f.path), picked,
        onPick: (entry, { pane, key }) => { picked = key; paintDiffFile(pane, index, entry, openCtx); } });
      if (chatPage.askSide?.shown()) chatPage.askPanel?.pageChanged?.();
      rdPaintTabBadges(deps.runDetailState.screen || sec, rdCtx(r));
    };
    refresh.addEventListener('click', () => { void load(); });
    void load();
    let wasTerminal = RD_TERMINAL.includes(r.status);
    sec.__update = (c) => {
      const nowTerminal = RD_TERMINAL.includes(c.run.status);
      if (nowTerminal && !wasTerminal) { wasTerminal = true; void load(); }
    };
  }

  function buildChangesTab(sec, { pipelineId, memberKey = '', memberName = '', status = '', changes = null } = {}) {
    sec.replaceChildren();
    const bar = document.createElement('div'); bar.className = 'fc-bar-host'; bar.hidden = true; const host = document.createElement('div'); host.className = 'rd-diff-host'; sec.append(bar, host);
    paintFolderBars(sec, { pipelineId, memberKey, memberName, status, changes });
    const empty = (text) => {
      const d = document.createElement('div');
      d.className = 'hd-diff-empty';
      d.textContent = text;
      host.replaceChildren(d);
    };
    if (!RD_TERMINAL.includes(status) || !pipelineId) { empty('No changes yet.'); return; }
    void (async () => {
      let res = null, body = {};
      try {
        res = await fetch(runChangesUrl(pipelineId, 'changes', { memberKey }));
        try { body = (await res.json()) || {}; } catch { body = {}; }
      } catch (e) {
        if (host.isConnected) host.replaceChildren(histEmpty(`Could not load the changes: ${e.message}`));
        return;
      }
      if (!host.isConnected) return;
      if (res.status === 404 && body.error === 'no changes') {
        const settledTo = changes && (changesCounts(changes) || {}).total ? changes.state : '';
        empty(settledTo === 'discarded' ? 'These changes were discarded.' : settledTo === 'applied' ? 'These changes were already applied to the folder.' : 'No files changed');
        return;
      }
      if (!res.ok) { host.replaceChildren(histEmpty(`Could not load the changes: ${body.error || 'HTTP ' + res.status}`)); return; }
      const files = Array.isArray(body.files) ? body.files : [];
      if (!files.length) { empty('No files changed'); return; }
      let patch = '';
      try {
        const pr = await fetch(runChangesUrl(pipelineId, 'changes/patch', { memberKey }));
        patch = pr.ok ? await pr.text() : '';
      } catch { patch = ''; }
      if (!host.isConnected) return;
      const index = patchIndex(splitPatchSections(patch));
      const SIGN_CLASS = { added: 'fc-add', modified: 'fc-upd', deleted: 'fc-del' };
      const rowOf = ({ path, change }) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'rd-diff-row fc-file';
        btn.dataset.path = path;
        btn.dataset.change = String(change || '');
        btn.setAttribute('aria-label', `${CHANGE_WORD[change]} ${path}`);
        const sign = document.createElement('span');
        sign.className = `fc-sign ${SIGN_CLASS[change] || ''}`.trim();
        sign.setAttribute('aria-hidden', 'true');
        sign.textContent = CHANGE_SIGN[change] || '';
        const name = document.createElement('span');
        name.className = 'rd-diff-row-path mono';
        name.textContent = path;
        name.title = path;
        btn.append(sign, name);
        return btn;
      };
      host.replaceChildren();
      renderDiffGrid({ host, head: [renderCountsNode(document, body.counts || {})], rowOf, keyOf: (f) => f.path,
        rows: files.map((f) => ({ path: String((f && f.path) || ''), change: f && f.change })),
        onPick: ({ path }, { pane }) => paintDiffFile(pane, index, { project: null, f: { path } }, null, body.patchTruncated && !index.has(sectionKey(null, path))
          ? '(all the changes together are too large: the lines of this file were not saved)' : undefined) });
    })();
  }

  function buildRdChanges(sec, ctx) {
    const paint = (r) => {
      const fm = rdFolderMembers(r);
      if (fm.length || r.kind === 'workspace-run') buildMemberChanges(sec, { pipelineId: r.pipelineId, status: r.status, members: fm });
      else buildChangesTab(sec, { pipelineId: r.pipelineId, status: r.status, changes: rdFolderChanges(r) });
    };
    paint(ctx.run);
    let was = RD_TERMINAL.includes(ctx.run.status);
    sec.__update = (c) => { if (!was && RD_TERMINAL.includes(c.run.status)) { was = true; paint(c.run); } };
  }

  function buildMemberChanges(sec, { pipelineId, status = '', members = [] } = {}) {
    sec.replaceChildren();
    if (!members.length) { const d = document.createElement('div'); d.className = 'hd-diff-empty'; d.textContent = 'Loading…'; sec.append(d); return; }
    for (const m of members) {
      const part = document.createElement('section');
      part.className = 'fc-member';
      part.dataset.memberKey = m.memberKey;
      part.setAttribute('aria-label', m.name);
      const head = document.createElement('h3');
      head.className = 'fc-member-head';
      const name = document.createElement('span');
      name.className = 'fc-member-name';
      name.textContent = m.name;
      head.append(name, kindChip(document, 'folder'));
      const body = document.createElement('div');
      body.className = 'fc-member-body';
      part.append(head, body);
      sec.append(part);
      buildChangesTab(body, { pipelineId, memberKey: m.memberKey, memberName: m.name, status, changes: m.changes || null });
    }
  }

  function rdFolderMembers(r) {
    if (!r) return [];
    const rec = r.pipelineId ? rdHistoryRecord(r) : null;
    const st = r._rdData && r._rdData.data && r._rdData.data.state;
    const list = [rec, st, r].map(folderMembersOf).find((l) => l.length) || [];
    return list.map((m) => ({ ...m, changes: wsMemberChanges(rec, st, m.memberKey) }));
  }

  function paintMemberBars(root, { pipelineId, status, members = [] } = {}) {
    if (!root) return;
    for (const m of members) {
      for (const part of root.querySelectorAll(`.fc-member[data-member-key="${cssEscape(m.memberKey)}"]`)) {
        paintFolderBars(part, { pipelineId, memberKey: m.memberKey, memberName: m.name, status, changes: m.changes || null });
      }
    }
  }

  return { buildRdDiff, buildChangesTab, buildRdChanges, buildMemberChanges, rdFolderMembers, paintMemberBars };
}
