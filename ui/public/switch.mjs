export function makeSwitch(doc, { label = '', ariaLabel = '', checked = false, inputClass = '', rowClass = '', locked = null, data = {} } = {}) {
  const row = doc.createElement('label');
  row.className = ['switch-row', rowClass].filter(Boolean).join(' ');
  const input = doc.createElement('input');
  input.type = 'checkbox';
  input.className = ['sw-input', inputClass].filter(Boolean).join(' ');
  input.setAttribute('role', 'switch');
  input.checked = !!checked;
  if (ariaLabel) input.setAttribute('aria-label', ariaLabel);
  for (const [k, v] of Object.entries(data)) input.dataset[k] = v;
  const track = doc.createElement('span');
  track.className = 'switch';
  track.setAttribute('aria-hidden', 'true');
  row.append(input, track);
  if (label) {
    const t = doc.createElement('span');
    t.className = 'switch-label';
    t.textContent = label;
    row.append(t);
  }
  const why = doc.createElement('span');
  why.className = 'switch-why';
  row.append(why);
  const setLocked = (reason) => {
    input.disabled = !!reason;
    if (reason) input.dataset.locked = '1'; else delete input.dataset.locked;
    why.textContent = reason || '';
    why.hidden = !reason;
    if (reason) row.title = reason; else row.removeAttribute('title');
  };
  setLocked(locked);
  return { row, input, setLocked };
}
