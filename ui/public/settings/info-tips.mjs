// ui/public/settings/info-tips.mjs — the (i) bubbles: one bubble for the page, shown on hover and on focus.

// relatedTarget guards: mouseover/mouseout bubble through child elements (.phead,
// .pdesc), so a cursor move BETWEEN children of the same trigger must be a no-op
// — without the guard the bubble hides and re-arms on every crossing (strobe).
// contains(null/undefined) is false, so events with no relatedTarget still work.
const TIP_SELECTOR = '.info-tip';

export function createInfoTips() {
  // ---------------------------------------------------------------------------
  // ⓘ info tooltips (settings). Content lives in each icon's hidden .tip-content
  // span; ONE shared fixed-position bubble is created lazily and repositioned per
  // icon — same layering as the stats chart tip (z-index 70). Delegated so icons
  // added by future markup need no extra wiring. pointer-events:none on the
  // bubble keeps mouseout from flickering when the tip overlaps the icon.
  // aria-describedby ties the active icon to the bubble's stable #info-bubble id
  // so its text — otherwise display:none and shadowed by the icon's own
  // aria-label — reaches screen readers; infoTipIcon tracks which icon currently
  // holds that attribute so hideInfoTip can clear it with no event target to read
  // (e.g. when the router hides the tip on view switch).
  let infoBubble = null;
  let infoTipIcon = null;
  function showInfoTip(icon) {
    const content = icon.querySelector('.tip-content');
    if (!content) return;
    if (!infoBubble) {
      infoBubble = document.createElement('div');
      infoBubble.className = 'info-bubble';
      infoBubble.id = 'info-bubble';
      infoBubble.setAttribute('role', 'tooltip');
      document.body.appendChild(infoBubble);
    }
    infoBubble.innerHTML = content.innerHTML;
    infoBubble.classList.remove('hidden');
    if (infoTipIcon && infoTipIcon !== icon) infoTipIcon.removeAttribute('aria-describedby');
    infoTipIcon = icon;
    icon.setAttribute('aria-describedby', 'info-bubble');
    // Below the icon, left-aligned; clamp into the viewport, flip above if the
    // bottom would overflow. (Zero-size rects under jsdom fall through safely.)
    // Reset any inline position left over from the previous icon first: a stale
    // `left` parked near the right edge shrinks the shrink-to-fit width the
    // getBoundingClientRect() below measures, squeezing the clamp math for
    // whichever icon shows next on a narrower window.
    infoBubble.style.left = '0px';
    infoBubble.style.top = '0px';
    const r = icon.getBoundingClientRect();
    const b = infoBubble.getBoundingClientRect();
    let left = r.left;
    let top = r.bottom + 8;
    const vw = window.innerWidth || 0;
    const vh = window.innerHeight || 0;
    if (left + b.width > vw - 12) left = Math.max(12, vw - b.width - 12);
    if (top + b.height > vh - 12 && r.top - b.height - 8 > 0) top = r.top - b.height - 8;
    infoBubble.style.left = `${left}px`;
    infoBubble.style.top = `${top}px`;
  }
  const hideInfoTip = () => {
    if (infoBubble) infoBubble.classList.add('hidden');
    if (infoTipIcon) { infoTipIcon.removeAttribute('aria-describedby'); infoTipIcon = null; }
  };

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    document.addEventListener('mouseover', (e) => {
      const t = e.target.closest?.(TIP_SELECTOR);
      if (!t) return;
      if (t.contains(e.relatedTarget)) return; // moved between children of the same trigger
      showInfoTip(t);
    });
    document.addEventListener('mouseout', (e) => {
      const t = e.target.closest?.(TIP_SELECTOR);
      if (!t) return;
      if (t.contains(e.relatedTarget)) return; // still inside the same trigger
      hideInfoTip();
    });
    document.addEventListener('focusin', (e) => {
      const t = e.target.closest?.(TIP_SELECTOR);
      if (t) showInfoTip(t);
    });
    document.addEventListener('focusout', (e) => {
      if (e.target.closest?.(TIP_SELECTOR)) hideInfoTip();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideInfoTip(); });
  }

  return {
    hideInfoTip, wire,
  };
}
