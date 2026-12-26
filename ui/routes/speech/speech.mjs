import { providersState } from '../../../src/core/bridge/provider-ops.mjs';
import { speechAssetStore } from '../../../src/core/speech-assets.mjs';
import { speechState, synthesize, transcribe } from '../../../src/core/speech.mjs';
import express from 'express';
import { badRequest, sendMapped } from '../http.mjs';

export function register(app, ctx) {
const speechFail = (res, err) => sendMapped(res, err, err && err.status ? err.status : 502);

app.get('/api/speech', (_req, res) => {
  let downloaded = { stt: false, tts: false };
  try { downloaded = speechAssetStore().downloaded(); } catch {}
  res.json({ ...speechState(), downloaded });
});

app.delete('/api/speech/cache', async (_req, res) => {
  try {
    const bytes = speechAssetStore().clear();
    res.json({ removed: bytes, providers: await providersState() });
  } catch (err) {
    sendMapped(res, err, err && err.status === 409 ? 409 : 500);
  }
});

app.post('/api/speech/transcribe', express.raw({ type: ['audio/wav', 'audio/x-wav', 'audio/wave'], limit: '25mb' }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return badRequest(res, 'send the utterance as an audio/wav body');
  const ctrl = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ctrl.abort(); });
  try {
    res.json(await transcribe({ audio: req.body, signal: ctrl.signal }));
  } catch (err) {
    if (!res.headersSent) speechFail(res, err);
  }
});

app.post('/api/speech/synthesize', async (req, res) => {
  const ctrl = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ctrl.abort(); });
  let up;
  try {
    up = await synthesize({ text: req.body && req.body.text, signal: ctrl.signal });
  } catch (err) {
    return speechFail(res, err);
  }
  res.status(200).set({ 'Content-Type': up.headers.get('content-type') || 'audio/wav', 'Cache-Control': 'no-store' });
  try {
    if (up.body) for await (const chunk of up.body) { if (res.destroyed) break; res.write(chunk); }
    res.end();
  } catch {
    // Why: end() would finish the answer normally, and the browser would play a cut-off reply as a whole one.
    res.destroy();
  }
});
}
