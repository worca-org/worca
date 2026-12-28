import { FlagError, listFlags, setFlags } from '../../../src/core/flags.mjs';
import { sendError } from '../http.mjs';

export function register(app, ctx) {
const flagsPayload = () => ({
  flags: listFlags().map((f) => ({ ...f, docsUrl: f.docs && ctx.APP_REPO_URL ? `${ctx.APP_REPO_URL}/blob/dev/${f.docs}` : null })),
});
app.get('/api/flags', (_req, res) => res.json(flagsPayload()));
app.patch('/api/flags', async (req, res) => {
  try {
    await setFlags(req.body);
    return res.json(flagsPayload());
  } catch (err) {
    if (err instanceof FlagError && err.code === 'locked') return res.status(409).json({ error: err.message, code: 'locked', key: err.key });
    if (err instanceof FlagError) return res.status(400).json({ error: err.message, ...(err.key ? { key: err.key } : {}) });
    return sendError(res, err);
  }
});
}
