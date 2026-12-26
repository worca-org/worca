const KNOWN = ['native', 'container', 'hardened', 'hosted'];
let box = null;

export const worcaBox = () => box;
export const inHardenedBox = () => box === 'hardened';
export function setWorcaBox(value) {
  const next = KNOWN.includes(value) ? value : 'native';
  const changed = next !== box;
  box = next;
  return changed;
}

export const HARDENED_ADD_NOTE = "In the hardened box, Worca clones projects from their remote: a folder here would be on the box's own disk, not your machine.";

export function paintProjectAddForBox(root) {
  if (!root) return;
  const hardened = inHardenedBox();
  for (const id of ['proj-add-tab-new', 'proj-add-tab-folder']) {
    const tab = root.querySelector(`#${id}`);
    if (tab) tab.hidden = hardened;
  }
  const tabs = root.querySelector('#proj-add-tabs');
  if (tabs) tabs.hidden = hardened;
  const note = root.querySelector('#proj-add-box-note');
  if (note) { note.hidden = !hardened; note.textContent = hardened ? HARDENED_ADD_NOTE : ''; }
}

export const projectAddModeForBox = (mode) => (inHardenedBox() ? 'clone' : mode);

export function _resetWorcaBoxForTests() { box = null; }
