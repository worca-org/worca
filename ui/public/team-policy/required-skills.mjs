// ui/public/team-policy/required-skills.mjs — turning on a skill a team asks each person to have.
import { h } from '../dom.mjs';
import { typedSince } from '../modal-guard.mjs';
import { renderSkillConsent } from '../team-policy-view.mjs';

/**
 * A Team skill row's button (board 10). The row is read again first: one that moved on since it was painted (a new
 * policy, another tab) repaints instead of acting. A never-consented skill opens the consent dialog; Turn on posts only
 * { expectHash } — the server reads the reference from the cached policy. A click while one is in flight acts once.
 * `deps` (the app's side): { doc, scopes() → a fresh /api/policy/scopes body, api(method, path, body?) → { ok, data },
 * dialog(title, body, actions), close(), owner(button) → the dialog body the click came from or null,
 * isOpen(node) → that body is still shown, say(text) → a refusal said beside the page, repaint({ checklist }) }.
 * While the person has text typed in a dialog opened since the click (`typed()`), no dialog opens over it.
 */
export async function handleTeamSkillClick(e, deps) {
  const t = e.target.closest('.tp-skill-act');
  if (!t) return;
  e.stopPropagation();
  if (t.dataset.busy === '1') return;
  t.dataset.busy = '1';
  const typed = typedSince(deps.doc);
  try {
    const owner = deps.owner(t);   // read before the await: a repaint meanwhile detaches `t`
    const r = ((await deps.scopes()).skillRequirements || []).find((x) => x.home === t.dataset.home && x.skillId === t.dataset.skill);
    if (!r || r.state !== t.dataset.state) { await deps.repaint({ checklist: !!owner && !typed() }); return; }
    const base = `/api/sets/teams/${encodeURIComponent(r.home)}/skills/${encodeURIComponent(r.skillId)}`;
    const title = `Turn on skill: ${r.name}`;
    const failed = async (res, fallback) => {
      const why = res.data?.error || fallback;
      if (typed()) deps.say(`${title}: ${why}`); else deps.dialog(title, h(deps.doc, 'p', 'form-msg err', why));
      await deps.repaint({ checklist: false });
    };
    const turnOn = async (from, expectHash) => {
      const res = await deps.api('POST', `${base}/turn-on`, { expectHash });
      if (!res.ok) { await failed(res, 'turn on failed'); return; }
      if (from && deps.isOpen(from)) deps.close();   // only the dialog it came from, while that one is still shown
      await deps.repaint({ checklist: false });
    };
    if (t.dataset.consent !== '1') { await turnOn(owner, r.hash); return; }
    const c = await deps.api('GET', `${base}/consent`);
    if (!c.ok) { await failed(c, 'the skill could not be read'); return; }
    if (typed()) return;
    const body = renderSkillConsent(c.data, { doc: deps.doc });
    let sent = false;
    deps.dialog(title, body, [
      ['Cancel', 'btn btn-sm', deps.close],
      ['Turn on', 'btn btn-primary btn-sm', () => { if (sent) return; sent = true; void turnOn(body, c.data.hash); }],
    ]);
  } finally { delete t.dataset.busy; }
}
