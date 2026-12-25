// test/helpers/early-leave.mjs — a person who leaves a page while the server still opens the file it is about to send.
// The browser closes the connection, and only then does the route get its open file: nobody is there to read it, so the
// route itself must close it. An open one is closed by garbage collection, which ends the whole server from Node 26 on.
import http from 'node:http';
import { watchOpens } from './fs-gate.mjs';
import { waitFor } from './wait.mjs';

/**
 * GETs `path` of `srv` and leaves once the server has opened the file that `match(its path)` picks, before the route gets it.
 * @param {import('node:http').Server} srv listening
 * @param {string} path
 * @param {(file: string) => boolean} match
 * @returns {Promise<{ opened: number, leftOpen: number }>} how many files the route got, and how many it did not close
 */
export async function leaveWhileOpening(srv, path, match) {
  const gone = new Promise((resolve) => srv.once('request', (_req, res) => res.once('close', resolve)));
  let req = null;
  const files = watchOpens(match, () => { req.destroy(); return gone; });
  try {
    req = http.get({ host: '127.0.0.1', port: srv.address().port, path, agent: false });
    req.on('error', () => {});   // it hangs up itself
    await waitFor(() => files.opened);
    await gone;
    await waitFor(() => !files.leftOpen, { timeout: 5000 }).catch(() => {});
    return { opened: files.opened, leftOpen: files.leftOpen };
  } finally { await files.stop(); }
}
