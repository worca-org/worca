// ui/public/run-page/live-log.mjs — the live run page's log. The lines already sit in `r.logLines` and new ones arrive one
// by one (`append`), and the filter state IS `r.logFilter`, so leaving the page and coming back never resets a filter. The
// bar over it is the saved log's (./log-filter-bar.mjs). The render cursor lives on the SECTION (`sec._cycleState`): it
// says which cycle the pane last drew, so an append knows when a cycle separator is due.
import { compileLogFilter, logFacets, logLineVisible } from '../log-filter.mjs';
import { newCycleState } from '../../../src/shared/log-line.mjs';
import { nodeLabelLookup } from './agent-groups.mjs';
import { fillFilterSelect, paintExecChip, paintSessionChip, readLogFilterFrom, scheduleLogSearch, wireExecChip, wireSessionChip } from './log-filter-bar.mjs';

const logBox = (sec) => (sec ? sec.querySelector('.log') : null);

// A pane's empty-state note ('(no lines match the filter)') is plain text stamped with data-empty; an append clears it first.
export function clearLogPlaceholder(logEl) {
  if (logEl.dataset.empty) { logEl.textContent = ''; delete logEl.dataset.empty; }
}

// Every value a bar's selects offer, as one set: a new line rebuilds them only when it brings a value they lack.
function facetKeys(facets) {
  return new Set([
    ...facets.sources.map((s) => `s:${s}`),
    ...facets.levels.map((l) => `l:${l}`),
    ...facets.steps.map((i) => `t:${i}`),
    ...facets.cycles.map((c) => `c:${c}`),
    ...(facets.nodes || []).map((n) => `n:${n}`),
  ]);
}

// Mirror r.autoscroll onto a host's switch (class + aria). One-way: model → DOM.
function syncAutoscrollSwitch(r, host) {
  if (!r || !host) return;
  const sw = host.querySelector('.switch.autoscroll');
  if (!sw) return;
  const on = r.autoscroll !== false;
  sw.classList.toggle('on', on);
  sw.setAttribute('aria-checked', String(on));
}

// Toggle a run's auto-scroll. Enabling does NOT jump to the bottom: per the product
// decision, re-enabling holds the current position and only the NEXT arriving line
// follows. Disabling freezes the log.
export function setAutoscroll(r, on) {
  if (!r) return;
  r.autoscroll = !!on;
}

/**
 * @param {{ buildBar: () => HTMLElement, buildSwitch: () => HTMLElement, appendLogRec: Function, trimLogDom: Function,
 *   copyLog: Function, pinToBottom: Function, openSection: Function }} deps
 *   a new filter bar and auto-scroll switch, the line builder and its line cap, Copy, the coalesced scroll pin, and
 *   `openSection(r)`: the Logs section of the page open on this run, or null.
 */
export function createLiveLog({ buildBar, buildSwitch, appendLogRec, trimLogDom, copyLog, pinToBottom, openSection }) {
  // Pin to the bottom when auto-scroll is on.
  function follow(sec, r) {
    if (!r || r.autoscroll === false) return;
    pinToBottom(logBox(sec), r);
  }

  // Every line of r.logLines that r.logFilter lets through, into `box`. Returns the cursor of the last cycle drawn.
  // One fragment, one reflow: appending 4000 nodes into the live document per debounce tick is where search jank came from.
  function renderLines(box, r) {
    // Without the click context every `.log-artifact` link here is inert: the delegated
    // handler walks up, finds nothing, preventDefaults and stops.
    box._artifactCtx = { run: r, runId: r.pipelineId || r.id, record: r.record || null };
    // Auto-scroll OFF freezes the viewport: carry the position across the
    // wipe+rebuild (the browser clamps if the filtered content is shorter).
    const savedTop = box.scrollTop;
    box.innerHTML = '';
    delete box.dataset.empty;
    const visible = compileLogFilter(r.logFilter);
    const frag = box.ownerDocument.createDocumentFragment();
    let shown = 0;
    let cycleState = newCycleState();
    for (const rec of r.logLines) {
      if (!visible(rec)) continue;
      cycleState = appendLogRec(frag, rec, cycleState);
      shown++;
    }
    box.appendChild(frag);
    trimLogDom(box);
    if (shown === 0 && r.logLines.length) {
      box.textContent = '(no lines match the filter)';
      box.dataset.empty = '1';
    }
    if (r.autoscroll === false && savedTop) box.scrollTop = savedTop;
    return cycleState;
  }

  // Full re-render of the pane from the model.
  function repaint(sec, r) {
    const box = logBox(sec);
    if (!box) return;
    sec._cycleState = renderLines(box, r);
    follow(sec, r);
  }

  // (Re)populate the bar's dropdowns from the lines seen so far.
  // Returns true when the pane was fully repainted (see below), false otherwise.
  function paintFilters(r, root) {
    if (!root) return false;
    const facets = logFacets(r.logLines);
    const selSource = root.querySelector('.log-f-source');
    const selLevel = root.querySelector('.log-f-level');
    const selStep = root.querySelector('.log-f-step');
    const selCycle = root.querySelector('.log-f-cycle');
    fillFilterSelect(selSource, 'all sources', facets.sources, r.logFilter.source);
    fillFilterSelect(selLevel, 'all levels', facets.levels, r.logFilter.level);
    // The step select is RE-PURPOSED as the node select once the run logged node
    // ids (v2 graph runs): data-axis tells readLogFilterFrom which axis it holds.
    // v1 records (stepIndex, no nodeId) keep today's `step N` options.
    const labelOf = nodeLabelLookup(r.stepper);
    // A graph click (applyFilter) can name a node BEFORE that node has logged a
    // line — the graph host is painted from the ledger, the facets only from
    // `r.logLines`. Keep the node axis live for such a pick and offer the node as
    // its own option, so the model's value is representable in the DOM; otherwise
    // the reconcile below reads `node: ''` back out of a step-axis select and
    // silently wipes the pick on the very next paint. This is exactly the honesty
    // the saved log's __setLogFilter gives its bar.
    const wantNode = String(r.logFilter.node || '');
    const nodeFacets = facets.nodes || [];
    if (nodeFacets.length || wantNode) {
      selStep.dataset.axis = 'node';
      selStep.title = 'Filter by node'; selStep.setAttribute('aria-label', 'Filter by node');
      const nodeValues = wantNode && !nodeFacets.some((n) => String(n) === wantNode)
        ? [...nodeFacets, wantNode] : nodeFacets;
      fillFilterSelect(selStep, 'all nodes', nodeValues, wantNode, (id) => labelOf(id));
    } else {
      selStep.dataset.axis = 'step';
      selStep.title = 'Filter by step'; selStep.setAttribute('aria-label', 'Filter by step');
      fillFilterSelect(selStep, 'all steps', facets.steps, r.logFilter.step, (i) => `step ${i + 1}`);
    }
    paintExecChip(r, root);
    paintSessionChip(r, root);   // not reconciled below either: it reads back what this wrote, and has no facets
    // Cycles are the loop's own 1-based counter, so unlike steps they are NOT
    // shifted for display.
    fillFilterSelect(selCycle, 'all cycles', facets.cycles, r.logFilter.cycle, (c) => `cycle ${c}`);
    root._logFacetKeys = facetKeys(facets);
    // A selection whose value vanished from the facets (log rotation, rebuild)
    // fell back to "all" in the DOM; mirror that into the model and repaint so
    // the pane never stays filtered by a value the dropdowns no longer show.
    // Search is free text — no facet can vanish from it, so reconciliation must
    // never touch it. The DOM box may be a fresh empty clone (rebuild) or
    // mid-keystroke ahead of the debounce; the model owns the term here.
    const effective = { ...readLogFilterFrom(root), search: r.logFilter.search };
    if (effective.source !== r.logFilter.source
      || effective.level !== r.logFilter.level
      || String(effective.step) !== String(r.logFilter.step)
      // `|| ''` on BOTH sides: a filter object built before the node key existed
      // (undefined) must read as "all", not force a repaint on every paint. The
      // EXECUTION axis is deliberately not compared: paintExecChip above writes the
      // chip's dataset from r.logFilter.execution, so readLogFilterFrom can only
      // read that same value back — and a chip has no facets to fall out of.
      || String(effective.node || '') !== String(r.logFilter.node || '')
      || String(effective.cycle) !== String(r.logFilter.cycle)) {
      r.logFilter = effective;
      const box = logBox(root);
      if (box) root._cycleState = renderLines(box, r);
      return true;
    }
    return false;
  }

  // Cheap per-line facet check: rebuild the
  // dropdowns only when THIS record introduces a value they do not offer yet, so a
  // 4000-line model is not re-scanned per arriving line.
  function paintFiltersFor(sec, r, rec) {
    const seen = sec._logFacetKeys;
    if (!seen) return paintFilters(r, sec);
    for (const k of facetKeys(logFacets([rec]))) {
      if (!seen.has(k)) return paintFilters(r, sec);
    }
    return false;
  }

  /** The newest line of r.logLines, straight into the pane: re-rendering all of them per line is the jank this avoids. */
  function append(sec, r) {
    const rec = r.logLines[r.logLines.length - 1];
    if (!rec) return;
    const repainted = paintFiltersFor(sec, r, rec);
    const box = logBox(sec);
    if (!box || repainted || !logLineVisible(rec, r.logFilter)) return;
    clearLogPlaceholder(box);
    sec._cycleState = appendLogRec(box, rec, sec._cycleState ?? null);
    trimLogDom(box);
    follow(sec, r);
  }

  /** The ONE writer of a run's log filter from outside its own bar (a graph click, the chips). Assign, then repaint the
   *  open run page's Logs tab. */
  function applyFilter(r, patch) {
    if (!r || !r.logFilter) return;
    Object.assign(r.logFilter, patch || {});
    const sec = openSection(r);
    if (sec) { paintFilters(r, sec); repaint(sec, r); }
  }

  // The four control listeners, bound once per section element (see build).
  function wireControls(sec, r) {
    sec.addEventListener('change', (e) => {
      if (!(e.target.closest && e.target.closest('select.log-f'))) return;
      r.logFilter = readLogFilterFrom(sec, r.logFilter.search || '');
      repaint(sec, r);
    });
    // Debounced: `input` fires per keystroke and each repaint
    // rebuilds every visible line.
    sec.addEventListener('input', (e) => {
      if (!(e.target.closest && e.target.closest('.log-search'))) return;
      scheduleLogSearch(sec, () => {
        r.logFilter = readLogFilterFrom(sec, r.logFilter.search || '');
        repaint(sec, r);
      });
    });
    const flip = () => {
      setAutoscroll(r, r.autoscroll === false);   // the model
      syncAutoscrollSwitch(r, sec);               // …and this screen's switch
      follow(sec, r);
    };
    sec.addEventListener('click', (e) => {
      const copy = e.target.closest && e.target.closest('.log-copy');
      if (copy) { copyLog(copy, r.logLines.filter(compileLogFilter(r.logFilter))); return; }
      if (e.target.closest && e.target.closest('.switch.autoscroll')) flip();
    });
    // a11y twin of the click path: the switch is role="switch" + tabindex="0".
    sec.addEventListener('keydown', (e) => {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      if (!(e.target.closest && e.target.closest('.switch.autoscroll'))) return;
      e.preventDefault();
      flip();
    });
  }

  function build(sec, ctx) {
    const r = ctx.run;
    const doc = sec.ownerDocument;
    sec.innerHTML = '';
    sec.classList.add('rd-sec-logs');

    const block = doc.createElement('div');
    block.className = 'run-log';
    const head = doc.createElement('div');
    head.className = 'run-log-head';
    const label = doc.createElement('span');
    label.className = 'll-label';
    label.textContent = 'Live log';
    const bar = buildBar();
    head.append(label, bar, buildSwitch());
    const box = doc.createElement('div');
    box.className = 'log';
    block.append(head, box);
    sec.appendChild(block);

    // The clone's search box is born empty; mirror the run's stored term so the
    // visible bar matches the filter the hydration below actually applies.
    const searchBox = bar.querySelector('.log-search');
    if (searchBox) searchBox.value = r.logFilter.search || '';
    // The execution and session chips, bound on THIS bar so they fire before the
    // section-level change handler below re-reads the (then consistent) DOM. The bar is a new element on every build (a
    // re-activated tab rebuilds it), so they bind here, not once per section with the handlers below.
    wireExecChip(bar, { read: () => r.logFilter, write: (patch) => applyFilter(r, patch) });
    wireSessionChip(bar, { read: () => r.logFilter, write: (patch) => applyFilter(r, patch) });
    syncAutoscrollSwitch(r, sec);
    repaint(sec, r);
    paintFilters(r, sec);

    // Nothing above this screen delegates its log controls, so it binds its own.
    //
    // ONCE per section ELEMENT, not once per build: a hidden section is re-armed by
    // clearing dataset.loaded, so this builder runs again on every
    // tab re-activation — and `sec.innerHTML = ''` above wipes the CHILDREN, not the
    // listeners bound to `sec` itself. Without the guard each re-activation would add
    // another copy of all four and one keystroke would run N repaints.
    //
    // Closing over `r` is safe despite binding once: a section is only ever rebuilt
    // for the SAME run — a hop to another run rebuilds the whole screen from
    // #run-detail-tpl, so the new run gets brand-new section nodes.
    if (sec.dataset.wired !== '1') {
      sec.dataset.wired = '1';
      wireControls(sec, r);
    }

    // Lines arrive through `append`, never through __update:
    // re-rendering every line on every `state` frame is exactly the
    // jank the incremental append exists to avoid. All __update owes is the switch.
    sec.__update = (c) => { syncAutoscrollSwitch(c.run, sec); };
  }

  return { build, repaint, paintFilters, append, applyFilter };
}
