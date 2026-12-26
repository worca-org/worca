import { DEFAULT_HOME_PINS, isPinned, pinWorkflow, unpinWorkflow } from '../../../src/shared/home-pins.mjs';
import { failedTitle } from '../action-errors.mjs';
import { notify } from '../feedback.mjs';
import { jsonResult, refusalText, safeJson } from '../http.mjs';

export function createPinnedWorkflows() {
  let homePins = null;
  async function loadHomePins() {
    try {
      const res = await fetch('/api/chat-home/pins');
      const data = await safeJson(res);
      // Why: Stay null after a failed read: a save from a guessed list would replace the person's real pins.
      if (res.ok && Array.isArray(data.pins)) homePins = data.pins;
    } catch {}
    return homePins;
  }
  async function saveHomePins(list) {
    const { ok, status, data } = await jsonResult('PUT', '/api/chat-home/pins', { pins: list });
    if (!ok || !Array.isArray(data.pins)) return { ok: false, status };
    homePins = data.pins;
    return { ok, status };
  }
  async function toggleHomePin(wf) {
    if (!wf || !wf.id) return;
    const cur = homePins || (await loadHomePins());
    if (!cur) { notify({ tone: 'err', title: 'Could not update the Chat home pins' }); return; }
    const was = isPinned(cur, wf.id);
    const saved = await saveHomePins(was ? unpinWorkflow(cur, wf.id) : pinWorkflow(cur, wf.id));
    const name = wf.name || wf.id;
    if (!saved.ok) {
      notify({ tone: 'err', title: failedTitle(saved.status, 'Could not update the Chat home pins', 'The Chat home pins may not have changed'), detail: saved.status ? '' : refusalText(0) });
      return;
    }
    notify({ title: was ? `Unpinned ${name} from Chat home` : `Pinned ${name} to Chat home` });
  }
  function homePinned(id) { return isPinned(homePins || DEFAULT_HOME_PINS, id); }

  return { loadHomePins, toggleHomePin, homePinned };
}
