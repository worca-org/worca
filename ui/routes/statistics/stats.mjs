import { brokerEnabled, brokerUsageSummary, foldUsageByPerson } from '../../../src/core/broker-client.mjs';
import { getStats, reviewQuality } from '../../../src/core/stats.mjs';
import { badRequest, sendError } from '../http.mjs';

export function register(app, ctx) {
app.get('/api/stats', async (req, res) => {
  const str = (v) => (typeof v === 'string' && v ? v : null);
  let stats;
  try {
    const q = req.query;
    stats = getStats({
      range: str(q.range) || 'month',
      from: str(q.from), to: str(q.to),
      filter: { tags: q.tag == null ? [] : [].concat(q.tag), person: str(q.person) },
      groupBy: str(q.groupBy),
      tagKeys: q.byTag === '1' ? (q.tagKey == null ? [] : [].concat(q.tagKey)) : null,
      report: q.report === '1',
    });
  } catch (err) {
    if (err instanceof RangeError) return badRequest(res, err.message);
    return sendError(res, err);
  }
  if (brokerEnabled() && !stats.filtered) stats.byPerson = await statsByPerson(stats.windowStartMs, stats.windowEndMs);
  res.json(stats);
});

app.get('/api/stats/review-quality', (req, res) => {
  const ms = (v, fallback) => (v == null || v === '' ? fallback : typeof v === 'string' && /^\d{1,15}$/.test(v) ? Number(v) : NaN);
  const startMs = ms(req.query.startMs, 0);
  const endMs = ms(req.query.endMs, Date.now() + 1);
  if (!Number.isInteger(startMs) || !Number.isInteger(endMs) || endMs <= startMs) {
    return badRequest(res, 'startMs and endMs must be whole milliseconds with startMs before endMs');
  }
  try {
    res.json({ startMs, endMs, ...reviewQuality(startMs, endMs) });
  } catch (err) {
    console.error('[stats] review quality:', err);
    res.status(500).json({ error: 'review quality unavailable' });
  }
});

async function statsByPerson(startMs, endMs) {
  try {
    const { rows } = await brokerUsageSummary({
      since: Number.isFinite(startMs) ? new Date(startMs).toISOString() : undefined,
      until: Number.isFinite(endMs) ? new Date(endMs).toISOString() : undefined,
    });
    return { people: foldUsageByPerson(rows) };
  } catch (err) {
    return { error: err && err.message ? err.message : String(err) };
  }
}
}
