export function pendingSaves() {
  const out = new Map();
  const has = (key) => out.has(key);
  const settled = async (key) => { while (has(key)) await Promise.allSettled(out.get(key)); };
  return {
    has,
    settled,
    async save(key, write) {
      const answer = write();
      const all = out.get(key) || new Set();
      out.set(key, all.add(answer));
      try { return await answer; } finally { all.delete(answer); if (!all.size) out.delete(key); }
    },
    read: (key, read) => (has(key) ? settled(key).then(read) : read()),
  };
}

export function holdStill(node) {
  const doc = node.ownerDocument;
  const at = doc.activeElement;
  node.inert = true;
  return () => {
    node.inert = false;
    if (node.contains(at) && (!doc.activeElement || doc.activeElement === doc.body)) at.focus();
  };
}
