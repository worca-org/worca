export function createDesignTabs({ panel, model, memory = null }) {
  const tabsOf = (m, threadId) => m.tabs().filter((t) => t.kind === 'design' && t.scope?.type === 'chat' && t.scope.id === threadId);
  const idOf = (t) => (typeof t?.state?.designId === 'string' && t.state.designId) || null;
  return {
    async show(threadId, designId, title) {
      const p = panel();
      const m = p ? model() : null;
      if (!p || !m) return null;
      const list = tabsOf(m, threadId);
      const picked = list.find((t) => idOf(t) === designId) || list.find((t) => !idOf(t)) || null;
      return p.openIn('design', { type: 'chat', id: threadId }, { designId, ...(typeof title === 'string' && title ? { title } : {}) },
        { match: picked ? (t) => t.id === picked.id : null });
    },
    has(threadId, designId) {
      const m = panel() ? model() : null;
      return !!m && tabsOf(m, threadId).some((t) => idOf(t) === designId);
    },
    async remember(threadId, designId, title) {
      const p = panel();
      const m = p ? model() : null;
      if (!p || !m) return 'kept';
      const ours = tabsOf(m, threadId).find((t) => idOf(t) === designId) || null;
      const remembered = !!ours || !!memory?.seen(threadId, designId);
      memory?.markSeen(threadId, designId);
      if (!remembered) { await this.show(threadId, designId, title); return 'opened'; }
      const s = typeof p.stateIn === 'function' ? p.stateIn({ type: 'chat', id: threadId }) : null;
      const f = s?.front;
      const other = f ? f.kind === 'design' && !!idOf(f) && idOf(f) !== designId : !!ours;
      if (!s || !other) return 'kept';
      if (s.open) { await this.show(threadId, designId, title); return 'opened'; }
      if (ours) { await p.focusTab(ours.id); return 'front'; }
      return 'kept';
    },
    sync(threadId, designs, { keep = null, cleared = false } = {}) {
      const p = panel();
      const m = p ? model() : null;
      if (!p || !m) return [];
      const list = Array.isArray(designs) ? designs.filter((d) => d && typeof d.id === 'string') : [];
      if (!list.length && !cleared) return [];
      const closed = [];
      const front = typeof p.view === 'function' ? m.active?.(p.view())?.id || null : null;
      let keepTab = null;
      const byId = new Map(list.map((d) => [d.id, d]));
      for (const t of tabsOf(m, threadId)) {
        const id = idOf(t);
        if (!id) continue;
        if (keep && id === keep) keepTab = t;
        const d = byId.get(id);
        if (!d) {
          if (id !== keep) { closed.push(t.id); void p.closeTab(t.id, { focus: false }); }
          continue;
        }
        if (typeof d.title === 'string' && d.title && d.title !== t.state.title) p.setTabState(t.id, { title: d.title });
      }
      if (keepTab && front && closed.includes(front)) void p.focusTab(keepTab.id);
      memory?.keepInChat(threadId, list.length ? [...list.map((d) => d.id), keep].filter(Boolean) : []);
      return closed;
    },
  };
}
