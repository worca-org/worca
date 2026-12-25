// Sending an open FileHandle as a response body. Since Node 26 a FileHandle that garbage collection closes is a fatal
// error (ERR_INVALID_STATE) instead of a deprecation warning, so a handle that is never closed takes the whole server
// down, at a moment GC picks.

import { pipeline } from 'node:stream';

/**
 * Sends `stream` into `res` and closes it on every path: when it ends, when it fails, and when the client goes away
 * mid-stream (`pipeline` destroys the source then; `Readable.pipe` would leave it paused forever). Into a response already
 * gone before the call (the client left while the caller awaited the file) `pipeline` sends nothing: from Node 24 on it
 * throws ERR_STREAM_UNABLE_TO_PIPE and leaves the source open, so the stream is destroyed here. Never throws.
 * @param {import('node:stream').Readable} stream
 * @param {import('node:stream').Writable} res
 * @returns {void}
 */
export function sendStream(stream, res) {
  try {
    pipeline(stream, res, () => {});
  } catch {
    stream.on('error', () => {});   // a file still being opened can fail after this, with nobody left to tell
    stream.destroy();
  }
}

/**
 * sendStream for the bytes `start`..`end` (inclusive) of an open FileHandle, by default the whole file up to where it ends
 * when the read gets there: a log that grows meanwhile goes out with what came, and an empty file is an empty answer. The
 * handle is handed over: from this call on the stream owns `fh` and closes it.
 * @param {import('node:fs/promises').FileHandle} fh
 * @param {import('node:stream').Writable} res
 * @param {{ start?: number, end?: number }} [range]
 * @returns {void}
 */
export function streamHandle(fh, res, { start = 0, end } = {}) {
  sendStream(fh.createReadStream({ start, end, autoClose: true }), res);
}

/**
 * Sends the open file `fh` of `size` bytes as the answer to `req`, honouring one byte range (express's `req.range`).
 * - no Range, a malformed one, or several that do not join into one: 200 and the whole file;
 * - one range: 206; a range the file does not have, or any range of an empty file: 416 with `Content-Range: bytes *\/<size>`;
 * - HEAD and an empty file: the headers and no body.
 * `headers` go out with 200 and 206 only, so a refusal never names or types the file: a header the 416 needs too is set
 * on `res` by the caller first, as is any check of its own (a 304, 412 or 413).
 * `fh` belongs to this function from the call on and is closed on every path: the caller closes it on a return or a throw
 * BEFORE the call and never after it (a second close cuts the stream, an open one ends the server).
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('node:fs/promises').FileHandle} fh
 * @param {{ size: number, headers?: Record<string, string> }} file
 * @returns {Promise<void>}
 */
export async function sendRange(req, res, fh, { size, headers = {} }) {
  let streaming = false;
  try {
    res.set('Accept-Ranges', 'bytes');
    const ranges = req.headers.range ? req.range(size, { combine: true }) : null;
    if (ranges === -1 || (ranges && size === 0)) {
      res.set('Content-Range', `bytes */${size}`);
      res.status(416).end();
      return;
    }
    let start = 0, end = size - 1, status = 200;
    if (Array.isArray(ranges) && ranges.type === 'bytes' && ranges.length === 1) {
      ({ start, end } = ranges[0]);
      status = 206;
      res.set('Content-Range', `bytes ${start}-${end}/${size}`);
    }
    res.status(status);
    res.set('Content-Length', String(size ? end - start + 1 : 0));
    res.set(headers);
    // A zero-byte file never streams: createReadStream({start: 0, end: -1}) throws ERR_OUT_OF_RANGE.
    if (req.method === 'HEAD' || size === 0) { res.end(); return; }
    streaming = true;
    streamHandle(fh, res, { start, end });
  } finally {
    if (!streaming) await fh.close().catch(() => {});
  }
}
