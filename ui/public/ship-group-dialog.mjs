import { createPrLabel, PR_CREATED } from '../../src/shared/ship-words.mjs';

export const PER_RUN_NOTE = 'Each PR takes its own run summary';
export const ONE_OFF_REASON = 'A run already has a PR';
export const CHECKING_COMBINE = 'Checking whether the runs combine…';
export const ONE_RUN_GROUP = 'A group of one run ships as its own PR';
export const ONE_GROUP_NOTE = 'A new branch combines the runs\' branches';
export const ONE_LOOSE_REASON = 'A run does not start from the previous run\'s branch';

const ownsPr = (pr) => !!(pr && pr.url && pr.state !== 'CLOSED');

export function groupShipChoice({ kind, members, check = null, suggested = null }) {
  const owned = members.filter((m) => ownsPr(m.pr));
  const loose = kind === 'chain' && members.some((m, i) => i > 0 && m.stacks === false);
  const oneOff = owned.length ? ONE_OFF_REASON
    : loose ? ONE_LOOSE_REASON
    : kind !== 'user' ? ''
    : members.length < 2 ? ONE_RUN_GROUP
    : !check ? CHECKING_COMBINE : check.oneOff || '';
  return { n: members.length - owned.length, oneOff, mode: suggested === 'one' && !oneOff ? 'one' : 'stacked' };
}

export function resetGroupShip(modal) {
  const q = (sel) => modal.querySelector(sel);
  modal.__groupShip = null;
  q('.shipit-prs').hidden = true;
  q('.shipit-desc').hidden = false;
  q('.shipit-generate').hidden = false;
  const note = q('.shipit-slice-note');
  note.textContent = '';
  note.hidden = true;
  const t = q('.shipit-title-input');
  if (t && t.dataset.ph !== undefined) { t.placeholder = t.dataset.ph; delete t.dataset.ph; }
}

export function shipNotice() {
  return { tone: 'ok', title: PR_CREATED };
}

export function paintGroupShip(modal, view, { setLabel }) {
  const q = (sel) => modal.querySelector(sel);
  const user = view.kind === 'user';
  let check = null;
  let members = view.members.map((m) => ({ ...m }));
  let choice = groupShipChoice({ ...view, members, check });
  const one = q('.shipit-prs input[value="one"]');
  const stacked = q('.shipit-prs input[value="stacked"]');
  const why = q('.shipit-prs-one-why');
  const hint = q('.shipit-prs-hint');
  const paintChoice = () => {
    const more = choice.n === 1 && !(user && view.members.length === 1);
    q('.shipit-prs-stacked-label').textContent = more ? '1 more' : `${choice.n} ${user ? 'separate' : 'stacked'}`;
    one.disabled = !!choice.oneOff;
    why.textContent = choice.oneOff;
    why.hidden = !choice.oneOff;
    const line = user && check && !choice.oneOff ? check.line || '' : '';
    hint.textContent = line;
    hint.hidden = !line;
  };
  paintChoice();
  (choice.mode === 'one' ? one : stacked).checked = true;
  q('.shipit-prs').hidden = false;
  q('.shipit-generate').hidden = true;
  const desc = q('.shipit-desc');
  const note = q('.shipit-slice-note');
  const mode = () => (one.checked ? 'one' : user ? 'separate' : 'stacked');
  const paint = () => {
    setLabel(createPrLabel(mode() === 'one' ? 1 : choice.n));
    desc.hidden = mode() !== 'one';
    note.textContent = mode() !== 'one' ? PER_RUN_NOTE : user ? ONE_GROUP_NOTE : '';
    note.hidden = !note.textContent;
    if (view.onMode) view.onMode(mode());
  };
  one.onchange = paint;
  stacked.onchange = paint;
  paint();
  const recompute = () => {
    choice = groupShipChoice({ ...view, members, check });
    paintChoice();
    if (choice.oneOff) stacked.checked = true;
    paint();
  };
  const markCreated = (k) => {
    let left = k;
    members = members.map((m) => (left > 0 && !ownsPr(m.pr)
      ? (left--, { ...m, pr: { url: `created:${m.position}`, state: 'OPEN' } }) : m));
    recompute();
  };
  const ctl = { mode, count: () => (mode() === 'one' ? 1 : choice.n), first: () => (one.checked ? one : stacked), markCreated,
    checking: () => choice.oneOff === CHECKING_COMBINE,
    setCheck: (c) => { if (modal.__groupShip !== ctl) return; check = c || { oneOff: '', line: '' }; recompute(); } };
  modal.__groupShip = ctl;
  return ctl;
}
