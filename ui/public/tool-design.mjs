export const DESIGN_ONLY = 'Only a design chat has a design.';
export const DESIGN_GONE = 'This design is no longer in this chat.';
const COULD_NOT = 'Could not open this design.';

export function createDesignKind({ doc, studioFor, onFocus = null }) {
  const studioOf = (scope) => (scope && scope.type === 'chat' ? studioFor(scope.id) : null);
  let waiting = null;
  let shown = null;
  let api = null;
  const idOf = (tab) => (typeof tab?.state?.designId === 'string' && tab.state.designId) || null;
  const titleOf = (tab) => (typeof tab?.state?.title === 'string' && tab.state.title) || 'Design';

  function line(host, head, why, button = null) {
    const el = doc.createElement('div');
    el.className = 'empty-line';
    const t = doc.createElement('span');
    t.className = 'el-t';
    t.textContent = head;
    el.append(t);
    if (why) {
      const w = doc.createElement('span');
      w.textContent = why;
      el.append(w);
    }
    if (button) el.append(button);
    host.replaceChildren(el);
  }
  const opening = (w) => line(w.host, `Opening ${titleOf(w.tab)}…`, '');
  function stamp(tab, studio) {
    const title = typeof studio.title === 'string' && studio.title ? studio.title : null;
    api?.setTabState?.(tab.id, { designId: studio.designId, ...(title ? { title } : {}) });
  }
  function attach(tab, host, studio) {
    waiting = null;
    shown = { tab, host, studio };
    return studio.attachStage(host);
  }
  async function focus(w) {
    const designId = idOf(w.tab);
    let r = null;
    try { r = onFocus ? await onFocus(w.tab.scope.id, designId) : { ok: false, code: 'NOT_HERE' }; } catch (e) { r = { ok: false, error: e?.message }; }
    // Why: All tabs share one host: a late refusal would replace what the tab shown now has drawn.
    if (waiting !== w || r?.ok) return;
    if (r?.code === 'NOT_IN_CHAT') { line(w.host, 'No design here', DESIGN_GONE); return; }
    const again = doc.createElement('button');
    again.type = 'button';
    again.className = 'btn';
    again.textContent = 'Show this design';
    again.addEventListener('click', () => {
      if (waiting !== w) return;
      opening(w);
      void focus(w);
    });
    line(w.host, titleOf(w.tab), (typeof r?.error === 'string' && r.error) || COULD_NOT, again);
  }

  return {
    kind: 'design', label: 'Design', icon: 'design', order: 5,
    strip: true, onlyWhenAvailable: true, folderless: true,
    unavailable: (view) => (studioOf(view && view.side) ? null : DESIGN_ONLY),
    title: (tab) => titleOf(tab),
    pick(candidates) {
      const list = Array.isArray(candidates) ? candidates : [];
      const studio = list.map((t) => studioOf(t.scope)).find(Boolean) || null;
      if (!studio) return null;
      const mine = list.filter((t) => studioOf(t.scope) === studio);
      return mine.find((t) => idOf(t) === studio.designId) || mine.find((t) => !idOf(t)) || 'fresh';
    },
    mount(tab, host, kindApi) {
      if (kindApi) api = kindApi;
      const studio = studioOf(tab.scope);
      if (!studio) {
        waiting = { tab, host };
        line(host, 'No design here', DESIGN_ONLY);
        return undefined;
      }
      const want = idOf(tab);
      if (!want) stamp(tab, studio);
      if (!want || want === studio.designId) return attach(tab, host, studio);
      const w = { tab, host };
      waiting = w;
      shown = null;
      opening(w);
      queueMicrotask(() => { if (waiting === w) void focus(w); });
      return undefined;
    },
    unmount(tab) {
      if (waiting && waiting.tab.id === tab.id) waiting = null;
      if (shown && shown.tab.id === tab.id) {
        const { studio } = shown;
        shown = null;
        studio.detachStage();
      }
    },
    ready(threadId) {
      const w = waiting && waiting.tab.scope?.id === threadId ? waiting : (shown && shown.tab.scope?.id === threadId ? shown : null);
      const studio = w ? studioOf(w.tab.scope) : null;
      if (!studio || (w === shown && shown.studio === studio)) return;
      const want = idOf(w.tab);
      if (want && want !== studio.designId) {
        shown = null;
        waiting = { tab: w.tab, host: w.host };
        opening(waiting);
        return;
      }
      if (!want) stamp(w.tab, studio);
      w.host.replaceChildren();
      void attach(w.tab, w.host, studio);
    },
  };
}
