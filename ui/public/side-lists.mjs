export const SIDE_LIST_KEY = 'worca-cc.sidebar.list';

export function mountSideLists({ doc, storage, shell, pane, canDock, onDock = () => {}, onRunsShown = () => {}, openRunsPage = () => {}, openChatPage = () => {} }) {
  const root = doc.getElementById('side-lists');
  const runsHost = doc.getElementById('side-runs');
  if (!root || !runsHost || !shell || !pane) return null;
  const tabs = [...root.querySelectorAll('[data-side-list]')];
  const parts = [...root.querySelectorAll('[data-side-part]')];
  const read = () => { try { return storage.getItem(SIDE_LIST_KEY) === 'runs' ? 'runs' : 'chats'; } catch { return 'chats'; } };
  let tab = read();
  let docked = false;
  let ready = false;
  const shown = () => (docked ? tab : 'chats');
  const runsShown = () => shown() === 'runs';

  function paint() {
    const now = shown();
    for (const b of tabs) b.setAttribute('aria-pressed', String(b.dataset.sideList === now));
    for (const p of parts) p.hidden = p.dataset.sidePart !== now;
  }
  function sync() {
    const want = !!canDock();
    const was = runsShown();
    if (want !== docked) {
      const focused = pane.contains(doc.activeElement) ? doc.activeElement : null;
      docked = want;
      if (docked) runsHost.append(pane); else shell.prepend(pane);
      shell.dataset.list = docked ? 'side' : 'page';
      onDock(docked);
      paint();
      if (focused) { try { focused.focus({ preventScroll: true }); } catch {} }
    }
    if (ready && !was && runsShown()) onRunsShown();
  }
  function select(name) {
    const was = runsShown();
    tab = name === 'runs' ? 'runs' : 'chats';
    try { storage.setItem(SIDE_LIST_KEY, tab); } catch {}
    paint();
    if (ready && !was && runsShown()) onRunsShown();
  }
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-side-list]');
    if (!b) return;
    if (b.dataset.sideList === 'runs' && !docked) { openRunsPage(); return; }
    select(b.dataset.sideList);
    if (b.dataset.sideList === 'chats') openChatPage();
  });
  paint();
  return {
    sync, select, runsShown,
    docked: () => docked,
    start() { ready = true; if (runsShown()) onRunsShown(); },
  };
}
