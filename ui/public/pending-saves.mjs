// ui/public/pending-saves.mjs — an editor opened anew while the last save of the same item is still out would show what that
// save is about to replace, and its next save would bring it back. So it is read once that save is answered.
export function pendingSaves() {
  const out = new Map();   // item → its saves still out
  const has = (key) => out.has(key);
  // Why: A save can start while this waits; one wait only would open the editor on text about to change.
  // Why: A save can start while this waits: an editor read before it ends would later write the old text back.
  const settled = async (key) => { while (has(key)) await Promise.allSettled(out.get(key)); };
  return {
    has,
    settled,
    // Why: What the next editor starts from must be set inside `write`: done after
    // it, a waiting read can come first and show old text.
    async save(key, write) {
      const answer = write();
      const all = out.get(key) || new Set();
      out.set(key, all.add(answer));
      try { return await answer; } finally { all.delete(answer); if (!all.size) out.delete(key); }
    },
    /** Runs `read`, a read of the item: at once, or after its save when one is out. */
    read: (key, read) => (has(key) ? settled(key).then(read) : read()),
  };
}

/** For a form its save closes: nothing is typed into `node` until the answer, or it would go with the form. Gives the release,
 *  which hands the focus back to the field that held it. */
export function holdStill(node) {
  const doc = node.ownerDocument;
  const at = doc.activeElement;
  node.inert = true;
  return () => {
    node.inert = false;
    if (node.contains(at) && (!doc.activeElement || doc.activeElement === doc.body)) at.focus();
  };
}
