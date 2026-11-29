// ui/routes/shape/note-fix-runs.mjs — Shaper small runs, slice 16 (flag shaperSmallRuns, docs/shape-it-first.md): a person
// adds the fix run of each named Verifier note on Fix now that has none yet, after the last run. The only caller of
// addNoteFixRuns: Away mode, --yes, the PR auto-finisher and the settle hooks never add a note's fix run. A refusal writes
// nothing; a repeat adds nothing.
import { actorOf } from '../../../src/core/identity.mjs';
import { featureView } from '../../../src/core/shape/features.mjs';
import { shaperSmallRunsOn } from '../../../src/core/shape/small-runs.mjs';
import { addNoteFixRuns } from '../../../src/core/shape/verifier.mjs';
import { runNow } from '../../../src/core/shape/changes.mjs';
import { SHIP_LOCK } from '../../../src/core/shape/ship-lock.mjs';
import { broadcastFeature, emitChanged, featureShipping, liveSliceOf, schedulerTick } from '../../server.mjs';
import { FIX_TEXT } from '../../../src/shared/shape/note-answers.mjs';

const NOTES_MAX = 32;
const named = (v) => typeof v === 'string' && v.trim() !== '';

export function register(app) {
  app.post('/api/shape/features/:id/note-fix-runs', async (req, res) => {
    try {
      const id = String(req.params.id);
      const view = featureView(id, { live: liveSliceOf });
      if (!view) return res.status(404).json({ error: 'unknown feature' });
      if (!shaperSmallRunsOn()) return res.status(409).json({ code: 'FLAG_OFF', error: 'fix runs need the shaperSmallRuns flag' });
      if (!view.ship.smallRuns) return res.status(409).json({ code: 'NOT_SMALL_RUNS', error: 'this feature has no confirmed requirements' });
      if (view.ship.mode) return res.status(409).json({ error: 'the feature already shipped' });
      if (featureShipping(id)) return res.status(409).json({ error: 'this feature is already shipping' });
      const { checkAt, notes } = req.body || {};
      if (!named(checkAt) || !Array.isArray(notes) || notes.length < 1 || notes.length > NOTES_MAX || !notes.every(named)) {
        return res.status(400).json({ code: 'FIX_INVALID', error: FIX_TEXT.invalid });
      }
      const by = actorOf(req);
      const r = addNoteFixRuns(id, { checkAt, notes, by });
      if (!r.ok) return res.status(r.status).json(r.code ? { code: r.code, error: r.error } : { error: r.error });
      if (r.fresh) {
        // D13: each fix run starts now, past "Ask me before each run", as the Verifier's gap runs do. The finisher is not
        // woken: the feature is no longer ready, and the settle path checks it again once the runs finish.
        for (const a of r.added) runNow(a.ticketId, by);
        emitChanged('schedules-changed', 'created');
        await schedulerTick();                                  // best effort: null while a tick is busy
        broadcastFeature(id);
      }
      res.json({ smallRuns: featureView(id, { live: liveSliceOf }).ship.smallRuns, added: r.added.map(({ note, index }) => ({ note, index })) });
    } catch (err) {
      if (res.headersSent) return;
      // A Ship that started after the gate above: the writer's lock refusal (409 SHIPPING).
      if (err && err.code === SHIP_LOCK.code) return res.status(409).json({ code: SHIP_LOCK.code, error: SHIP_LOCK.error });
      console.error('note-fix-runs:', err && err.message ? err.message : String(err));
      res.status(500).json({ error: 'could not add the fix runs' });
    }
  });
}
