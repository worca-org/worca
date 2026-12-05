// ui/public/log-batch.mjs
// Lazy run logs. A page that loads subscribes to every live run WITHOUT its log lines (ui/server.mjs replayEntry
// `logs: false`) and drops their live `log` frames, until it shows the run and asks: the server answers with every
// buffered line as one `log-batch` frame. Lines the page made meanwhile from other frames (an artifact line, an
// exec line) are already in r.logLines; this puts the batch's lines between them by frame seq.
// Pure: no DOM.

/**
 * Merge a batch of log records (ordered by `seq`) into a run's existing records (ordered as shown).
 * An existing record with a `seq` keeps every batch record older than it before it; one without (a line the page
 * wrote itself, say a failed answer) stays where it is. The newest `max` records are kept.
 * @param {Array<{seq?: number}>} existing
 * @param {Array<{seq: number}>} batch
 * @param {number} max
 */
export function mergeLogBatch(existing, batch, max) {
  const out = [];
  let i = 0;
  for (const rec of existing) {
    if (rec && typeof rec.seq === 'number') {
      while (i < batch.length && batch[i].seq < rec.seq) out.push(batch[i++]);
      if (i < batch.length && batch[i].seq === rec.seq) i++;   // the same frame twice: keep the one already shown
    }
    out.push(rec);
  }
  while (i < batch.length) out.push(batch[i++]);
  return out.length > max ? out.slice(-max) : out;
}
