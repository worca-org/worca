import { compileLogFilter, logFacets, logLineVisible } from '../log-filter.mjs';
import { newCycleState } from '../../../src/shared/log-line.mjs';
import { nodeLabelLookup } from './agent-groups.mjs';
import { fillFilterSelect, paintExecChip, paintSessionChip, readLogFilterFrom, scheduleLogSearch, wireExecChip, wireSessionChip } from './log-filter-bar.mjs';

const logBox = (sec) => (sec ? sec.querySelector('.log') : null);

export function clearLogPlaceholder(logEl) {
  if (logEl.dataset.empty) { logEl.textContent = ''; delete logEl.dataset.empty; }
}

function facetKeys(facets) {
  return new Set([
    ...facets.sources.map((s) => `s:${s}`),
    ...facets.levels.map((l) => `l:${l}`),
    ...facets.steps.map((i) => `t:${i}`),
    ...facets.cycles.map((c) => `c:${c}`),
    ...(facets.nodes || []).map((n) => `n:${n}`),
  ]);
}

function syncAutoscrollSwitch(r, host) {
  if (!r || !host) return;
  const sw = host.querySelector('.switch.autoscroll');
  if (!sw) return;
  const on = r.autoscroll !== false;
  sw.classList.toggle('on', on);
  sw.setAttribute('aria-checked', String(on));
}

export function setAutoscroll(r, on) {
  if (!r) return;
  r.autoscroll = !!on;
}

export function createLiveLog({ buildBar, buildSwitch, appendLogRec, trimLogDom, copyLog, pinToBottom, openSection }) {
  function follow(sec, r) {
    if (!r || r.autoscroll === false) return;
    pinToBottom(logBox(sec), r);
  }

  function renderLines(box, r) {
    box._artifactCtx = { run: r, runId: r.pipelineId || r.id, record: r.record || null };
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

  function repaint(sec, r) {
    const box = logBox(sec);
    if (!box) return;
    sec._cycleState = renderLines(box, r);
    follow(sec, r);
  }

  function paintFilters(r, root) {
    if (!root) return false;
    const facets = logFacets(r.logLines);
    const selSource = root.querySelector('.log-f-source');
    const selLevel = root.querySelector('.log-f-level');
    const selStep = root.querySelector('.log-f-step');
    const selCycle = root.querySelector('.log-f-cycle');
    fillFilterSelect(selSource, 'all sources', facets.sources, r.logFilter.source);
    fillFilterSelect(selLevel, 'all levels', facets.levels, r.logFilter.level);
    const labelOf = nodeLabelLookup(r.stepper);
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
    paintSessionChip(r, root);
    fillFilterSelect(selCycle, 'all cycles', facets.cycles, r.logFilter.cycle, (c) => `cycle ${c}`);
    root._logFacetKeys = facetKeys(facets);
    // Why: Without this the pane stays filtered by a value that its dropdown no longer shows.
    const effective = { ...readLogFilterFrom(root), search: r.logFilter.search };
    if (effective.source !== r.logFilter.source
      || effective.level !== r.logFilter.level
      || String(effective.step) !== String(r.logFilter.step)
      || String(effective.node || '') !== String(r.logFilter.node || '')
      || String(effective.cycle) !== String(r.logFilter.cycle)) {
      r.logFilter = effective;
      const box = logBox(root);
      if (box) root._cycleState = renderLines(box, r);
      return true;
    }
    return false;
  }

  function paintFiltersFor(sec, r, rec) {
    const seen = sec._logFacetKeys;
    if (!seen) return paintFilters(r, sec);
    for (const k of facetKeys(logFacets([rec]))) {
      if (!seen.has(k)) return paintFilters(r, sec);
    }
    return false;
  }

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

  function applyFilter(r, patch) {
    if (!r || !r.logFilter) return;
    Object.assign(r.logFilter, patch || {});
    const sec = openSection(r);
    if (sec) { paintFilters(r, sec); repaint(sec, r); }
  }

  function wireControls(sec, r) {
    sec.addEventListener('change', (e) => {
      if (!(e.target.closest && e.target.closest('select.log-f'))) return;
      r.logFilter = readLogFilterFrom(sec, r.logFilter.search || '');
      repaint(sec, r);
    });
    sec.addEventListener('input', (e) => {
      if (!(e.target.closest && e.target.closest('.log-search'))) return;
      scheduleLogSearch(sec, () => {
        r.logFilter = readLogFilterFrom(sec, r.logFilter.search || '');
        repaint(sec, r);
      });
    });
    const flip = () => {
      setAutoscroll(r, r.autoscroll === false);
      syncAutoscrollSwitch(r, sec);
      follow(sec, r);
    };
    sec.addEventListener('click', (e) => {
      const copy = e.target.closest && e.target.closest('.log-copy');
      if (copy) { copyLog(copy, r.logLines.filter(compileLogFilter(r.logFilter))); return; }
      if (e.target.closest && e.target.closest('.switch.autoscroll')) flip();
    });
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

    const searchBox = bar.querySelector('.log-search');
    if (searchBox) searchBox.value = r.logFilter.search || '';
    wireExecChip(bar, { read: () => r.logFilter, write: (patch) => applyFilter(r, patch) });
    wireSessionChip(bar, { read: () => r.logFilter, write: (patch) => applyFilter(r, patch) });
    syncAutoscrollSwitch(r, sec);
    repaint(sec, r);
    paintFilters(r, sec);

    // Why: Built again on each tab visit: bound twice, Copy runs twice and the scroll switch flips back.
    if (sec.dataset.wired !== '1') {
      sec.dataset.wired = '1';
      wireControls(sec, r);
    }

    sec.__update = (c) => { syncAutoscrollSwitch(c.run, sec); };
  }

  return { build, repaint, paintFilters, append, applyFilter };
}
