// ui/routes/shape/note-answers.mjs — Shaper small runs, slice 15 (flag shaperSmallRuns, docs/shape-it-first.md): a person
// answers one of the Verifier's notes on the check they read: Accept, Fix now or Later. The only caller of answerFinding:
// Away mode, --yes, the PR auto-finisher and the settle hooks never answer a note. A refusal writes nothing.
import { actorOf } from '../../../src/core/identity.mjs';
import { featureView } from '../../../src/core/shape/features.mjs';
import { shaperSmallRunsOn } from '../../../src/core/shape/small-runs.mjs';
import { answerFinding } from '../../../src/core/shape/verifier.mjs';
import { SHIP_LOCK } from '../../../src/core/shape/ship-lock.mjs';
import { prAutoFinisher } from '../../../src/core/pr-auto-finish.mjs';
import { broadcastFeature, featureShipping, liveSliceOf } from '../../server.mjs';
import { isNoteAnswer, ANSWER_TEXT } from '../../../src/shared/shape/note-answers.mjs';

export function register(app) {
  app.post('/api/shape/features/:id/note-answer', (req, res) => {
    try {
      const id = String(req.params.id);
      const view = featureView(id, { live: liveSliceOf });
      if (!view) return res.status(404).json({ error: 'unknown feature' });
      if (!shaperSmallRunsOn()) return res.status(409).json({ code: 'FLAG_OFF', error: 'answers need the shaperSmallRuns flag' });
      if (!view.ship.smallRuns) return res.status(409).json({ code: 'NOT_SMALL_RUNS', error: 'this feature has no confirmed requirements' });
      if (view.ship.mode) return res.status(409).json({ error: 'the feature already shipped' });
      if (featureShipping(id)) return res.status(409).json({ error: 'this feature is already shipping' });
      const { checkAt, note, answer, onlyIfUnanswered } = req.body || {};
      const named = (v) => typeof v === 'string' && v.trim() !== '';
      if (!named(checkAt) || !named(note)) return res.status(400).json({ code: 'ANSWER_INVALID', error: ANSWER_TEXT.invalid });
      if (!isNoteAnswer(answer)) return res.status(400).json({ code: 'UNKNOWN_ANSWER', error: ANSWER_TEXT.unknown });
      const r = answerFinding(id, { checkAt, note, answer, onlyIfUnanswered: onlyIfUnanswered === true, by: actorOf(req) });
      if (!r.ok) return res.status(r.status).json(r.code ? { code: r.code, error: r.error } : { error: r.error });
      if (r.fresh) {
        broadcastFeature(id);
        void prAutoFinisher()?.onAcceptanceChanged(id);   // a feature whose one PR waited for this note opens it now
      }
      res.json({ smallRuns: featureView(id, { live: liveSliceOf }).ship.smallRuns });
    } catch (err) {
      if (res.headersSent) return;
      // A Ship that started after the gate above: the writer's lock refusal (409 SHIPPING).
      if (err && err.code === SHIP_LOCK.code) return res.status(409).json({ code: SHIP_LOCK.code, error: SHIP_LOCK.error });
      res.status(500).json({ error: err && err.message ? err.message : String(err) });
    }
  });
}
