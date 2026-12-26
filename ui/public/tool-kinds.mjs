export const ICON_SLOTS = Object.freeze([
  Object.freeze({ kind: 'terminal', label: 'Terminal', icon: 'terminal' }),
  Object.freeze({ kind: 'browser', label: 'Browser', icon: 'globe' }),
  Object.freeze({ kind: 'files', label: 'Files', icon: 'folder' }),
]);

const KIND_RE = /^[a-z][a-z0-9-]{0,31}$/;

export function createToolRegistry() {
  const kinds = new Map();
  return {
    register(def) {
      if (!def || typeof def.kind !== 'string' || !KIND_RE.test(def.kind)) throw new Error('tool kind: a lowercase kind name is required');
      if (typeof def.mount !== 'function' || typeof def.title !== 'function') throw new Error(`tool kind ${def.kind}: mount and title are required`);
      const entry = Object.freeze({ order: 100, label: def.kind, icon: 'none', ...def });
      kinds.set(def.kind, entry);
      return () => { if (kinds.get(def.kind) === entry) kinds.delete(def.kind); };
    },
    get: (kind) => kinds.get(kind) || null,
    list: () => [...kinds.values()].sort((a, z) => a.order - z.order || a.kind.localeCompare(z.kind)),
    matchShortcut(e) {
      if (!e || e.metaKey) return null;
      for (const k of kinds.values()) {
        const s = k.shortcut;
        if (!s) continue;
        if (!!e.ctrlKey !== !!s.ctrl || !!e.shiftKey !== !!s.shift || !!e.altKey !== !!s.alt) continue;
        if (e.code === s.code || (s.key && e.key === s.key)) return k;
      }
      return null;
    },
  };
}
