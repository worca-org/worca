export async function withLiveVersion(id, { live = null, draft = null } = {}, fn) {
  const { getDb, tx } = await import('../../src/core/db.mjs');
  const { insertVersionTx, setLiveVersionTx } = await import('../../src/core/workflow-revisions.mjs');
  const db = getDb();
  const stored = db.prepare('SELECT graph, live_version_no FROM workflows WHERE id = ?').get(id);
  if (!stored) throw new Error(`withLiveVersion: no stored workflow ${id}`);
  const text = (g) => (g ? JSON.stringify({ nodes: g.nodes, wires: g.wires }) : stored.graph);
  const prevFlags = process.env.WORCA_FLAGS;
  const FINGERPRINT = 'test-live-version';
  try {
    process.env.WORCA_FLAGS = 'workflowTests';
    db.prepare('UPDATE workflows SET graph = ? WHERE id = ?').run(text(live), id);
    tx(() => {
      const row = db.prepare('SELECT * FROM workflows WHERE id = ?').get(id);
      setLiveVersionTx(id, insertVersionTx(row, { fingerprint: FINGERPRINT }));
    });
    db.prepare('UPDATE workflows SET graph = ? WHERE id = ?').run(text(draft), id);
    return await fn();
  } finally {
    db.prepare('UPDATE workflows SET graph = ?, live_version_no = ? WHERE id = ?').run(stored.graph, stored.live_version_no ?? null, id);
    db.prepare('DELETE FROM workflow_revisions WHERE workflow_id = ? AND fingerprint = ?').run(id, FINGERPRINT);
    if (prevFlags === undefined) delete process.env.WORCA_FLAGS;
    else process.env.WORCA_FLAGS = prevFlags;
  }
}
