// ui/routes/shape/story-edit.mjs — the Story's write route (flag shaperSmallRuns): POST /api/shape/pipelines/:pid/story
// changes a part, removes it, or has Refiner fill the open parts again, while that pipeline's live run has its first
// step (care-1) open with a story. Body `{ revision, action: 'change'|'remove'|'fill', id?, text?, seen? }`. Only the run's
// starter may edit (any viewer on a local deployment). The engine applies the edit (applyStoryEdit, fillStoryEdit);
// this route finds the run, authorizes, reads the sent message again (a fill needs it; a change or removal passes it,
// null when it is gone, so the feature is sized again) and maps codes. Off, the route is 404.
import { requireFlag } from '../../../src/core/flags.mjs';
import { pinsPersonKey } from '../../../src/core/settings.mjs';
import { findRunLinksByPipeline, listMessages } from '../../../src/core/ask/store.mjs';
import { GUIDE_CHECK_IDS } from '../../../src/shared/prompt-check/assessment.mjs';
import { storySourceOf } from '../../../src/shared/shape/story.mjs';
import { askViewer, runs } from '../../server.mjs';

const ERRORS = Object.freeze({
  STORY_NOT_OPEN: [409, 'This story can no longer be changed.'],
  STORY_NOT_YOURS: [403, 'Only the person who started this run can change its story.'],
  BAD_STORY_EDIT: [400, 'That change cannot be made.'],
  STORY_SOURCE_GONE: [409, 'The message this story was read from is gone.'],
  STORY_STALE: [409, 'The story changed · it is shown as it is now.'],
  STORY_FILL_REFUSED: [409, 'Refiner could not fill it in · try again.'],
  STORY_EDIT_FAILED: [500, 'That did not work. Try again.'],
});
const ACTIONS = new Set(['change', 'remove', 'fill']);

function refuse(res, code, extra = {}) {
  const [status, message] = ERRORS[code] || ERRORS.STORY_EDIT_FAILED;
  return res.status(status).json({ error: { code: ERRORS[code] ? code : 'STORY_EDIT_FAILED', message, ...extra } });
}

/** The frame version the client's card was drawn from: a non-negative whole number or "N.M", else undefined. It only
 *  gates the start version of the answer, never the edit, so any other value is dropped, not refused. */
function seenOf(v) {
  if (Number.isInteger(v) && v >= 0) return v;
  if (typeof v === 'string' && /^\d+\.\d+$/.test(v)) return v;
  return undefined;
}

/** The body as an edit, or null: a positive whole revision, a known action, a story part id for change and remove,
 *  a string text for change, and the card's `seen` frame version when it is readable. */
function editOf(body) {
  const b = body && typeof body === 'object' ? body : {};
  if (!Number.isInteger(b.revision) || b.revision < 1 || !ACTIONS.has(b.action)) return null;
  if (b.action === 'fill') return { revision: b.revision, action: 'fill' };
  if (!GUIDE_CHECK_IDS.includes(b.id)) return null;
  const seen = seenOf(b.seen);
  const seenPart = seen === undefined ? {} : { seen };
  if (b.action === 'remove') return { revision: b.revision, action: 'remove', id: b.id, ...seenPart };
  if (typeof b.text !== 'string') return null;
  return { revision: b.revision, action: 'change', id: b.id, text: b.text, ...seenPart };
}

/** The sent message the story was read from, read again from the run's own chat link (exact pipeline ids only), or
 *  null when the chat, the card or the message is gone. */
function sourceTextOf(entry) {
  // Two id forms: the harness's own pipeline id, then the runs-map entry's pipelineId when it differs.
  const own = entry.orch.pipeline?.id;
  let links = findRunLinksByPipeline(own);
  if (links.length === 0 && entry.pipelineId !== own) links = findRunLinksByPipeline(entry.pipelineId);
  const link = links.find((l) => l.cardId);
  if (!link) return null;
  return storySourceOf(listMessages(link.threadId), link.cardId)?.text ?? null;
}

export function register(app) {
  app.post('/api/shape/pipelines/:pid/story', requireFlag('shaperSmallRuns'), async (req, res) => {
    try {
      const entry = [...runs.values()].find((e) => e?.pipelineId === req.params.pid);
      const orch = entry?.orch;
      const pq = entry?.pendingQuestion;
      if (!orch || typeof orch.applyStoryEdit !== 'function' || pq?.id !== 'care-1' || !pq.care?.story) return refuse(res, 'STORY_NOT_OPEN');
      const viewer = askViewer(req);
      if (viewer != null) {
        const starter = orch._runStarter();
        if (!starter || pinsPersonKey(viewer) !== pinsPersonKey(starter)) return refuse(res, 'STORY_NOT_YOURS');
      }
      const edit = editOf(req.body);
      if (!edit) return refuse(res, 'BAD_STORY_EDIT');
      let out;
      if (edit.action === 'fill') {
        const text = sourceTextOf(entry);
        if (text == null) return refuse(res, 'STORY_SOURCE_GONE');
        out = await orch.fillStoryEdit({ base: edit.revision, text });
      } else {
        // A chat that cannot be read gives no text: the edit applies and the feature is not sized again.
        let text = null;
        try { text = sourceTextOf(entry); } catch { text = null; }
        out = await orch.applyStoryEdit({ base: edit.revision, edit: { kind: edit.action, id: edit.id, text: edit.text }, text, seen: edit.seen });
      }
      if (out?.ok) {
        return res.json({
          ok: true, revision: out.story.revision,
          ...(out.startVersion !== undefined ? { version: out.startVersion } : {}),
          ...(edit.action === 'fill' ? { filled: out.filled } : {}),
        });
      }
      if (out?.code === 'STORY_NOTHING_FILLED') return res.json({ ok: true, filled: 0 });
      if (out?.code === 'STORY_FILL_REFUSED') return refuse(res, 'STORY_FILL_REFUSED', { reason: out.reason });
      return refuse(res, out?.code);
    } catch {
      if (!res.headersSent) refuse(res, 'STORY_EDIT_FAILED');
    }
  });
}
