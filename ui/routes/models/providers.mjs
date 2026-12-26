import { currentBillTo } from '../../../src/core/billing.mjs';
import { providersState, testProviderConnection } from '../../../src/core/bridge/provider-ops.mjs';
import { freeDailyStatus } from '../../../src/core/openrouter-free.mjs';
import { testSpeech } from '../../../src/core/speech.mjs';
import { errorResponse } from '../http.mjs';

export function register(app, ctx) {
app.get('/api/openrouter/free-daily', async (req, res) => {
  try {
    res.json(await freeDailyStatus({ person: currentBillTo(), force: req.query.refresh === '1' }));
  } catch (err) {
    res.status(500).json({ enabled: false, ...errorResponse(err).body });
  }
});

app.post('/api/providers/speech/test', async (req, res) => {
  const b = req.body || {};
  res.json(await testSpeech(typeof b.kind === 'string' ? b.kind : '', b));
});

app.get('/api/providers', async (req, res) => {
  res.json(await providersState({ quota: req.query.quota === '1' }));
});

app.post('/api/providers/openrouter/test', async (req, res) => {
  const b = req.body || {};
  res.json(await testProviderConnection('openrouter', typeof b.apiKey === 'string' ? { apiKey: b.apiKey } : {}));
});

app.post('/api/providers/:name/test', async (req, res) => {
  const b = req.body || {};
  res.json(await testProviderConnection(req.params.name, {
    baseUrl: typeof b.baseUrl === 'string' ? b.baseUrl : '',
    ...(typeof b.apiKey === 'string' ? { apiKey: b.apiKey } : {}),
  }));
});
}
