// ui/public/run-page/run-tags.mjs — the tag line in a run's head, and the tag picker it opens.
import { tagGroups, tagLineModel } from '../../../src/shared/tag-groups.mjs';
import { actionError } from '../action-errors.mjs';
import { notify } from '../feedback.mjs';
import { flagOn } from '../flags.mjs';
import { fetchTagVocabulary } from '../tag-input.mjs';
import { renderTagLine } from '../tag-line.mjs';
import { openTagPicker } from '../tag-picker.mjs';
import { fetchLabels } from '../label-picker.mjs';
import { jsonFetch } from '../http.mjs';

export function createRunTags({ deps }) {
  const { runs, scheduleRunsPaint, historyCache, historyRowsEdited, loadAllTagDims, applyLabelsLocally } = deps;

  // s2 (D11): the run target's dimensions, fetched once per project dir for the page session.
  const runTagDimsCache = new Map();   // projectDir → dims[] once answered, else { waiting: Set of repaint callbacks }

  function runRequiredKeys(projectDir, onLoad) {
    if (!projectDir) return [];
    const got = runTagDimsCache.get(projectDir);
    if (Array.isArray(got)) return got.filter((d) => d.required).map((d) => d.key);
    if (got) { if (onLoad) got.waiting.add(onLoad); return []; }
    const pending = { waiting: new Set(onLoad ? [onLoad] : []) };
    runTagDimsCache.set(projectDir, pending);
    fetch(`/api/tag-dimensions?projectDir=${encodeURIComponent(projectDir)}`)
      .then((r) => (r.ok ? r.json() : null)).catch(() => null)
      .then((info) => {
        runTagDimsCache.set(projectDir, Array.isArray(info?.dims) ? info.dims : []);
        for (const fn of pending.waiting) { try { fn(); } catch { /* a closed page */ } }
      });
    return [];
  }

  /** The run's tags a change confirmed by the server, patched into this tab at once (the History rows and the live entries). */
  function applyTagsLocally(id, tags) {
    for (const p of [...(historyCache.historyAll || []), ...(historyCache.historyArchived || [])]) if (p && p.id === id) p.tags = tags;
    for (const r of runs.values()) if (r.pipelineId === id) r.tags = tags;
    historyRowsEdited(); scheduleRunsPaint();
  }

  /** The run's dimensions: the cache entry when answered, else one fetch (a workspace run has no project: the machine-wide list). */
  async function runDimsFor(projectDir, workspace) {
    if (workspace || !projectDir) return loadAllTagDims();
    const got = runTagDimsCache.get(projectDir);
    if (Array.isArray(got)) return got;
    const info = await fetch(`/api/tag-dimensions?projectDir=${encodeURIComponent(projectDir)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const dims = Array.isArray(info?.dims) ? info.dims : [];
    runTagDimsCache.set(projectDir, dims);
    return dims;
  }

  /**
   * The tag line under a run page's state line (both pages: same templates). `screen` holds the line; get() answers the
   * run's current { tags, labels }; patch(p) stores a confirmed change on that source.
   */
  function paintRunTagLine(screen, { pipelineId, projectDir, workspace, get, patch }) {
    const host = screen && screen.querySelector('.tag-line');
    if (!host) return;
    const repaint = () => { if (screen.isConnected) paintRunTagLine(screen, { pipelineId, projectDir, workspace, get, patch }); };
    const cur = get() || {};
    const dimsKnown = !workspace && Array.isArray(runTagDimsCache.get(projectDir)) ? runTagDimsCache.get(projectDir) : [];
    const required = workspace ? [] : runRequiredKeys(projectDir, repaint);
    const model = tagLineModel({ tags: cur.tags || [], labels: cur.labels || [], required, labelsOn: flagOn('runLabels'), keyOrder: dimsKnown.map((d) => d.key) });
    const open = async ({ focusKey = null } = {}) => {
      if (host._opening) return;
      host._opening = true;
      try {
        const dims = await runDimsFor(projectDir, workspace);
        const vocab = await fetchTagVocabulary(workspace ? null : projectDir || null).catch(() => null);
        const labelsOn = flagOn('runLabels');
        const known = labelsOn ? (await fetchLabels()).map((x) => x.label) : null;
        const now = get() || {};
        const sendKey = async (change) => {
          try {
            const out = await jsonFetch('PUT', `/api/runs/${encodeURIComponent(pipelineId)}/tags`, change);
            patch({ tags: out.tags }); applyTagsLocally(pipelineId, out.tags); repaint();
          } catch (err) {
            notify(err && err.status === 404 ? { tone: 'err', title: 'Could not change the tags', detail: 'This run no longer exists.' } : actionError('change the tags', err, { lost: 'The tags may not have changed' }));
            throw err;
          }
        };
        const sendLabel = async (label, on) => {
          try {
            const out = await jsonFetch('POST', '/api/runs/bulk/labels', { pipelineIds: [pipelineId], [on ? 'add' : 'remove']: [label] });
            const next = out.runs[0]?.labels || [];
            patch({ labels: next }); applyLabelsLocally([{ id: pipelineId, labels: next }]); repaint();
          } catch (err) { notify(actionError('change the tags', err, { lost: 'The tags may not have changed' })); throw err; }
        };
        openTagPicker({ doc: document, anchor: () => host._tagBtn, groups: tagGroups({ dims, vocab, runTags: now.tags || [] }),
          labels: labelsOn ? { known, chosen: now.labels || [] } : null, focusKey, onSetKey: sendKey, onToggleLabel: sendLabel });
      } finally { host._opening = false; }
    };
    renderTagLine(document, host, model, { onOpen: (o) => { void open(o); },
      disabled: pipelineId ? null : { title: 'Tags can be set once the run has started.' } });
  }

  return { paintRunTagLine };
}
