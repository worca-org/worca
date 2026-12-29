import { resolveIdentity } from '../../../src/core/identity.mjs';
import { sendError } from '../http.mjs';

export function register(app, ctx) {
const answering = (work) => async (req, res) => {
  try {
    const { status, body } = await work(req);
    res.status(status).json(body);
  } catch (err) { sendError(res, err); }
};
const editing = (edit) => answering((req) => ctx.editMemory(edit, req.body, req.params.id));

app.get('/api/memory', answering((req) => ctx.memoryForPage(req.query.project)));
app.post('/api/memory/lines', editing('add'));
app.patch('/api/memory/lines/:id', editing('change'));
app.delete('/api/memory/lines/:id', editing('forget'));
app.post('/api/memory/lines/:id/back', editing('back'));
app.post('/api/memory/scan', answering((req) => ctx.startMemoryScan(req.body, { caller: resolveIdentity(req) })));
}
