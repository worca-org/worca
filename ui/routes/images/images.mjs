import { patchImages, providersState } from '../../../src/core/bridge/provider-ops.mjs';
import { imagesState, testImages } from '../../../src/core/images.mjs';
import { badRequest } from '../http.mjs';

export function register(app, ctx) {
app.get('/api/images', (_req, res) => {
  res.json(imagesState());
});

app.patch('/api/providers/images', async (req, res) => {
  try {
    await patchImages(req.body || {});
    ctx.emitChanged('settings-changed');
    res.json(await providersState());
  } catch (err) {
    return badRequest(res, err && err.message ? err.message : String(err));
  }
});

app.post('/api/images/test', async (req, res) => {
  res.json(await testImages(req.body || {}));
});
}
