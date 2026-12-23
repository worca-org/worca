// ui/public/run-page/artifacts-tab.mjs — the Artifacts tab of a run page: the folder browser (../artifacts/browser.mjs)
// with a folder per step in the Agents tab's order, "Cycle N" subfolders for a step that ran more than once, a closed
// folder for a burst of one kind, the unattributed "Run" folder last, and a header search. One browser per section, built
// on first paint and updated in place, so open folders, the search, scroll and focus survive every live frame. A row
// opens the popup viewer with the tab's files as its ←/→ list. The live page paints the run's own list, seeded once from
// the server; the saved page reads the attributed list page by page.
import { createArtifactBrowser } from '../artifacts/browser.mjs';
import { CYCLE_KEY_SEP, nodeLabelLookup, subsGroupsForRender } from './agent-groups.mjs';

// 5 pages x the route's 200-row cap = 1,000 rows. A ceiling, not a target: it
// exists so a pathological run cannot turn one tab activation into an unbounded
// request loop. Deliberately LOW — the route sizes every row with a synchronous
// statSync and caps each request at 200 precisely to bound that, so a pager that
// follows 25 cursors back-to-back defeats the cap it is paging under (5,000
// blocking stats, on a server concurrently streaming a live run). Beyond a
// thousand rows the tab collapses bursts anyway, and the notice says the list is
// short.
const MAX_HYDRATE_PAGES = 5;

// nodeId half of a `nodeId|executionId`/`nodeId|cycle` group key.
function nodeIdOf(key) {
  const i = String(key).indexOf(CYCLE_KEY_SEP);
  return i >= 0 ? String(key).slice(0, i) : String(key);
}

/** Node ids in the run's step order (the Agents tab's group order). */
function stepOrder(stateLike = {}) {
  const out = [];
  for (const k of Object.keys(subsGroupsForRender(stateLike.subAgents, stateLike.steps, stateLike.stepper))) {
    const nid = nodeIdOf(k);
    if (!out.includes(nid)) out.push(nid);
  }
  return out;
}

/**
 * @param {{ openArtifact: Function, downloadArtifact: Function, isDisplayable: Function, relOf: Function, closestIndex: Function }} deps
 *   what the page does with a row, and how it reads one.
 */
export function createArtifactsTab({ openArtifact, downloadArtifact, isDisplayable, relOf, closestIndex }) {
  /** Paint `artifacts` into the section's browser — built here on first use, or again after something cleared the
   *  section. `ctx` names the run for the viewer and the downloads; `stateLike` ({subAgents, steps, stepper}) is read
   *  at render time. Whatever the caller appended around the browser on its last paint (a truncation notice) goes. */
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

  // Running-detail Artifacts tab: live r.artifacts, painted on every frame (like Overview/Agents) so newly-attributed
  // artifacts appear as they land — into the same browser, which keeps what the reader opened.
  function buildLive(sec, ctx) {
    const paint = (c) => {
      const r = c.run;
      mount(sec, r.artifacts, { run: r, runId: r.id },
        { subAgents: r.subAgents, steps: r.steps, stepper: r.stepper }, { emptyText: 'No artifacts yet' });
      // Seeding is attempted from the REPAINT, not once at build: the section is
      // built a single time, so a hydration that failed at that moment (a server
      // hiccup) would never be retried and a reloaded run would read "No artifacts
      // yet" for the life of the page. hydrate no-ops once it has
      // succeeded and while a request is in flight, so this settles into nothing;
      // a persistent failure costs one cheap GET per state frame.
      hydrate(r).then((added) => { if (added) paint(c); });
      // Seeding stops at a page ceiling. Rows are oldest-first, so what is missing
      // is the NEWEST — say so rather than letting a capped list read as the run.
      if (r.__artifactsCapped) {
        const note = sec.ownerDocument.createElement('div');
        note.className = 'hint artifact-truncated';
        // No count. The flag is never cleared and this list KEEPS GROWING as live
        // `artifact` events append to it, so "the first N" drifted past the number
        // actually fetched and eventually claimed a first-N larger than any page
        // boundary. What is true either way is that seeding stopped short.
        note.textContent = 'This run indexed more artifacts than could be loaded here.';
        sec.appendChild(note);
      }
    };
    paint(ctx);
    sec.__update = paint;
  }

  // `r.artifacts` is built ONLY from live WS `artifact` events, and the state
  // snapshot carries none — so reloading the browser mid-run left the Artifacts
  // tab reading "(no artifacts recorded)" and the badge gone, while the server had
  // the full attributed list all along.
  // Seed from the same route History uses, skipping anything a live event already
  // delivered (a rewritten file is re-indexed, so the same rel can arrive twice).
  function hydrate(r) {
    // The PIPELINE id specifically, never the launcher UUID `r.id` falls back to.
    // Early in a run pipelineId is unset, the route 404s on the UUID, and the
    // failure path clears the memo so the next state frame tries again — one dead
    // GET per state event, from a tab that is visible from the very first frame.
    // No pipeline row yet means nothing to seed; the state event that creates one
    // also sets this, and `paint` runs on that same frame.
    const pid = r && r.pipelineId;
    if (!pid) return Promise.resolve(false);
    // ONE shared promise, handed to every caller. The Artifacts tab paints again
    // while a walk is still out, and a plain "already started" guard would make
    // that later paint resolve false and skip its repaint, leaving the empty state.
    // A failure clears the slot so the next repaint retries: marking the run
    // hydrated up front let one server hiccup disable seeding for the life of the
    // page, which is the failure this exists to prevent.
    if (r.__artifactsHydrate) return r.__artifactsHydrate;
    // Where a previous walk stopped. An incomplete walk stays retryable, and this
    // pane repaints per state frame — restarting at 0 each time re-read the whole
    // prefix (200 rows, 200 server-side statSyncs) on every frame, where the design
    // here budgets ONE cheap GET for a persistent failure. The rows already merged
    // are already in r.artifacts, so resuming costs exactly the page that failed.
    const resumeFrom = Number.isSafeInteger(r.__artifactsHydrateFrom) ? r.__artifactsHydrateFrom : 0;
    // FOLLOW THE CURSOR. The route caps at 200 and rows are oldest-first, so what a
    // truncated page omits is the NEWEST — on a deck run, deck.pdf, the standalone
    // and the closing review. Reading only `artifacts` seeded the 200 oldest and
    // dropped the deliverables silently, on the live tab, which is the one actually
    // being watched while a run produces them. Bounded so a pathological run cannot
    // spin the tab; History's own pager shows the same cap the same way.
    const base = `/api/runs/${encodeURIComponent(pid)}/artifacts`;
    const readPage = (offset, acc, depth) => fetch(offset ? `${base}?offset=${offset}` : base)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)                       // a THROWN failure is the same "could not load"
      .then((body) => {
        // A LATER page failing must not discard the pages already in hand. Returning
        // null from here propagated as the value of the whole recursive chain, so a
        // run whose first 200 rows had arrived rendered "(no artifacts recorded)"
        // because page 2 hit a transient error. Only a first-page failure is a total
        // failure; anything after it seeds what arrived and stays RETRYABLE, since
        // the merge below is idempotent (it dedupes by closest match).
        if (!body) {
          r.__artifactsHydrateFrom = offset;                 // pick up here next time
          return { rows: offset === resumeFrom && !acc.length ? null : acc, complete: false };
        }
        for (const a of (Array.isArray(body.artifacts) ? body.artifacts : [])) acc.push(a);
        if (body.truncated && body.nextOffset != null) {
          if (depth + 1 < MAX_HYDRATE_PAGES) return readPage(body.nextOffset, acc, depth + 1);
          // Stopping AT the ceiling is not finishing — but it is not a failure to
          // retry either. Marking it incomplete would re-walk all 25 pages on every
          // repaint, and this pane repaints per state frame: the design here budgets
          // ONE cheap GET per frame for a failure, not 25. So memoise it and RECORD
          // the cap, and let the tab say the list is short the way History does.
          r.__artifactsCapped = true;
          r.__artifactsHydrateFrom = body.nextOffset;
          return { rows: acc, complete: true };
        }
        return { rows: acc, complete: true };
      });
    r.__artifactsHydrate = readPage(resumeFrom, [], 0)
      .then(({ rows, complete }) => {
        if (!rows) { r.__artifactsHydrate = null; return false; }
        // Settled: every caller ALREADY holding this promise still learns whether
        // rows arrived (so each pane repaints once), while every later call gets
        // false. Without this the repaint each caller performs asks again, gets
        // the same `true` back, and repaints forever. An INCOMPLETE walk is left
        // unmemoised instead, so a later repaint picks up the pages that failed.
        r.__artifactsHydrate = complete ? Promise.resolve(false) : null;
        if (!rows.length) return false;
        if (!Array.isArray(r.artifacts)) r.artifacts = [];
        // Each live row (absolute path) names exactly ONE server row (relative): its
        // closest match. Asking the question the other way — "does any live path end
        // with this row's rel?" — let a live `<run>/deck/index.html` claim the root
        // `index.html` row as delivered too, so a real file was never seeded.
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

  // History Artifacts tab: fetch the ATTRIBUTED list (GET /api/runs/:id/artifacts,
  // resolved by pipeline id alone) — the saved detail payload's `artifacts` carries
  // no step attribution — then render the same grouped view.
  // Fire-and-forget: a failed fetch says so in the tab, and a later page keeps a control to try again.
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
    // Accumulated across pages: mount hands the browser the whole array
    // (and drops what was appended after it, which is what removes the control below),
    // so a page is appended here and the whole set re-grouped.
    const seen = [];
    const loadPage = (offset) => fetch(`/api/runs/${encodeURIComponent(pid)}/artifacts${offset ? `?offset=${offset}` : ''}`)
      .then((res) => (res.ok ? res.json() : null))
      // A THROWN failure — the server restarting, the browser offline, res.json()
      // on a malformed body — is the same "could not load" as a non-ok response.
      // It used to fall through to the trailing .catch, which re-rendered with no
      // notice at all: an empty run on page 0, and on a later page the rows WITHOUT
      // the truncation notice, so a partial list read as the whole run.
      .catch(() => null)
      .then((body) => {
        // A failed page is NOT "no more rows". Re-render what we have and put the
        // notice back with the SAME cursor, so the list keeps declaring itself
        // partial and the reader can try again — dropping the notice here made a
        // partial list read as the whole run, the one thing it exists to prevent.
        const failed = !body;
        // An outright failure on the FIRST page is not "this run has no artifacts".
        // Rendering the empty state first put both on screen at once, which reads as
        // the run being empty with a footnote.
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
        // The route caps the row set; say so rather than letting a partial list read
        // as the whole run (a three-deck presentation run goes past the cap). Rows
        // are oldest-first, so the rows past the cut are the NEWEST — the
        // deliverables — which is why this has to be reachable and not just stated.
        if (body && body.truncated) {
          // Saying so is the floor and does not depend on a cursor: a response that
          // reports truncation without one (an older server, a proxy dropping the
          // field) must still not read as the whole run. The cursor only decides
          // whether the notice is also a control.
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
      // A later page is only asked for by its control, which this repaint removed (disabling it had already dropped the
      // focus): the focus goes on to the next page's control, else the list — never <body>, where Tab starts over.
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
