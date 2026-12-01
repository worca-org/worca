// ui/public/ship-group-dialog.mjs — one ship flow, slice 2: the Create PR dialog's Pull requests zone for a Shaper
// feature or a Run-after chain, or a user group (slice 3). One or N stacked, the suggestion under it; the title and the
// confirm follow the pick (createPrLabel). Pure DOM over the shared #shipit-modal; app.js opens, posts and closes it.
import { createPrLabel, FOLLOW_UPS_LABEL, followUpsRowText, followUpsOffText, PR_CREATED } from './ship-words.mjs';
import { FOLLOW_UPS_NOT_LISTED } from '../../src/shared/shape/follow-ups.mjs';
import { LEGACY_PER_RUN_REASON, openPrReason, needsNewPr, keptOpenNote } from '../../src/shared/shape/ship-ledger.mjs';

export const PER_RUN_NOTE = 'Each PR takes its own run summary';
export const ONE_FEATURE_NOTE = 'The PR takes every run\'s summary';
export const ONE_OFF_REASON = 'A run already has a PR';
// Slice 3: a user group's One waits on the server's combine check (GET /api/run-groups/:id/combine).
export const CHECKING_COMBINE = 'Checking whether the runs combine…';
export const ONE_RUN_GROUP = 'A group of one run ships as its own PR';
export const ONE_GROUP_NOTE = 'A new branch combines the runs\' branches';
export const ONE_LOOSE_REASON = 'A run does not start from the previous run\'s branch';

/** A member's own PR: open, and not an in-flight feature's slice draft (stacked marks those ready, One closes them). */
const ownsPr = (kind, pr) => !!(pr && pr.url && pr.state !== 'CLOSED' && !(kind === 'feature' && pr.draft));
/** Slice 5 (D10): whether a member already has the PR a stacked Ship keeps. A marked feature with the Shaper small runs
 *  flag (`oneOk`) asks the server loop's needsNewPr (a slice draft is kept and marked ready); otherwise ownsPr, as before. */
const keepsPr = (view, pr) => (view.smallRuns === true && view.oneOk === true ? !needsNewPr(pr) : ownsPr(view.kind, pr));

/**
 * view: { kind: 'feature'|'chain'|'user', suggested?: 'one'|'stacked'|null, members: [{ position, pr: { url, state?, draft? } | null,
 *   stacks? }] }: a chain member with `stacks: false` did not start from the previous run's branch, so One would ship
 *   only the last run's work.
 * check: a user group's combine check ({ oneOff, line }) or null while it has not answered (slice 3).
 * smallRuns: a marked feature (Feature D1): stacked is the pick. With `oneOk` (the Shaper small runs flag) One is on until
 *   a run owns a PR, then off naming the first one (openPrReason, the server's HAS_SLICE_PR words); without it One is off
 *   with the server's STACKED_ONLY reason. all: every run of the feature ([{ position, pr }]), carried ones included,
 *   since `members` along the real branches leaves those out; without it, `members` are read. With `oneOk`, `n` counts
 *   the members needsNewPr names (slice 5), so a slice draft counts as having its PR.
 * carried (slice 5): a marked feature's carried runs, [{ line, pr }] (ship.smallRuns.carried): the zone lists each line
 *   and keptOpenNote's words while Stacked is picked; slice 7: One's reason leaves out the number a carried line names.
 * → { n: members that still need a PR, oneOff: '' or why One is disabled, mode: the default pick }
 */
export function groupShipChoice({ kind, members, all = null, suggested = null, check = null, smallRuns = false, oneOk = false, carried = null }) {
  const owned = members.filter((m) => ownsPr(kind, m.pr));
  if (smallRuns === true) {
    const first = oneOk === true ? (all || members).find((m) => ownsPr(kind, m.pr)) : null;
    // Shaper slice 7 (D16): each PR is named once. A carried line that names this open PR already gives its number, so
    // One's reason takes openPrReason's numberless form.
    const named = !!first && (Array.isArray(carried) ? carried : []).some((c) => c && c.pr && c.pr.url && c.pr.url === first.pr.url
      && c.pr.state !== 'CLOSED' && c.pr.state !== 'MERGED');
    const oneOff = oneOk !== true ? LEGACY_PER_RUN_REASON
      : first ? openPrReason({ index: first.position, pr: named ? { state: first.pr.state } : first.pr }) : '';
    return { n: members.filter((m) => !keepsPr({ kind, smallRuns, oneOk }, m.pr)).length, oneOff, mode: 'stacked' };
  }
  const loose = kind === 'chain' && members.some((m, i) => i > 0 && m.stacks === false);
  const oneOff = owned.length ? ONE_OFF_REASON
    : loose ? ONE_LOOSE_REASON
    : kind !== 'user' ? ''
    : members.length < 2 ? ONE_RUN_GROUP
    : !check ? CHECKING_COMBINE : check.oneOff || '';
  const mode = oneOff || kind !== 'feature' || suggested === 'stacked' ? 'stacked' : 'one';
  return { n: members.length - owned.length, oneOff, mode };
}

/** The single-run and workspace openers call this first: no Pull requests zone, the description and Generate back. */
export function resetGroupShip(modal) {
  const q = (sel) => modal.querySelector(sel);
  modal.__groupShip = null;                            // Slice 3: a late combine check for the last open is dropped
  q('.shipit-prs').hidden = true;
  q('.shipit-desc').hidden = false;
  q('.shipit-generate').hidden = false;
  const note = q('.shipit-slice-note');
  note.textContent = '';
  note.hidden = true;
  paintCarried(modal, []);
  q('.shipit-follow-ups')?.remove();                   // Slice 17: no stale Follow-ups row on a later open
  // Slice 3: a user group's open put its title in the Title placeholder (app.js); give the input its own back.
  const t = q('.shipit-title-input');
  if (t && t.dataset.ph !== undefined) { t.placeholder = t.dataset.ph; delete t.dataset.ph; }
}

/** Slice 5 (D8): fill the zone's carried lines (one `small.hint` per server line) and the not-counted note, hidden; the
 *  caller's paint() shows them. → the two elements that hold any text. */
function paintCarried(modal, carried) {
  const box = modal.querySelector('.shipit-prs-carried');
  const kept = modal.querySelector('.shipit-prs-kept');
  if (!box || !kept) return [];
  const doc = modal.ownerDocument;
  box.replaceChildren(...carried.map((c) => { const l = doc.createElement('small'); l.className = 'hint'; l.textContent = c.line; return l; }));
  kept.textContent = keptOpenNote(carried);
  box.hidden = true;
  kept.hidden = true;
  return [box, kept];
}

/** Slice 17 (D10): the Follow-ups zone (a label and a sentence, no control) before After it opens, only with at least one
 *  follow-up (`count`, a positive integer). → the sentence element paint() words, or null. */
function paintFollowUps(modal, count) {
  modal.querySelector('.shipit-follow-ups')?.remove();
  if (!Number.isInteger(count) || count <= 0) return null;
  const doc = modal.ownerDocument;
  const zone = doc.createElement('section');
  zone.className = 'shipit-zone shipit-follow-ups';
  zone.setAttribute('aria-labelledby', 'shipit-follow-ups-label');
  const label = doc.createElement('span');
  label.className = 'shipit-zone-label';
  label.id = 'shipit-follow-ups-label';
  label.textContent = FOLLOW_UPS_LABEL;
  const sentence = doc.createElement('span');
  zone.append(label, sentence);
  const after = modal.querySelector('.shipit-after');
  after.parentNode.insertBefore(zone, after);
  return sentence;
}

/** Slice 17 (D23): the toast of a successful ship. A warning that a follow-up was not listed turns it into a warn toast
 *  naming them (drawn through textContent); any other warning keeps the "PR created" toast. */
export function shipNotice(out) {
  const missed = (Array.isArray(out?.warnings) ? out.warnings : []).filter((w) => typeof w === 'string' && w.includes(FOLLOW_UPS_NOT_LISTED));
  return missed.length ? { tone: 'warn', title: PR_CREATED, detail: missed.join('\n') } : { tone: 'ok', title: PR_CREATED };
}

/** Paint the zone and wire the radios; `setLabel(label)` sets the dialog's title and confirm (app.js setShipItLabel).
 *  → { mode, count, first, markCreated(k), checking(), setCheck(c) }: markCreated records that the server made the next
 *  k runs' PRs (a part-way ship, D21), so the dialog matches what a retry will do; setCheck takes a user group's combine
 *  check (slice 3), and checking() says whether one is still wanted. */
export function paintGroupShip(modal, view, { setLabel }) {
  const q = (sel) => modal.querySelector(sel);
  const user = view.kind === 'user';
  let check = null;
  let members = view.members.map((m) => ({ ...m }));
  let all = view.all ? view.all.map((m) => ({ ...m })) : null;
  let choice = groupShipChoice({ ...view, members, all, check });
  const one = q('.shipit-prs input[value="one"]');
  const stacked = q('.shipit-prs input[value="stacked"]');
  const why = q('.shipit-prs-one-why');
  const hint = q('.shipit-prs-hint');
  const paintChoice = () => {
    // One run left of several: One is disabled, and "1 stacked" would be a second name for the same single PR.
    // Slice 3: a user group of one run has nothing "more"; it reads "1 separate".
    const more = choice.n === 1 && !(user && view.members.length === 1);
    q('.shipit-prs-stacked-label').textContent = more ? '1 more' : `${choice.n} ${user ? 'separate' : 'stacked'}`;
    one.disabled = !!choice.oneOff;
    why.textContent = choice.oneOff;
    why.hidden = !choice.oneOff;
    // A feature's suggestion, or (slice 3) a user group's clean check line while One is on.
    const line = view.hint || (user && check && !choice.oneOff ? check.line || '' : '');
    hint.textContent = line;
    hint.hidden = !line;
  };
  paintChoice();
  (choice.mode === 'one' ? one : stacked).checked = true;
  q('.shipit-prs').hidden = false;
  q('.shipit-generate').hidden = true;                 // Generate drafts one run's description: never in a group
  const desc = q('.shipit-desc');
  const note = q('.shipit-slice-note');
  const carried = paintCarried(modal, Array.isArray(view.carried) ? view.carried : []);
  const followUps = paintFollowUps(modal, view.followUps);
  const mode = () => (one.checked ? 'one' : user ? 'separate' : 'stacked');
  const paint = () => {
    setLabel(createPrLabel(mode() === 'one' ? 1 : choice.n));
    // Slice 5 (D8): One ships every run in one PR, so the carried lines and the note show only while Stacked is picked.
    for (const el of carried) el.hidden = mode() === 'one' || !el.textContent;
    // A chain's or a user group's One is a single createRunPr the user words; a feature's builds its own body.
    const own = (view.kind === 'chain' || user) && mode() === 'one';
    desc.hidden = !own;
    note.textContent = mode() !== 'one' ? PER_RUN_NOTE : user ? ONE_GROUP_NOTE : own ? '' : ONE_FEATURE_NOTE;
    note.hidden = !note.textContent;
    // Slice 17 (D10): the Follow-ups sentence follows the pick: Stacked on a forge Ship cannot edit says it cannot list them.
    if (followUps) {
      followUps.textContent = mode() !== 'one' && view.followUpsStackedOff === true
        ? followUpsOffText(view.followUps) : followUpsRowText(view.followUps);
    }
    if (view.onMode) view.onMode(mode());
  };
  one.onchange = paint;          // properties, not listeners: each open replaces the last
  stacked.onchange = paint;
  paint();
  const recompute = () => {
    choice = groupShipChoice({ ...view, members, all, check });
    paintChoice();
    if (choice.oneOff) stacked.checked = true;
    paint();
  };
  const markCreated = (k) => {
    let left = k;
    members = members.map((m) => (left > 0 && !keepsPr(view, m.pr)
      ? (left--, { ...m, pr: { url: `created:${m.position}`, state: 'OPEN' } }) : m));
    // A feature's every-run list follows: a run whose PR was just made now owns one there too.
    if (all) {
      all = all.map((a) => {
        const m = members.find((x) => x.position === a.position);
        return m && ownsPr(view.kind, m.pr) && !ownsPr(view.kind, a.pr) ? { ...a, pr: m.pr } : a;
      });
    }
    recompute();
  };
  const ctl = { mode, count: () => (mode() === 'one' ? 1 : choice.n), first: () => (one.checked ? one : stacked), markCreated,
    checking: () => choice.oneOff === CHECKING_COMBINE,
    /** Slice 3: the server's combine check ({ oneOff, line }) for a user group; ignored once this open is over. */
    setCheck: (c) => { if (modal.__groupShip !== ctl) return; check = c || { oneOff: '', line: '' }; recompute(); } };
  modal.__groupShip = ctl;
  return ctl;
}
