// ui/public/shape/next-step-main.mjs — the one main button of a marked feature's status head (D6, D12): the feature
// page's head and the chat card's state line both paint it here from the server's next step (src/shared/shape/
// next-step.mjs, the reader's wording), and a press acts by the step's `go`. Pure DOM over the host's ownerDocument;
// the hosts pass the functions a press calls.

/** Paints the one main of a head into `host`: step = the reader's describeNextStep result; hidden=true or no main
 *  removes it. Same node while the host keeps it, so focus survives a repaint. onPress(step, btn) → Promise<{ok, error?}>|void. */
export function paintNextMain(host, step, { hidden = false, onPress } = {}) {
  let btn = host.querySelector(':scope > button[data-act="next-main"]');
  if (hidden || !step || !step.main) {
    btn?.remove();
    host.querySelector(':scope > p.run-status-err')?.remove();
    return null;
  }
  const doc = host.ownerDocument;
  if (!btn) {
    btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary';
    btn.dataset.act = 'next-main';
    btn.addEventListener('click', () => { void press(host, btn); });
    host.append(btn);
  }
  btn.__step = step;
  btn.__onPress = onPress;
  if (btn.textContent !== step.main.label) btn.textContent = step.main.label;
  const off = step.offReason || '';
  for (const a of ['title', 'aria-description']) { if (off) btn.setAttribute(a, off); else btn.removeAttribute(a); }
  if (off) btn.setAttribute('aria-disabled', 'true'); else btn.removeAttribute('aria-disabled');
  return btn;
}

/** One press at a time; an off main does nothing; a refusal shows beside the button until the next press. */
async function press(host, btn) {
  const step = btn.__step;
  if (!step || step.offReason || btn.getAttribute('aria-busy') === 'true' || typeof btn.__onPress !== 'function') return;
  host.querySelector(':scope > p.run-status-err')?.remove();
  btn.setAttribute('aria-busy', 'true');
  let r;
  try { r = await btn.__onPress(step, btn); } catch (err) { r = { ok: false, error: err?.message || String(err) }; }
  btn.removeAttribute('aria-busy');
  if (r && r.ok === false && btn.isConnected) {
    const p = host.ownerDocument.createElement('p');
    p.className = 'run-status-err';
    p.setAttribute('role', 'alert');
    p.textContent = r.error || 'That did not work';
    btn.after(p);
  }
}

/** Focuses the first match of `find()` once it is painted (a stop line's step card paints a frame later). */
export function focusOncePainted(find, tries = 10) {
  const n = find();
  if (n) { n.focus(); return; }
  if (tries > 0) setTimeout(() => focusOncePainted(find, tries - 1), 0);
}

/** The press per go; ctx = { openShip(go), openCreate(btn), act(value, body), openStop(key), addFixRuns() }
 *  → Promise<{ok, error?}>|void. Only `act` and (slice 16) `fix-runs` post: a question stop opens so its body and Then line are read before an answer. */
export function runNextMain(step, btn, ctx) {
  const m = step && step.main;
  if (!m) return undefined;
  switch (m.go) {
    case 'mark': case 'answer': return ctx.openShip(m.go);
    case 'create': return ctx.openCreate(btn);
    case 'act': return ctx.act(m.value, m.value === 'resume' && Number.isInteger(m.run) ? { index: m.run } : null);
    case 'stop': return ctx.openStop(step.key);
    case 'fix-runs': return ctx.addFixRuns();
    default: return undefined;
  }
}
