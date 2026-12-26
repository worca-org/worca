// ui/public/run-page/away-answers.mjs — what Away mode did for a run: the "Answered for you" list on both run pages and in the group page,
// and the live page's Away mode pill.
import { fmtUsd, clockTime } from '../../../src/shared/format.mjs';
import { askShort, awayAnswerRows, awayAnswerCounts, checksFirst, decidedByText, awayAskCaption } from '../../../src/shared/away-mode/labels.mjs';
import { runCostBreakdown, floorText } from '../../../src/shared/cost/breakdown.mjs';
import { openQuestion } from '../../../src/shared/run-status.mjs';
import { describeRun } from '../../../src/shared/away-mode/describe.mjs';
import { safeJson } from '../http.mjs';
import { awayTotalText } from '../cost-breakdown.mjs';
import { fetchAwayMode } from '../settings/away-card.mjs';
import { RD_TERMINAL } from '../runs/step-model.mjs';
import { updateAwaySummary } from '../night-mode-form.mjs';

/** Merge decision records into r.nightDecisions, once each (a history fetch and a live frame may carry the same one). */
export function addNightDecisions(r, list) {
  const key = (d) => `${d.questionId}|${d.guardrail || ''}|${d.choice == null ? '' : d.choice}`;
  const cur = Array.isArray(r.nightDecisions) ? r.nightDecisions : [];
  const seen = new Set(cur.map(key));
  for (const d of list) { if (d && !seen.has(key(d))) { seen.add(key(d)); cur.push(d); } }
  r.nightDecisions = cur;
}

export function createAwayAnswers({ deps }) {
  const { repaintRunNeed, modelById, state, rdOpenRun, paintAwayMenuRow, paintNewRunAwayHint } = deps;

  /** The night decisions already stored for this run (history), merged with the live frames. */
  async function loadNightDecisions(r) {
    if (!r.pipelineId) return;
    try {
      const res = await fetch(`/api/night-decisions?pipelineId=${encodeURIComponent(r.pipelineId)}`);
      if (!res.ok) return;
      const data = await safeJson(res);
      if (!Array.isArray(data.decisions) || !data.decisions.length) return;
      addNightDecisions(r, data.decisions);
      if (deps.runDetailState && deps.runDetailState.runId === r.runId && deps.runDetailState.screen) paintNightDecisions(deps.runDetailState.screen, r);
    } catch { /* the list stays live-only */ }
  }

  /** Away mode's answers are the row's case 15 (run 07): a stored list that landed repaints the row. */
  function paintNightDecisions(screen, r) {
    repaintRunNeed(screen);
  }

  /** "Answered for you" into `sec` (run page and History run page): one group per ask, captioned with
   *  what kind of ask it was, when, and — when a review answered it — the model and what that review
   *  cost; one row per answer; a row with a reason opens it underneath. The heading adds what every
   *  Away mode review of the run cost, read from the steps (`steps[].auxCosts.away`). */
  function paintAwayAnswers(sec, decisions, steps = [], { criteria = false, at = clockTime } = {}) {
    if (!sec) return;
    const list = Array.isArray(decisions) ? decisions : [];
    sec.hidden = !list.length;
    const spent = awayTotalText(runCostBreakdown(steps), fmtUsd);
    // The run page repaints on every frame: rebuild only when the answers or the reviews' cost
    // changed, so an open reason, a hover and the keyboard focus survive.
    const sig = `${JSON.stringify(list)}|${spent}|${criteria}`;
    if (sec.__awaySig === sig) return;
    sec.__awaySig = sig;
    const counts = awayAnswerCounts(list);
    sec.querySelector('.rd-night-count').textContent = (counts.answers
      ? ` · ${counts.answers} answer${counts.answers === 1 ? '' : 's'}${counts.checks ? `, ${counts.checks} to check` : ''}` : '')
      + (spent ? ` · ${spent}` : '');
    const host = sec.querySelector('.rd-night-asks');
    const open = new Set([...host.querySelectorAll('.rd-na-row.open')].map((li) => li.dataset.key));
    const focused = document.activeElement && host.contains(document.activeElement) ? document.activeElement.closest('.rd-na-row') : null;
    const refocus = focused ? focused.dataset.key : null;
    host.replaceChildren();
    list.forEach((d, i) => {
      const group = document.createElement('div');
      group.className = 'rd-sgroup rd-na';
      const cap = document.createElement('div');
      cap.className = 'rd-slabel';
      // One review answers the whole ask, so its model and cost are the group's, never a row's.
      cap.textContent = [askShort(d, { criteria }), at(d.at), ...awayAskCaption(d, {
        fmtUsd, modelLabel: (id) => modelById(id)?.label || id, fmtFloor: (v) => floorText(v, fmtUsd),
      })].filter(Boolean).join(' · ');
      const ul = document.createElement('ul');
      ul.className = 'rd-slist rd-na-list';
      // The answers to check lead their ask; the key stays the row's own place, so an open row survives.
      const rows = awayAnswerRows(d).map((row, j) => ({ ...row, key: `${d.questionId || i}:${j}` }));
      checksFirst(rows).forEach((row) => {
        const key = row.key;
        const li = document.createElement('li');
        li.className = 'rd-na-row' + (row.check ? ' is-check' : '');
        li.dataset.key = key;
        const head = document.createElement(row.why ? 'button' : 'div');
        head.className = 'rd-srow rd-na-btn';
        const tx = document.createElement('span');
        tx.className = 'rd-srow-tx';
        if (row.q) {
          const q = document.createElement('small');
          q.className = 'rd-na-q';
          q.textContent = row.q;
          tx.appendChild(q);
        }
        const a = document.createElement('span');
        a.className = 'rd-na-a';
        a.textContent = row.a;
        tx.appendChild(a);
        if (row.by !== undefined) {
          // Only an answer the review gave names its model (awayAnswerRows); the catalog label when known.
          const by = document.createElement('small');
          by.className = 'rd-na-by';
          by.textContent = decidedByText(row.by ? (modelById(row.by)?.label || row.by) : null);
          tx.appendChild(by);
        }
        head.appendChild(tx);
        if (row.check) {
          const chip = document.createElement('span');
          chip.className = 'rd-na-check';
          chip.textContent = 'Check';
          chip.title = 'worca was not sure: please check this answer';
          head.appendChild(chip);
        }
        li.appendChild(head);
        if (row.why) {
          head.type = 'button';
          head.classList.add('chv');
          const why = document.createElement('p');
          why.className = 'rd-na-why';
          why.textContent = row.why;
          li.appendChild(why);
          const setOpen = (on) => { li.classList.toggle('open', on); head.setAttribute('aria-expanded', String(on)); why.hidden = !on; };
          setOpen(open.has(key));
          head.addEventListener('click', () => setOpen(!li.classList.contains('open')));
        }
        ul.appendChild(li);
      });
      group.append(cap, ul);
      host.appendChild(group);
    });
    if (refocus) {
      const back = [...host.querySelectorAll('.rd-na-row')].find((li) => li.dataset.key === refocus);
      const btn = back && back.querySelector('button.rd-na-btn');
      if (btn) btn.focus();
    }
  }

  // ---- Away mode on the run page and New run --------------------------------
  // state.awayMode: the user-level GET /api/away-mode body (Settings card, boot, settings-changed).
  // state.awayModeByDir: one body per run project, since a run's config includes its project's layer.
  state.awayModeByDir = {};
  const _awayLoading = {};
  const _awayMiss = new Set();   // dirs whose fetch failed: not retried on every 1 s tick; settings-changed clears it

  /** The Away mode body for a run's project (null dir = the user-level body). Never rejects. */
  function awayModeFor(dir) {
    if (!dir) return Promise.resolve(state.awayMode || null);
    if (state.awayModeByDir[dir]) return Promise.resolve(state.awayModeByDir[dir]);
    if (_awayMiss.has(dir)) return Promise.resolve(null);
    return (_awayLoading[dir] ||= fetchAwayMode(dir).then((d) => {
      delete _awayLoading[dir];
      if (d) state.awayModeByDir[dir] = d; else _awayMiss.add(dir);
      return d;
    }));
  }

  /** The body already in hand for this run, or null. */
  const awayBodyFor = (r) => (r.projectDir ? state.awayModeByDir[r.projectDir] : state.awayMode) || null;

  /** The run page's Away mode pill. Cheap: pure text from describeRun; the fetch happens once per project. */
  function paintRdAwayPill(screen, r) {
    const pill = screen && screen.querySelector('.rd-night-pill');
    if (!pill) return;
    const d0 = awayBodyFor(r);
    if (!d0) {
      pill.textContent = '';
      // Why: Paint again only with a body in hand: a failed read would repaint without end and freeze the tab.
      if (r.projectDir) void awayModeFor(r.projectDir).then(() => { if (awayBodyFor(r)) paintRdAwayPill(screen, r); });
      else if (!_awayLoading['']) _awayLoading[''] = fetchAwayMode().then((d) => { if (d && !state.awayMode) state.awayMode = d; });   // once; the 1 s tick repaints
      return;
    }
    // Per-person Away mode (B4): a run follows its owner's switch. Someone else's run shows theirs, read-only.
    const owner = d0.perPerson && r.night && r.night.owner;
    const other = owner && owner !== String(d0.perPerson).toLowerCase();
    const toggle = other ? (r.night.ownerToggle ?? d0.instanceToggle ?? d0.toggle) : d0.toggle;
    const hereSince = other ? (r.night.ownerToggle ? r.night.ownerHereSince : d0.instanceHereSince) ?? null : d0.hereSince ?? null;
    const d = describeRun({ config: d0.config, toggle, hereSince, now: Date.now(),
      run: { ...(r.night || {}), waiting: !!openQuestion(r), done: RD_TERMINAL.includes(r.status) } });
    pill.textContent = d.pill; pill.title = other ? `Follows ${owner}'s Away mode. ${d.reason}` : d.reason; pill.dataset.state = d.state;
  }

  /** settings-changed: refresh the user-level body and every cached project body, keeping the old ones until the new land. */
  let _awayRefreshSeq = 0;

  async function refreshAwayBodies() {
    _awayMiss.clear();
    const seq = ++_awayRefreshSeq;
    const d = await fetchAwayMode();
    // Why: A late answer to an older refresh would bring the old Away mode state back.
    if (seq !== _awayRefreshSeq) return;                    // a newer refresh (a later settings-changed) wins
    if (d) {
      state.awayMode = d;
      // An open project tab: the status is global, so its summary follows (unsaved edits survive).
      for (const host of document.querySelectorAll('.pd-night-form')) { if (host.querySelector('.away-summary')) updateAwaySummary(host, { toggle: d.toggle, hereSince: d.hereSince ?? null, now: Date.now() }); }
    }
    deps._awayRowRead = true;
    paintNewRunAwayHint(); paintAwayMenuRow();
    await Promise.all(Object.keys(state.awayModeByDir).map(async (dir) => { const x = await fetchAwayMode(dir); if (x) state.awayModeByDir[dir] = x; }));
    const open = rdOpenRun();
    if (open && deps.runDetailState.screen) paintRdAwayPill(deps.runDetailState.screen, open);
  }

  return { loadNightDecisions, paintNightDecisions, paintAwayAnswers, paintRdAwayPill, refreshAwayBodies };
}
