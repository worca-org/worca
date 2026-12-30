export function mergeLogBatch(existing, batch, max) {
  const out = [];
  let i = 0;
  for (const rec of existing) {
    if (typeof rec.seq === 'number') while (i < batch.length && batch[i].seq <= rec.seq) out.push(batch[i++]);
    out.push(rec);
  }
  while (i < batch.length) out.push(batch[i++]);
  return out.length > max ? out.slice(-max) : out;
}
