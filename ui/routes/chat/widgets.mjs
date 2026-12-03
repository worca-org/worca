// ui/routes/chat/widgets.mjs — feature "chat" (docs/chat.md): a chat's widget column (plan 01 C7, README S8). GET reads
// the column; POST folds or hides one widget. Behind the Labs flag `chatWidgets` (404 while off); the owner check is the
// thread middleware's in ui/server.mjs. Every change, and only a change, sends `{ type: 'ask-widgets', threadId, rev }`:
// no payload, the page reads the column again.
import { getThread as askGetThread } from '../../../src/core/ask/store.mjs';
import { requireFlag } from '../../../src/core/flags.mjs';
import { ChatWidgetsError, readWidgetDoc, setWidgetFolded, setWidgetHidden } from '../../../src/core/chat-widgets/store.mjs';
import { chatWidgetsOn } from '../../../src/core/chat-widgets/flag.mjs';
import { WIDGET_ID_RE } from '../../../src/shared/chat-widgets/check.mjs';
import { askIdParam, broadcast } from '../../server.mjs';

const BAD_BODY = 'send { folded: true or false } or { hidden: true or false }';

/** The thread of the request, or null once a 400 or 404 is answered. */
function threadOf(req, res) {
  const threadId = askIdParam(res, req.params.id, 'thread');
  if (!threadId) return null;
  if (!askGetThread(threadId)) { res.status(404).json({ error: 'thread not found' }); return null; }
  return threadId;
}

/** `{ folded: boolean }` or `{ hidden: boolean }`, exactly; else null. */
function changeOf(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  if (keys.length !== 1 || (keys[0] !== 'folded' && keys[0] !== 'hidden') || typeof body[keys[0]] !== 'boolean') return null;
  return { key: keys[0], value: body[keys[0]] };
}

export function register(app) {
app.use('/api/ask/threads/:id/widgets', requireFlag('chatWidgets'));

app.get('/api/ask/threads/:id/widgets', (req, res) => {
  const threadId = threadOf(req, res);
  if (!threadId) return;
  const doc = readWidgetDoc(threadId);
  res.json({ rev: doc.rev, widgets: doc.widgets, folded: doc.folded, hidden: doc.hidden.map((h) => h.id), holds: doc.holds });
});

app.post('/api/ask/threads/:id/widgets/:widgetId', (req, res) => {
  const threadId = threadOf(req, res);
  if (!threadId) return;
  const widgetId = req.params.widgetId;
  if (typeof widgetId !== 'string' || !WIDGET_ID_RE.test(widgetId)) return res.status(400).json({ error: 'invalid widget id' });
  const change = changeOf(req.body);
  if (!change) return res.status(400).json({ error: BAD_BODY });
  let out;
  try {
    out = change.key === 'folded' ? setWidgetFolded(threadId, widgetId, change.value) : setWidgetHidden(threadId, widgetId, change.value);
  } catch (e) {
    if (e instanceof ChatWidgetsError && e.code === 'NO_THREAD') return res.status(404).json({ error: 'thread not found' });
    throw e;
  }
  if (out.error === 'gone') return res.status(409).json({ error: 'gone' });
  if (out.changed && chatWidgetsOn()) broadcast({ type: 'ask-widgets', threadId, rev: out.doc.rev });
  res.json({ rev: out.doc.rev });
});
}
