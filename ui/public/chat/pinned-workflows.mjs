// ui/public/chat/pinned-workflows.mjs — the workflows a person pinned to the Chat home (src/shared/home-pins.mjs), read by the home's
// More menu and changed from the Workflows library: GET/PUT /api/chat-home/pins.
import { DEFAULT_HOME_PINS, isPinned, pinWorkflow, unpinWorkflow } from '../../../src/shared/home-pins.mjs';
import { failedTitle } from '../action-errors.mjs';
import { notify } from '../feedback.mjs';
import { jsonResult, refusalText, safeJson } from '../http.mjs';

export function createPinnedWorkflows() {
  let homePins = null;   // null = not loaded yet
  async function loadHomePins() {
    try {
      const res = await fetch('/api/chat-home/pins');
      const data = await safeJson(res);
      // Why: Stay null after a failed read: a save from a guessed list would replace the person's real pins.
      if (res.ok && Array.isArray(data.pins)) homePins = data.pins;
    } catch { /* keep the last known list */ }
    return homePins;
  }
  /** The status of the save, 0 when no answer came. */
  async function saveHomePins(list) {
    const { ok, status, data } = await jsonResult('PUT', '/api/chat-home/pins', { pins: list });
    if (!ok || !Array.isArray(data.pins)) return { ok: false, status };
    homePins = data.pins;
    return { ok, status };
  }
  async function toggleHomePin(wf) {
    if (!wf || !wf.id) return;
    // Never write from a guessed list: a PUT built on the default after a failed GET would replace the person's real pins.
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
