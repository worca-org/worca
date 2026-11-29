// ui/routes/shape/story-read.mjs — While Refiner reads (flag shaperSmallRuns): POST /api/shape/pipelines/:pid/story/skip
// ends the Refiner read in flight of that pipeline's live run, this once (no pref changes), and skipStoryReadsOf ends
// every read of a person who turned their Refiner switch off. Only the person whose message is read may end it.
// Off, the route is 404.
import { requireFlag } from '../../../src/core/flags.mjs';
import { pinsPersonKey } from '../../../src/core/settings.mjs';
import { askViewer, runs } from '../../server.mjs';

const reading = (entry) => entry?.orch?.state?.shaping?.storyReading === true;

export function register(app) {
  app.post('/api/shape/pipelines/:pid/story/skip', requireFlag('shaperSmallRuns'), (req, res) => {
    const person = askViewer(req);
    const entry = [...runs.values()].find((e) => e?.pipelineId === req.params.pid && reading(e));
    if (!entry || typeof entry.orch.skipStoryRead !== 'function') return res.json({ ok: true, skipped: false });
    if (entry.orch.skipStoryRead({ reader: person })) return res.json({ ok: true, skipped: true });
    if (reading(entry) && entry.orch._storyReading && entry.orch._storyReading.reader !== pinsPersonKey(person)) {
      return res.status(403).json({ error: { code: 'STORY_READ_NOT_YOURS', message: 'Only the person who sent the message can skip its read.' } });
    }
    res.json({ ok: true, skipped: false });
  });
}

/** Ends every live read of `person` (their Refiner switch was turned off). Returns how many were ended; never throws. */
export function skipStoryReadsOf(person) {
  let n = 0;
  try {
    for (const entry of runs.values()) {
      try {
        if (reading(entry) && entry.orch.skipStoryRead({ reader: person, by: 'switch' })) n += 1;
      } catch { /* one run's failure never stops the rest */ }
    }
  } catch { /* nothing to end */ }
  return n;
}
