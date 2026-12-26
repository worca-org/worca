import { pipeline } from 'node:stream';

export function sendStream(stream, res) {
  try {
    pipeline(stream, res, () => {});
  } catch {
    stream.on('error', () => {});
    stream.destroy();
  }
}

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
    if (req.method === 'HEAD' || size === 0) { res.end(); return; }
    streaming = true;
    streamHandle(fh, res, { start, end });
  } finally {
    if (!streaming) await fh.close().catch(() => {});
  }
}
