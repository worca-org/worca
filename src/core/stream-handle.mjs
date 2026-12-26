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

// Why: The file is closed here: a second close in the caller cuts the answer off.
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
