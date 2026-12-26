const stacks = new WeakMap();

function stackOf(doc) {
  let st = stacks.get(doc);
  if (st) return st;
  st = { list: [] };
  stacks.set(doc, st);
  // Why: Must be added before the page-level handlers: added later, one Escape also closes the page below.
  doc.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    for (let i = st.list.length - 1; i >= 0; i--) {
      const entry = st.list[i];
      if (entry.menu.hidden) { st.list.splice(i, 1); continue; }
      e.preventDefault();
      e.stopImmediatePropagation();
      const a = doc.activeElement;
      entry.close({ refocus: !a || a === doc.body || entry.trigger.contains(a) });
      return;
    }
  }, true);
  return st;
}

export function placeFlyout(menu, trigger, { mode = 'side', parent = null, win = globalThis.window, gap = 6, margin = 8, fit = false } = {}) {
  menu.hidden = false;
  const fits = (fit && mode === 'down') || mode === 'below';
  if (fits) menu.style.maxHeight = '';
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  const vw = win.innerWidth;
  const vh = win.innerHeight;
  const t = trigger.getBoundingClientRect();
  let left;
  let top;
  if (mode === 'up') {
    left = t.left;
    top = t.top - h - gap;
  } else if (mode === 'up-end') {
    left = t.right - w;
    top = t.top - h - gap;
  } else if (mode === 'down') {
    left = t.right - w;
    top = t.bottom + gap;
  } else if (mode === 'below') {
    left = t.left;
    top = t.bottom + gap;
  } else if (mode === 'beside') {
    const p = (parent || trigger).getBoundingClientRect();
    left = p.right + 4;
    if (left + w > vw - margin) left = p.left - w - 4;
    top = t.top - 5;
  } else {
    const side = trigger.closest('.sidebar') || trigger;
    left = side.getBoundingClientRect().right + gap;
    top = t.top - 30;
  }
  left = Math.max(margin, Math.min(left, vw - w - margin));
  if (fits) {
    const below = Math.max(0, vh - t.bottom - gap - margin);
    const above = Math.max(0, t.top - gap - margin);
    if (h > below && above > below) {
      if (h > above) menu.style.maxHeight = `${above}px`;
      top = t.top - gap - Math.min(h, above);
    } else if (h > below) menu.style.maxHeight = `${below}px`;
  } else top = Math.max(margin, Math.min(top, vh - h - margin));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

export function createFlyout({
  doc = globalThis.document, win = globalThis.window,
  trigger, menu,
  mode = 'side', parent = null,
  closeOn = null,
  focusChecked = true,
  inside = () => false,
  onOpen = () => {}, onClose = () => {},
} = {}) {
  const st = stackOf(doc);
  const entry = { menu, parent, trigger, close: (o) => close(o) };

  const isOpen = () => !menu.hidden;
  const shown = (el) => !el.hidden && !el.closest('[hidden]') && win.getComputedStyle(el).display !== 'none';
  const items = () => [...menu.querySelectorAll('[role^="menuitem"]')].filter(shown);
  const inSubmenu = (m, t) => st.list.some((x) => x.parent === m && (x.menu.contains(t) || inSubmenu(x.menu, t)));

  function open({ focus = false } = {}) {
    if (!isOpen()) {
      const keep = new Set([entry]);
      for (let p = parent; p;) {
        const up = st.list.find((x) => x.menu === p);
        if (!up) break;
        keep.add(up);
        p = up.parent;
      }
      for (const other of [...st.list]) if (!keep.has(other)) other.close();
      placeFlyout(menu, trigger, { mode, parent, win });
      trigger.setAttribute('aria-expanded', 'true');
      st.list.push(entry);
      onOpen();
    }
    if (focus) {
      const list = items();
      ((focusChecked && list.find((el) => el.getAttribute('aria-checked') === 'true')) || list[0])?.focus();
    }
  }

  function close({ refocus = false, blur = false } = {}) {
    for (const sub of st.list.filter((x) => x.parent === menu)) sub.close({ blur });
    const i = st.list.indexOf(entry);
    if (i >= 0) st.list.splice(i, 1);
    trigger.setAttribute('aria-expanded', 'false');
    if (!isOpen()) return;
    const a = doc.activeElement;
    if (blur && a && (trigger.contains(a) || menu.contains(a))) a.blur();
    const hadFocus = menu.contains(doc.activeElement);
    menu.hidden = true;
    onClose();
    if (refocus || hadFocus) trigger.focus();
  }

  const toggle = () => (isOpen() ? close() : open());
  const reposition = () => { if (isOpen()) placeFlyout(menu, trigger, { mode, parent, win }); };

  const onTriggerClick = (e) => {
    const byKey = e.detail === 0;
    if (!isOpen()) open({ focus: byKey });
    else close(byKey ? { refocus: true } : { blur: true });
  };
  const onMenuKeydown = (e) => {
    const own = ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown',
      'Delete', 'Backspace', ' ', 'Enter'].includes(e.key);
    if (own || (e.key !== 'Escape' && e.key !== 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey)) e.stopPropagation();
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const list = items();
    if (!list.length) return;
    const i = list.indexOf(doc.activeElement);
    const next = e.key === 'Home' ? list[0]
      : e.key === 'End' ? list[list.length - 1]
        : e.key === 'ArrowDown' ? list[(i + 1) % list.length]
          : list[i <= 0 ? list.length - 1 : i - 1];
    e.preventDefault();
    next.focus();
  };
  const onDocClick = (e) => {
    if (!isOpen()) return;
    const t = e.target;
    if (!t || !t.isConnected) return;
    const how = e.detail === 0 ? {} : { blur: true };
    if (menu.contains(t)) { if (t.closest('[data-nav]')) close(how); return; }
    if (trigger.contains(t) || inside(t) || inSubmenu(menu, t)) return;
    close(how);
  };
  let press = null;
  const onPress = (e) => { press = e.target; };
  const onPressEnd = () => { press = null; };
  const ours = (n) => !!n && (menu.contains(n) || trigger.contains(n) || inside(n) || inSubmenu(menu, n));
  const onFocusIn = (e) => {
    if (!isOpen() || ours(e.target) || !ours(e.relatedTarget) || ours(press)) return;
    close();
  };
  const onAway = () => close();

  trigger.addEventListener('click', onTriggerClick);
  menu.addEventListener('keydown', onMenuKeydown);
  doc.addEventListener('click', onDocClick);
  win.addEventListener('pointerdown', onPress, true);
  win.addEventListener('pointerup', onPressEnd, true);
  win.addEventListener('pointercancel', onPressEnd, true);
  win.addEventListener('contextmenu', onPressEnd, true);
  doc.addEventListener('focusin', onFocusIn);
  win.addEventListener('resize', onAway);
  closeOn?.addEventListener('scroll', onAway, { passive: true });

  function destroy() {
    close();
    trigger.removeEventListener('click', onTriggerClick);
    menu.removeEventListener('keydown', onMenuKeydown);
    doc.removeEventListener('click', onDocClick);
    win.removeEventListener('pointerdown', onPress, true);
    win.removeEventListener('pointerup', onPressEnd, true);
    win.removeEventListener('pointercancel', onPressEnd, true);
    win.removeEventListener('contextmenu', onPressEnd, true);
    doc.removeEventListener('focusin', onFocusIn);
    win.removeEventListener('resize', onAway);
    closeOn?.removeEventListener('scroll', onAway);
  }

  return { open, close, toggle, isOpen, reposition, destroy };
}
