const TIP_SELECTOR = '.info-tip';

export function createInfoTips() {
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

  function wire() {
    document.addEventListener('mouseover', (e) => {
      const t = e.target.closest?.(TIP_SELECTOR);
      if (!t) return;
      if (t.contains(e.relatedTarget)) return;
      showInfoTip(t);
    });
    document.addEventListener('mouseout', (e) => {
      const t = e.target.closest?.(TIP_SELECTOR);
      if (!t) return;
      if (t.contains(e.relatedTarget)) return;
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
