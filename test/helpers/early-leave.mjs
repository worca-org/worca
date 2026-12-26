import http from 'node:http';
import { watchOpens } from './fs-gate.mjs';
import { waitFor } from './wait.mjs';

export async function leaveWhileOpening(srv, path, match) {
  const gone = new Promise((resolve) => srv.once('request', (_req, res) => res.once('close', resolve)));
  let req = null;
  const files = watchOpens(match, () => { req.destroy(); return gone; });
  try {
    req = http.get({ host: '127.0.0.1', port: srv.address().port, path, agent: false });
    req.on('error', () => {});
    await waitFor(() => files.opened);
    await gone;
    await waitFor(() => !files.leftOpen, { timeout: 5000 }).catch(() => {});
    return { opened: files.opened, leftOpen: files.leftOpen };
  } finally { await files.stop(); }
}
