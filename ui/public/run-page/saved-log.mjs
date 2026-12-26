// ui/public/run-page/saved-log.mjs — the saved run page's log: its last lines first, the whole log once the person
// narrows, searches, copies or picks from the graph, under the same filter bar as the live log (./log-filter-bar.mjs).
import { compileLogFilter, logFacets } from '../log-filter.mjs';
import { newCycleState, projectLogRecord } from '../../../src/shared/log-line.mjs';
import { nodeLabelLookup } from './agent-groups.mjs';
import { paintExecChip, paintSessionChip, readLogFilterFrom, refillFilterSelect, scheduleLogSearch, wireExecChip, wireSessionChip } from './log-filter-bar.mjs';

// A saved log's last lines, as many as a pane shows: a long run's log runs to megabytes, and opening its page must not
// read all of it. The server cuts at whole lines.
export function logTailUrl(url, lines) {
  return `${url}${url.includes('?') ? '&' : '?'}tail=${lines}`;
}

// Saved NDJSON text as log records; a torn line is skipped.
export function parseLogRecs(text) {
  const recs = [];
  for (const raw of text.split('\n')) {
    const t = raw.trim();
    if (!t) continue;
    // Why: A crash can cut a line in the middle of the file: one bad line must not hide the whole log.
    try { recs.push(projectLogRecord(JSON.parse(t))); } catch { /* a torn line */ }
  }
  return recs;
}

// The whole saved log at `url`, read once per screen (`holder`) and shared by its Logs tab and its step drawer. A
// failed read is forgotten, so the next ask tries again.
export function fullLogRecs(holder, url) {
  const memo = holder.__fullLogs || (holder.__fullLogs = new Map());
  let ask = memo.get(url);
  if (!ask) {
    ask = fetch(url)
      .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.text(); })
      .then(parseLogRecs)
      .catch((e) => { if (memo.get(url) === ask) memo.delete(url); throw e; });
    memo.set(url, ask);
  }
  return ask;
}

/**
 * @param {{ maxLines: number, buildBar: () => HTMLElement, appendLogRec: Function, copyLog: Function }} deps
 *   the most lines a pane shows, a new filter bar, the line builder, and Copy.
 * @returns {{ load(panel: HTMLElement, logUrl: string, st?: object|null): Promise<void> }}
 */
export function createSavedLog({ maxLines, buildBar, appendLogRec, copyLog }) {
  // Fetch the persisted NDJSON and render each line with the SAME line builder the live log uses, so persisted logs look
  // identical to live ones, the filter bar included. The panel's hooks (`__setLogSource`, `__setLogFilter`, and the parked
  // `__pendingLogSource` / `__pendingLogFilter`) are how a click on the run's graph narrows it.
  // It reads the log's last lines first. The whole log is read once, the first time the person narrows, searches,
  // copies or picks from the graph, since the last lines alone would hide older matches.
  async function load(panel, logUrl, st = null) {
    const doc = panel.ownerDocument;
    const bar = buildBar();
    const box = doc.createElement('div');
    box.className = 'log';
    panel.innerHTML = '';
    panel.append(bar, box);
    // A later load of this panel (a retry) owns it from here: an answer to an earlier one touches nothing.
    const gen = (panel.__logGen || 0) + 1;
    panel.__logGen = gen;
    const stale = () => panel.__logGen !== gen;
    const holder = panel.closest('.hd') || panel;   // the screen, so the step drawer shares the whole log
    try {
      const res = await fetch(logTailUrl(logUrl, maxLines));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // An answer that does not say it was cut holds the whole log (a server from before the tail).
      const cut = res.headers?.get?.('X-Log-Truncated') === '1';
      let recs = parseLogRecs(await res.text());
      if (stale()) return;
      if (!cut) {
        const memo = holder.__fullLogs || (holder.__fullLogs = new Map());
        if (!memo.has(logUrl)) memo.set(logUrl, Promise.resolve(recs));
      }
      let whole = !cut;
      let wholeAsk = null;
      let wholeError = '';
      const cutNote = () => {
        const note = doc.createElement('div');
        note.className = 'hint';
        note.textContent = wholeError
          ? `(the last ${recs.length} lines of a longer log; the rest did not load: ${wholeError})`
          : `(the last ${recs.length} lines of a longer log)`;
        return note;
      };
      const filter = { source: '', level: '', step: '', node: '', execution: '', cycle: '', search: '' };
      const paint = () => {
        box.innerHTML = '';
        const visible = compileLogFilter(filter);
        const matches = recs.filter(visible);
        // Tail-render: the History NDJSON is uncapped and every debounce tick
        // repaints — bound the DOM like the live card. Copy keeps ALL matches.
        const shown = matches.length > maxLines ? matches.slice(-maxLines) : matches;
        const frag = doc.createDocumentFragment();
        if (!whole) frag.appendChild(cutNote());
        if (shown.length < matches.length) {
          const note = doc.createElement('div');
          note.className = 'hint';
          note.textContent = `(showing the last ${shown.length} of ${matches.length} matching lines; copy takes all ${matches.length})`;
          frag.appendChild(note);
        }
        let cycleState = newCycleState();
        for (const rec of shown) cycleState = appendLogRec(frag, rec, cycleState);
        // Artifact log lines here open via /api/runs/:id (record:null), which the
        // server resolves by pipeline id for a live OR finished run.
        if (st && (st.id || st.pipelineId)) box._artifactCtx = { run: st, runId: st.pipelineId || st.id, record: null };
        box.appendChild(frag);
        if (matches.length === 0) {
          box.textContent = recs.length ? '(no lines match the filter)' : '(no log lines)';
          if (!whole) box.prepend(cutNote());   // no match among the last lines says nothing of the older ones
        }
      };
      // Same node/step re-purposing as paintLogFilters (the card): labels come
      // from the saved manifest (`st` = the detail's state; null on a legacy row).
      // The axis is chosen once, on the first lines: the whole log never switches it under a pick.
      const hStepSel = bar.querySelector('.log-f-step');
      const hLabelOf = nodeLabelLookup(st && st.stepper);
      const firstFacets = logFacets(recs);
      const nodeAxis = !!(firstFacets.nodes && firstFacets.nodes.length);
      hStepSel.dataset.axis = nodeAxis ? 'node' : 'step';
      if (nodeAxis) { hStepSel.title = 'Filter by node'; hStepSel.setAttribute('aria-label', 'Filter by node'); }
      const fillFacets = (facets) => {
        refillFilterSelect(bar.querySelector('.log-f-source'), 'all sources', facets.sources);
        refillFilterSelect(bar.querySelector('.log-f-level'), 'all levels', facets.levels);
        if (nodeAxis) refillFilterSelect(hStepSel, 'all nodes', facets.nodes, (id) => hLabelOf(id));
        else refillFilterSelect(hStepSel, 'all steps', facets.steps, (i) => `step ${i + 1}`);
        refillFilterSelect(bar.querySelector('.log-f-cycle'), 'all cycles', facets.cycles, (c) => `cycle ${c}`);
      };
      fillFacets(firstFacets);
      // The whole log replaces the last lines once it lands; a failed read keeps them, and the next ask tries again.
      const ensureWhole = () => {
        if (whole) return Promise.resolve();
        if (!wholeAsk) {
          wholeAsk = fullLogRecs(holder, logUrl).then((all) => {
            if (stale()) return;
            recs = all;
            whole = true;
            fillFacets(logFacets(recs));
            paint();
          }, (e) => {
            wholeAsk = null;
            if (stale()) return;
            wholeError = e.message;
            paint();
          });
        }
        return wholeAsk;
      };
      // The search box also carries `log-f`, so the guard is select-only: a
      // keystroke must not take the change path's undebounced repaint.
      bar.addEventListener('change', (e) => {
        if (!(e.target.closest && e.target.closest('select.log-f'))) return;
        Object.assign(filter, readLogFilterFrom(bar, filter.search));
        paint();
        ensureWhole();
      });
      // Reaching for a select starts the read, so its options are whole by the time the list opens.
      const reachSelect = (e) => { if (e.target.closest && e.target.closest('select.log-f')) ensureWhole(); };
      bar.addEventListener('focusin', reachSelect);
      bar.addEventListener('pointerdown', reachSelect);
      const searchHolder = {};
      bar.querySelector('.log-search').addEventListener('input', () => {
        ensureWhole();
        scheduleLogSearch(searchHolder, () => { Object.assign(filter, readLogFilterFrom(bar, filter.search)); paint(); });
      });
      bar.querySelector('.log-copy').addEventListener('click', async (e) => {
        const btn = e.target.closest('.log-copy');
        if (!whole) await ensureWhole();   // Copy takes every matching line, not only the last ones
        copyLog(btn, recs.filter(compileLogFilter(filter)));
      });

      // The History run-graph's node click drives THIS bar (wireHdGraphLogLinks).
      // It hands over an ORDERED CANDIDATE LIST rather than one string because the
      // source a node's lines carry differs by manifest vintage (agent key on a
      // server-built manifest, uiPhase on the legacy default): the first candidate
      // this run actually logged under wins, so neither vintage has to be detected.
      // When the run logged under none of them, candidates[0] is injected as an
      // option so the dropdown reads honestly and the box says "(no lines match
      // the filter)" instead of the click silently doing nothing. That injection
      // survives every repaint because the selects are filled outside paint(), and
      // the whole log's refill (refillFilterSelect) keeps options its facets lack.
      //
      // Membership is tested against the SELECT'S OWN OPTIONS, not facets.sources:
      // the facets never learn about an injected value, so a facet test would
      // re-inject a duplicate on every call — and Design Contract 3 (no toggle, a
      // re-click re-applies) makes repeat calls routine. Checking the options keeps
      // the setter idempotent AND lets a second click reuse the option the first
      // one added.
      //
      // Only `source` is touched; level/step/cycle/search are the user's, and the
      // bar's change listener re-reads the select via readLogFilterFrom into this
      // same object, so a later change event preserves the pick instead of
      // clobbering it.
      const sourceSel = bar.querySelector('.log-f-source');
      const hasSourceOption = (v) => [...sourceSel.options].some((o) => o.value === v);
      panel.__setLogSource = (candidates) => {
        const list = (Array.isArray(candidates) ? candidates : [candidates]).filter(Boolean).map(String);
        if (!list.length) return;
        const pick = list.find(hasSourceOption) || list[0];
        if (!hasSourceOption(pick)) {
          const opt = doc.createElement('option');
          opt.value = pick;
          opt.textContent = pick;
          sourceSel.appendChild(opt);
        }
        sourceSel.value = pick;
        filter.source = pick;
        paint();
        ensureWhole();
      };
      // The node and execution axes' twin of __setLogSource: a v2 graph-card click
      // (node) and a footer-row click (execution + node) land here, and so does the
      // chip's own clear. A patch may carry ANY filter key (wireExecChip sends the
      // bar's fresh values with the execution cleared). A node the run never logged
      // under is injected as an option — idempotently — for the same honesty as
      // __setLogSource: the dropdown names the pick and the pane says no line matched.
      const hist = { logFilter: filter, steps: (st && Array.isArray(st.steps)) ? st.steps : [], stepper: st && st.stepper };
      panel.__setLogFilter = (patch) => {
        Object.assign(filter, patch || {});
        if (patch && patch.node !== undefined && hStepSel.dataset.axis === 'node') {
          const want = String(patch.node || '');
          if (want && ![...hStepSel.options].some((o) => o.value === want)) {
            const opt = doc.createElement('option');
            opt.value = want;
            opt.textContent = hLabelOf(want);
            hStepSel.appendChild(opt);
          }
          hStepSel.value = want;
        }
        paintExecChip(hist, bar);
        paintSessionChip(hist, bar);
        paint();
        ensureWhole();
      };
      wireExecChip(bar, { read: () => filter, write: (patch) => panel.__setLogFilter(patch) });
      wireSessionChip(bar, { read: () => filter, write: (patch) => panel.__setLogFilter(patch) });

      paint();

      // A click that OPENED this tab ran before the fetch above resolved, so its
      // intent was parked on the panel element and is drained here — after the
      // first paint, and exactly once. Element-scoped rather than module-scoped so
      // it cannot outlive the screen. Deliberately INSIDE the try: on the error
      // path the slot is left intact, the catch clears panel.dataset.loaded so the
      // tab re-arms, and the intent survives to that retry.
      const pending = panel.__pendingLogSource;
      if (pending) {
        panel.__pendingLogSource = null;
        panel.__setLogSource(pending);
      }
      const pendingFilter = panel.__pendingLogFilter;
      if (pendingFilter) {
        panel.__pendingLogFilter = null;
        panel.__setLogFilter(pendingFilter);
      }
    } catch (e) {
      if (stale()) return;
      box.textContent = `Could not load logs: ${e.message}`;
      panel.dataset.loaded = ''; // allow a retry on the next open
    }
  }

  return { load };
}
