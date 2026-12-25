// ui/public/run-page/pr-status.mjs — a run's pull request on both run pages: reading its state, the row that shows it, and the two flows
// it offers (watch it, resolve its conflicts).
import { failedTitle, failureText, lostAnswer } from '../action-errors.mjs';
import { safeJson } from '../http.mjs';
import { WATCH_HELP, HD_PR_WATCH_ACTIVE, hdPrWatchLabel } from '../run-head.mjs';
import { h } from '../dom.mjs';
import { setRunButton } from '../icons.mjs';
import { prChip } from '../runs-list.mjs';
import { HD_PR_WATCH_TIP, hdPrWatchTone, prWatchSwitchFace } from '../history/detail-pr.mjs';
import { RD_TERMINAL } from '../runs/step-model.mjs';

const resolveErrorText = (err) => (lostAnswer(err) ? `The fix run may have started. ${failureText(err)}` : err.message);

// The open PR's own state under its button (.rd-pr-status): its checks (passed, running,
// failed), a merge conflict, and the Watch PR toggle, whose words show only while a watch is
// doing something (fixing, or waiting for a person). GitHub PRs only (GET /api/pr/checks).
// One answer per run is cached so the glance's frequent repaints never refetch; a cached answer
// older than PR_STATUS_STALE_MS is re-read on the next paint, and running checks poll.
export const PR_STATUS_STALE_MS = 15000;

const PR_STATUS_POLL_MS = 20000;

export const prStatusKey = (scope) => `${scope.projectKey || ''}\u0000${scope.id}\u0000${scope.memberKey || ''}`;

export const prScopeBody = (scope) => ({ id: scope.id, projectKey: scope.projectKey, ...(scope.memberKey ? { memberKey: scope.memberKey } : {}) });

/** loadRdPrStatus's answer → the cached shape (plus the PR's base branch, and `failed` when the read gave no answer at
 *  all, which the ▾ menu words as Watch unavailable). */
function prStatusFrom(c) {
  const w = c?.watch;
  return { at: Date.now(), failed: !c, checks: c?.checks || null, mergeable: c?.mergeable || 'UNKNOWN', base: c?.base || null,
    status: c?.status && typeof c.status.label === 'string' ? c.status : null,
    watch: w && typeof w.watching === 'boolean' ? w : null };
}

const PR_STATUS_ICONS = {
  'is-ok': '<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16 10"/>',
  'is-run': '<path d="M12 3a9 9 0 1 0 9 9"/>',
  'is-bad': '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/>',
  'is-wait': '<circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3 2"/>',
  none: '<circle cx="12" cy="12" r="9"/>',
};

// QA 3: labels that restate a PR state the chip already words its own way (the chip is the one reading).
const PR_STATE_LABELS = new Set(['Draft', 'Merge conflicts', 'Changes requested']);

export function createPrStatus({ deps }) {
  const { runs, historyDetail, hdCurrentRecord, paintHdHead, paintRdHead } = deps;

  /** The Watch item (D9): today's .rd-prs-watch POST and failure text; the menu stays open. */
  async function togglePrWatch(btn, scope, feed) {
    const k = prStatusKey(scope);
    const was = btn.getAttribute('aria-checked') === 'true';
    const help = btn.querySelector('small');
    btn.setAttribute('aria-disabled', 'true');
    try {
      const r = await fetch('/api/pr/watch', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...prScopeBody(scope), watch: !was }) });
      const nextWatch = await safeJson(r);
      if (!r.ok || !nextWatch) throw new Error(nextWatch?.error || `HTTP ${r.status}`);
      btn.setAttribute('aria-checked', String(!!nextWatch.watching));
      btn.removeAttribute('title');
      if (help) help.textContent = WATCH_HELP;
      const next = { ...(prStatusCache.get(k) || { at: Date.now() }), watch: nextWatch };
      prStatusCache.set(k, next);
      if (feed && feed.dataset.key === k) renderPrHost(feed, scope, next);
    } catch (err) {
      btn.title = `${failedTitle(err, 'Could not change Watch', 'Watch may not have changed')}: ${failureText(err)}`;
      if (help) help.textContent = btn.title;
    } finally {
      btn.removeAttribute('aria-disabled');
    }
  }

  /** Fix conflicts (D11): today's Resolve call, POST /api/pr/resolve, its answer or error into the PR status cache. */
  async function resolvePrFlow(btn, scope, feed) {
    if (btn) btn.disabled = true;
    const k = prStatusKey(scope);
    let patch;
    try {
      const r = await fetch('/api/pr/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(prScopeBody(scope)) });
      const out = await safeJson(r);
      if (!r.ok || !out) throw Object.assign(new Error(out?.error || `HTTP ${r.status}`), { watch: out?.watch });
      patch = { watch: out, resolveError: null };
    } catch (err) {
      patch = { resolveError: resolveErrorText(err), ...(err.watch && typeof err.watch.watching === 'boolean' ? { watch: err.watch } : {}) };
    }
    const next = { ...(prStatusCache.get(k) || { at: Date.now() }), ...patch };
    prStatusCache.set(k, next);
    if (btn && btn.isConnected) btn.disabled = false;
    if (feed && feed.dataset.key === k) renderPrHost(feed, scope, next);
  }

  const prStatusCache = new Map();

  function paintRdPrStatus(host, scope) {
    if (!host) return;
    if (!scope) { host.hidden = true; host.dataset.key = ''; host._prScope = null; clearTimeout(host._prTimer); return; }
    host._prScope = scope;                           // QA 3: refreshRdPrStatus redraws with this scope's chip
    const key = prStatusKey(scope);
    // Run 3 (D11): a merged or closed PR is its chip alone — no checks to read, nothing to watch. Its key is the open
    // PR's, so an open PR's poll stops here too.
    if (scope.checks === false) {
      clearTimeout(host._prTimer);
      if (host.dataset.key !== key) { host.dataset.key = key; host.dataset.sig = ''; }
      renderPrHost(host, scope, {});
      return;
    }
    const cached = prStatusCache.get(key);
    if (host.dataset.key !== key) { host.dataset.key = key; host.dataset.sig = ''; host.hidden = true; clearTimeout(host._prTimer); }
    if (cached) renderPrHost(host, scope, cached);
    if (!host._prLoading && (!cached || Date.now() - cached.at > PR_STATUS_STALE_MS)) void loadRdPrStatus(host, scope);
  }

  // One GET per PR in flight: the run page card and the Overview row can show the same PR at once.
  const prStatusReads = new Map();

  function readPrStatus(key, q) {
    if (!prStatusReads.has(key)) {
      const p = fetch(`/api/pr/checks?${q}`).then((r) => (r.ok ? safeJson(r) : null)).catch(() => null)
        .finally(() => prStatusReads.delete(key));
      prStatusReads.set(key, p);
    }
    return prStatusReads.get(key);
  }

  async function loadRdPrStatus(host, scope) {
    const key = prStatusKey(scope);
    const q = new URLSearchParams({ projectKey: '', ...prScopeBody(scope) });
    clearTimeout(host._prTimer);
    host._prLoading = true;
    host._prAgain = false;
    let c;
    try { c = await readPrStatus(key, q); }
    finally { host._prLoading = false; }
    if (host._prScope?.checks === false) return;     // the PR merged or closed meanwhile: its chip alone (D11)
    // A change announced while this read was in flight: read once more, the answer may predate it.
    if (host._prAgain && host.dataset.key === key) { void loadRdPrStatus(host, host._prScope || scope); return; }
    const next = prStatusFrom(c);
    prStatusCache.set(key, next);
    if (host.dataset.key !== key) return;            // the slot moved to another run meanwhile
    renderPrHost(host, scope, next);
    if (next.checks?.state === 'pending') {
      host._prTimer = setTimeout(() => {
        // The card's .rd-pr-feed is hidden (no offsetParent of its own): it polls while its card head shows. A bare head (no
        // button of the branch's own: the PR control is the header group's since run page restyle 10) does not show.
        if (host.dataset.key === key && host.isConnected && (host._prRender ? host.parentElement && host.parentElement.offsetParent : host.offsetParent)) void loadRdPrStatus(host, scope);
      }, PR_STATUS_POLL_MS);
    }
  }

  /** Slice 3 (D10): the glance's hidden .rd-pr-feed is a paintRdPrStatus host whose answers repaint the card head and
   *  route (feed._prRender) instead of drawing a PR bar. Every other host draws its status line as before. */
  function renderPrHost(host, scope, s) {
    if (!host._prRender) { renderRdPrStatus(host, scope, s); return; }
    const sig = JSON.stringify([s.checks, s.status, s.watch, s.resolveError]);
    if (host.dataset.sig === sig) return;
    host.dataset.sig = sig;
    if (!host._prPainting) host._prRender();
  }

  /** The card's PR read: the cached GET /api/pr/checks answer for `scope` (loading it when missing or stale), or null. */
  function headPrStatus(screen, scope, repaint) {
    const feed = screen.querySelector('.rd-pr-feed');
    if (!feed) return null;
    feed._prRender = repaint;
    feed._prPainting = true;                          // a cached answer paints with this call, not through a second repaint
    try { paintRdPrStatus(feed, scope); } finally { feed._prPainting = false; }
    return scope ? prStatusCache.get(prStatusKey(scope)) || null : null;
  }

  /** A PR status with no host (the ▾ menu, workspace members): the fresh cached answer, else one shared GET. Never
   *  throws: a failed read resolves to the stale answer or null. */
  async function ensurePrStatus(scope) {
    const k = prStatusKey(scope);
    const hit = prStatusCache.get(k);
    if (hit && Date.now() - hit.at <= PR_STATUS_STALE_MS) return hit;
    const c = await readPrStatus(k, new URLSearchParams({ projectKey: '', ...prScopeBody(scope) }));
    if (!c) {
      // A failed read is cached too (as loadRdPrStatus does), so the next paint does not ask again at once: a stale
      // answer keeps its facts with a fresh time, none becomes the `failed` mark.
      prStatusCache.set(k, hit ? { ...hit, at: Date.now() } : prStatusFrom(null));
      return hit || null;
    }
    const next = prStatusFrom(c);
    prStatusCache.set(k, next);
    return next;
  }

  function renderRdPrStatus(host, scope, s) {
    // Read at paint time (after the fetch): a pr-watch-changed frame mutates the row after it asks for this repaint.
    const chip = scope && scope.chipOf ? scope.chipOf() : null;
    const sig = JSON.stringify([s.checks, s.status, s.watch, s.resolveError, chip && [chip.id, chip.word, chip.icon]]);
    if (host.dataset.sig === sig) return;
    host.dataset.sig = sig;
    const span = (cls, text) => h(document, 'span', cls, text);
    const c = s.checks;
    const wst = s.watch;
    // The headline: GitHub's merge verdict (GET /api/pr/checks `status`: Ready to merge, Merge
    // conflicts, Review required, the checks…), its checks line when the verdict is about something
    // else, then what the watch is doing.
    const v = s.status;
    const [tone, text] = v && v.label ? [v.tone === 'none' ? 'none' : `is-${v.tone}`, v.label]
      : c ? ['none', 'No checks'] : [null, ''];
    const notes = [];
    // With the run model's chip as the lead, GitHub's verdict is a note only when it says something the chip does not.
    if (chip && v && v.label && !PR_STATE_LABELS.has(v.label) && v.label !== chip.word) notes.push(span('rd-prs-detail', v.label));
    if (v && v.label && v.detail) notes.push(span('rd-prs-detail', v.detail));
    if (wst) {
      const doing = hdPrWatchLabel(wst);
      if (doing) notes.push(span(hdPrWatchTone(wst) === 'bad' ? 'is-bad' : 'is-run', doing));
      // The fix run the watch started: its live page while it runs here, else its saved run.
      if (HD_PR_WATCH_ACTIVE.has(wst.status) && wst.activePipelineId) {
        const pid = wst.activePipelineId;
        const a = document.createElement('a');
        a.className = 'rd-prs-link';
        a.href = `#history/${scope.projectKey}/${pid}`;
        a.textContent = 'View fix run';
        a.addEventListener('click', (e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          const live = [...runs.values()].find((x) => x.pipelineId === pid && !RD_TERMINAL.includes(x.status));
          if (live) { e.preventDefault(); location.hash = `running/${live.runId}`; }
        });
        notes.push(a);
      }
      // Resolve: GitHub reports conflicts and no watch will fix them on its own (off, or waiting for a
      // person). One fix run merges the base into the PR branch and pushes (POST /api/pr/resolve).
      if (v?.tone === 'bad' && v.label === 'Merge conflicts' && !HD_PR_WATCH_ACTIVE.has(wst.status)
        && (!wst.watching || wst.status === 'needs-person')) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'rd-prs-link';
        setRunButton(b, 'Resolve');
        b.title = 'Merge the base branch into this pull request in a fix run, then push';
        b.addEventListener('click', async () => {
          b.disabled = true;
          const k = prStatusKey(scope);
          let patch;
          try {
            const r = await fetch('/api/pr/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(prScopeBody(scope)) });
            const out = await safeJson(r);
            if (!r.ok || !out) throw Object.assign(new Error(out?.error || `HTTP ${r.status}`), { watch: out?.watch });
            patch = { watch: out, resolveError: null };
          } catch (err) {
            patch = { resolveError: resolveErrorText(err), ...(err.watch && typeof err.watch.watching === 'boolean' ? { watch: err.watch } : {}) };
          }
          const next = { ...(prStatusCache.get(k) || s), ...patch };
          prStatusCache.set(k, next);
          if (host.dataset.key === k) renderPrHost(host, scope, next);
        });
        notes.push(b);
        if (s.resolveError) notes.push(span('is-bad', s.resolveError));
      }
    }
    const parts = [];
    if (chip || tone) {
      // Always two lines: the lead (the chip, or icon + headline), then the notes, separated only between each other.
      const lead = document.createElement('span');
      lead.className = 'rd-prs-lead';
      if (chip) {
        lead.append(prChip(document, chip, { link: true, number: true }));   // run 3 (D11): icon, "PR #821", word
      } else {
        lead.innerHTML = `<svg class="rd-prs-ico ${tone}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PR_STATUS_ICONS[tone]}</svg>`;
        lead.appendChild(span('rd-prs-text', text));
      }
      const sum = document.createElement('span');
      sum.className = 'rd-prs-sum';
      sum.append(lead);
      if (notes.length) {
        const line = document.createElement('span');
        line.className = 'rd-prs-notes';
        notes.forEach((n, i) => { if (i) line.append(span('rd-prs-sep', '·')); line.append(n); });
        sum.append(line);
      }
      parts.push(sum);
    }
    if (wst) {
      const row = document.createElement('label');
      row.className = 'rd-prs-watch';
      row.dataset.minLevel = 'advanced';
      row.title = HD_PR_WATCH_TIP;
      const [word, sw] = prWatchSwitchFace(!!wst.watching);
      sw.removeAttribute('aria-hidden');
      sw.setAttribute('role', 'switch');
      sw.setAttribute('aria-checked', String(!!wst.watching));
      sw.setAttribute('aria-label', 'Watch this PR');
      sw.tabIndex = 0;
      row.append(word, sw);
      const toggle = async () => {
        if (sw.classList.contains('disabled')) return;
        sw.classList.add('disabled');
        try {
          const r = await fetch('/api/pr/watch', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...prScopeBody(scope), watch: !wst.watching }) });
          const nextWatch = await safeJson(r);
          if (!r.ok || !nextWatch) throw new Error(nextWatch?.error || `HTTP ${r.status}`);
          const next = { ...(prStatusCache.get(prStatusKey(scope)) || s), watch: nextWatch };
          prStatusCache.set(prStatusKey(scope), next);
          if (host.dataset.key === prStatusKey(scope)) renderPrHost(host, scope, next);
        } catch (err) {
          sw.classList.remove('disabled');
          row.title = `${failedTitle(err, 'Could not change Watch', 'Watch may not have changed')}: ${failureText(err)}`;
        }
      };
      row.addEventListener('click', (e) => { e.preventDefault(); void toggle(); });
      sw.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); void toggle(); } });
      parts.push(row);
    }
    host.replaceChildren(...parts);
    host.hidden = !chip && !tone && !wst;            // a chip alone still shows the box
  }

  /** pr-watch-changed: re-read every status line showing that PR (a watch toggled elsewhere, a fix run). */
  function refreshRdPrStatus(projectKey, id, memberKey = '') {
    const scope = { projectKey, id, ...(memberKey ? { memberKey } : {}) };
    const key = prStatusKey(scope);
    // Run 07 (review M1): the last answer stays, marked stale, until the new one lands. Every paint meanwhile (the head,
    // its route, the row that needs you and the page model alike) reads the facts it showed: with no status the PR's base
    // read as the source branch, the head took back Fix in terminal and the row was rebuilt under a Fix conflicts in
    // flight. The stale time makes every reader (ensurePrStatus, paintRdPrStatus) ask again.
    const last = prStatusCache.get(key);
    if (last) prStatusCache.set(key, { ...last, at: 0 });
    for (const host of document.querySelectorAll('.rd-pr-status, .rd-pr-feed')) {
      if (host.dataset.key !== key || host._prScope?.checks === false) continue;   // a merged or closed PR reads nothing (D11)
      // QA 3: the painted scope (its chipOf re-reads the model at paint time).
      const sc = host._prScope && prStatusKey(host._prScope) === key ? host._prScope : scope;
      if (host._prLoading) host._prAgain = true;
      else void loadRdPrStatus(host, sc);
    }
    // A workspace member's status has no host of its own: the open run page's head reads it (ensurePrStatus from
    // headFactsOf), so repaint that head and it reads the stale entry again.
    if (!memberKey) return;
    const hd = historyDetail.histDetailState;
    if (hd && hd.screen && hd.screen.isConnected && hd.data && hd.record && hd.record.id === id) paintHdHead(hd.screen, hdCurrentRecord(hd.record), hd.data);
    const rd = deps.runDetailState && deps.runDetailState.screen && deps.runDetailState.screen.isConnected ? runs.get(deps.runDetailState.runId) : null;
    if (rd && rd.pipelineId === id) paintRdHead(deps.runDetailState.screen, rd);
  }

  return { togglePrWatch, resolvePrFlow, prStatusCache, headPrStatus, ensurePrStatus, refreshRdPrStatus };
}
