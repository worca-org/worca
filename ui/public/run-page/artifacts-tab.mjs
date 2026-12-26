import { createArtifactBrowser } from '../artifacts/browser.mjs';
import { CYCLE_KEY_SEP, nodeLabelLookup, subsGroupsForRender } from './agent-groups.mjs';

const MAX_HYDRATE_PAGES = 5;

function nodeIdOf(key) {
  const i = String(key).indexOf(CYCLE_KEY_SEP);
  return i >= 0 ? String(key).slice(0, i) : String(key);
}

function stepOrder(stateLike = {}) {
  const out = [];
  for (const k of Object.keys(subsGroupsForRender(stateLike.subAgents, stateLike.steps, stateLike.stepper))) {
    const nid = nodeIdOf(k);
    if (!out.includes(nid)) out.push(nid);
  }
  return out;
}

export function createArtifactsTab({ openArtifact, downloadArtifact, isDisplayable, relOf, closestIndex }) {
  function mount(sec, artifacts, ctx, stateLike = {}, { emptyText = 'No artifacts' } = {}) {
    sec.__afbCtx = { ctx: ctx || {}, stateLike: stateLike || {} };
    const list = (Array.isArray(artifacts) ? artifacts : []).filter(isDisplayable);
    const host = sec.__afbHost;
    if (sec.__afb && host && host.parentNode === sec) {
      while (host.nextSibling) host.nextSibling.remove();
      while (host.previousSibling) host.previousSibling.remove();
      sec.__afb.update(list);
      return sec.__afb;
    }
    if (sec.__afb) sec.__afb.destroy();
    const fresh = sec.ownerDocument.createElement('div');
    fresh.className = 'afb-host';
    sec.replaceChildren(fresh);
    const labelOf = (id) => nodeLabelLookup(sec.__afbCtx.stateLike.stepper)(id);
    sec.__afbHost = fresh;
    sec.__afb = createArtifactBrowser({
      doc: sec.ownerDocument,
      host: fresh,
      artifacts: list,
      emptyText,
      nodeLabel: labelOf,
      order: () => stepOrder(sec.__afbCtx.stateLike),
      onOpen: (a, siblings) => { openArtifact({ ...sec.__afbCtx.ctx, nodeLabel: labelOf }, a, siblings); },
      onDownload: (a) => { downloadArtifact(sec.__afbCtx.ctx, a); },
    });
    return sec.__afb;
  }

  function buildLive(sec, ctx) {
    const paint = (c) => {
      const r = c.run;
      mount(sec, r.artifacts, { run: r, runId: r.id },
        { subAgents: r.subAgents, steps: r.steps, stepper: r.stepper }, { emptyText: 'No artifacts yet' });
      hydrate(r).then((added) => { if (added) paint(c); });
      if (r.__artifactsCapped) {
        const note = sec.ownerDocument.createElement('div');
        note.className = 'hint artifact-truncated';
        note.textContent = 'This run indexed more artifacts than could be loaded here.';
        sec.appendChild(note);
      }
    };
    paint(ctx);
    sec.__update = paint;
  }

  function hydrate(r) {
    const pid = r && r.pipelineId;
    if (!pid) return Promise.resolve(false);
    // Why: Share the promise: a tab rebuilt during the walk would get false and keep saying it has no files.
    if (r.__artifactsHydrate) return r.__artifactsHydrate;
    const resumeFrom = Number.isSafeInteger(r.__artifactsHydrateFrom) ? r.__artifactsHydrateFrom : 0;
    const base = `/api/runs/${encodeURIComponent(pid)}/artifacts`;
    const readPage = (offset, acc, depth) => fetch(offset ? `${base}?offset=${offset}` : base)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
      .then((body) => {
        if (!body) {
          r.__artifactsHydrateFrom = offset;
          return { rows: offset === resumeFrom && !acc.length ? null : acc, complete: false };
        }
        for (const a of (Array.isArray(body.artifacts) ? body.artifacts : [])) acc.push(a);
        if (body.truncated && body.nextOffset != null) {
          if (depth + 1 < MAX_HYDRATE_PAGES) return readPage(body.nextOffset, acc, depth + 1);
          r.__artifactsCapped = true;
          r.__artifactsHydrateFrom = body.nextOffset;
          return { rows: acc, complete: true };
        }
        return { rows: acc, complete: true };
      });
    r.__artifactsHydrate = readPage(resumeFrom, [], 0)
      .then(({ rows, complete }) => {
        if (!rows) { r.__artifactsHydrate = null; return false; }
        // Why: Later calls must get false: the same true again would repaint without end and freeze the tab.
        r.__artifactsHydrate = complete ? Promise.resolve(false) : null;
        if (!rows.length) return false;
        if (!Array.isArray(r.artifacts)) r.artifacts = [];
        // Why: A path can end with several rows' names: count only the closest, or a real file is never listed.
        const delivered = new Set();
        for (const live of r.artifacts) {
          const at = closestIndex(rows, relOf(live));
          if (at >= 0) delivered.add(at);
        }
        let added = 0;
        for (let i = 0; i < rows.length; i += 1) {
          if (delivered.has(i) || !relOf(rows[i])) continue;
          r.artifacts.push(rows[i]);
          added += 1;
        }
        return added > 0;
      })
      .catch(() => { r.__artifactsHydrate = null; return false; });
    return r.__artifactsHydrate;
  }

  function buildSaved(sec, record, data) {
    const doc = sec.ownerDocument;
    sec.innerHTML = '';
    const loading = doc.createElement('div');
    loading.className = 'hint artifact-empty';
    loading.textContent = 'Loading artifacts…';
    sec.appendChild(loading);
    const pid = record && record.id;
    const st = (data && data.state) || {};
    const stateLike = { subAgents: st.subAgents, steps: st.steps, stepper: st.stepper };
    if (!pid) { mount(sec, [], {}, stateLike); return; }
    const seen = [];
    const loadPage = (offset) => fetch(`/api/runs/${encodeURIComponent(pid)}/artifacts${offset ? `?offset=${offset}` : ''}`)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
      .then((body) => {
        const failed = !body;
        if (failed && !offset) {
          sec.innerHTML = '';
          const err = doc.createElement('div');
          err.className = 'hint artifact-empty';
          err.textContent = 'Could not load this run\u2019s artifacts.';
          sec.appendChild(err);
          return;
        }
        const arts = body && Array.isArray(body.artifacts) ? body.artifacts : [];
        for (const a of arts) seen.push(a);
        mount(sec, seen, { pipelineId: pid }, stateLike);
        if (failed) {
          if (offset) {
            const retry = doc.createElement('button');
            retry.type = 'button';
            retry.className = 'hint artifact-truncated';
            retry.textContent = `Showing the first ${seen.length}. This run indexed more. Loading the next page failed; try again.`;
            retry.addEventListener('click', () => { retry.disabled = true; loadPage(offset); });
            sec.appendChild(retry);
          }
          return;
        }
        if (body && body.truncated) {
          const more = body.nextOffset != null;
          const note = doc.createElement(more ? 'button' : 'div');
          note.className = 'hint artifact-truncated';
          note.textContent = `Showing the first ${seen.length}. This run indexed more.`;
          if (more) {
            note.type = 'button';
            note.textContent += ' Load the next page.';
            note.addEventListener('click', () => { note.disabled = true; loadPage(body.nextOffset); });
          }
          sec.appendChild(note);
        }
      })
      .catch(() => { mount(sec, seen, { pipelineId: pid }, stateLike); })
      .then(() => {
        const at = doc.activeElement;
        if (!offset || (at && at !== doc.body) || !sec.isConnected) return;
        const next = sec.querySelector('.artifact-truncated:not(:disabled)') || sec.querySelector('.afb-folder, .afb-main');
        if (next) next.focus({ preventScroll: true });
      });
    loadPage(0);
  }

  return { buildLive, buildSaved };
}
