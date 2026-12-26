import { compileLogFilter, logFacets } from '../log-filter.mjs';
import { newCycleState, projectLogRecord } from '../../../src/shared/log-line.mjs';
import { nodeLabelLookup } from './agent-groups.mjs';
import { paintExecChip, paintSessionChip, readLogFilterFrom, refillFilterSelect, scheduleLogSearch, wireExecChip, wireSessionChip } from './log-filter-bar.mjs';

export function logTailUrl(url, lines) {
  return `${url}${url.includes('?') ? '&' : '?'}tail=${lines}`;
}

export function parseLogRecs(text) {
  const recs = [];
  for (const raw of text.split('\n')) {
    const t = raw.trim();
    if (!t) continue;
    // Why: A crash can cut a line in the middle of the file: one bad line must not hide the whole log.
    try { recs.push(projectLogRecord(JSON.parse(t))); } catch {}
  }
  return recs;
}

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

export function createSavedLog({ maxLines, buildBar, appendLogRec, copyLog }) {
  async function load(panel, logUrl, st = null) {
    const doc = panel.ownerDocument;
    const bar = buildBar();
    const box = doc.createElement('div');
    box.className = 'log';
    panel.innerHTML = '';
    panel.append(bar, box);
    const gen = (panel.__logGen || 0) + 1;
    panel.__logGen = gen;
    const stale = () => panel.__logGen !== gen;
    const holder = panel.closest('.hd') || panel;
    try {
      const res = await fetch(logTailUrl(logUrl, maxLines));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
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
        if (st && (st.id || st.pipelineId)) box._artifactCtx = { run: st, runId: st.pipelineId || st.id, record: null };
        box.appendChild(frag);
        if (matches.length === 0) {
          box.textContent = recs.length ? '(no lines match the filter)' : '(no log lines)';
          if (!whole) box.prepend(cutNote());
        }
      };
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
      bar.addEventListener('change', (e) => {
        if (!(e.target.closest && e.target.closest('select.log-f'))) return;
        Object.assign(filter, readLogFilterFrom(bar, filter.search));
        paint();
        ensureWhole();
      });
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
        if (!whole) await ensureWhole();
        copyLog(btn, recs.filter(compileLogFilter(filter)));
      });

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
      panel.dataset.loaded = '';
    }
  }

  return { load };
}
