// ui/public/detail-shell.mjs — the slide between a list and the page of one of its rows. Four panes use it: a project's
// page, a workspace's, a saved run's and a live run's. The page (`host`) stays mounted while it slides away, so it leaves
// with its content, and only then is it emptied. What a pane mounts, routes and remembers stays with its caller.

// The slide lasts shorter than this. Reduced motion never reports its end, so the wait has to end by itself.
const SLIDE_END_MS = 600;

// `aria-hidden` alone does not stop the keyboard; `inert` does. Both, or a hidden control can still take the focus.
function setAway(node, away) {
  if (!node) return;
  node.toggleAttribute('inert', away);
  if (away) node.setAttribute('aria-hidden', 'true');
  else node.removeAttribute('aria-hidden');
}

/**
 * Every node comes as a function, read at each call.
 * @param {{ shell: () => HTMLElement, host: () => HTMLElement, slider: () => (HTMLElement|null), list: () => (HTMLElement|null),
 *   backSel: string, isOpen: () => boolean, hold: () => void, slides?: () => boolean, keepFocus?: (screen: HTMLElement) => void,
 *   syncPane?: (() => void)|null, beforeEmpty?: ((host: HTMLElement) => void)|null }} deps
 *   `shell` carries `detail-open`; `slider` is the node whose transform moves (the host itself, or the pane around it);
 *   `list` is what the page covers; `backSel` is the page's way back; `isOpen()`: a page is open now; `hold()`: this change is
 *   drawn without a transition; `slides()`: false while the list stays beside the page, when `keepFocus(screen)` answers the
 *   opening instead of Back; `syncPane()`: a pane that decides itself who is away, asked after each change; `beforeEmpty(host)`.
 */
export function createSlideDetail({ shell, host, slider, list, backSel, isOpen, hold, slides = () => true, keepFocus = () => {}, syncPane = null, beforeEmpty = null }) {
  /** Show `screen`, mounted in the host by the caller. */
  function open(screen, { instant = false } = {}) {
    if (instant) hold();
    shell().classList.add('detail-open');
    host().setAttribute('aria-hidden', 'false');
    host().removeAttribute('inert');   // the close before this one left it inert for the slide
    if (syncPane) syncPane();
    else setAway(list(), true);
    // After the list went away: the focus follows the page.
    if (slides()) screen.querySelector(backSel).focus({ preventScroll: true });
    else keepFocus(screen);
  }

  /**
   * Go back to the list. The caller has dropped its own state first, so `isOpen()` answers for a page opened later.
   * `focusBack` moves the focus to the row the page came from: only in the slide, since an instant close belongs to a view
   * that is being hidden. `onClosed` always runs, once, when the page is gone from view.
   */
  function close({ instant = false, focusBack = null, onClosed = null } = {}) {
    const page = host();
    const still = instant || !slides();
    page.setAttribute('aria-hidden', 'true');
    setAway(list(), false);   // first: focus() does nothing inside an inert subtree
    if (!still && focusBack) focusBack();
    page.setAttribute('inert', '');
    if (still) hold();
    shell().classList.remove('detail-open');
    if (syncPane) syncPane();

    // A page opened during the slide has replaced the screen itself: only an unused host is emptied.
    const finish = () => {
      if (onClosed) onClosed();
      if (isOpen()) return;
      if (beforeEmpty) beforeEmpty(page);
      page.innerHTML = '';
    };
    const track = slider();
    if (still || !track) { finish(); return; }
    // transitionend bubbles, so a transition inside the page would end the wait without the target and property check.
    const onEnd = (e) => { if (e.target === track && e.propertyName === 'transform') end(); };
    const timer = setTimeout(() => end(), SLIDE_END_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
    const end = () => { track.removeEventListener('transitionend', onEnd); clearTimeout(timer); finish(); };
    track.addEventListener('transitionend', onEnd);
  }

  return { open, close };
}
