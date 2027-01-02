const timeOf = (rec) => new Date(rec.ts).getTime();
const madeBefore = (a, b) => typeof b.seq === 'number' && a.seq <= b.seq;
const loggedBefore = (a, b) => timeOf(a) <= timeOf(b);

export const mergeLogBatch = (existing, batch, max) => mergeLines(existing, batch, max, madeBefore);
export const mergeSavedLog = (existing, saved, max) => mergeLines(existing, saved, max, loggedBefore);

function mergeLines(existing, batch, max, before) {
  const out = [];
  let i = 0;
  for (const rec of existing) {
    while (i < batch.length && before(batch[i], rec)) out.push(batch[i++]);
    out.push(rec);
  }
  while (i < batch.length) out.push(batch[i++]);
  return out.length > max ? out.slice(-max) : out;
}
