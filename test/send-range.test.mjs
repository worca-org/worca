// test/send-range.test.mjs
// The one sender of an open file by byte range (src/core/stream-handle.mjs sendRange), which the artifact, answer file,
// design preview and design sound routes share: what each Range gets, which headers go out with it, and that the file
// handle is closed on every path (a handle garbage collection closes ends the server). And sendStream under it.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { open } from 'node:fs/promises';
import { createReadStream, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import express from 'express';
import { appServer } from './helpers/app-server.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { waitFor } from './helpers/wait.mjs';

const BYTES = Buffer.from('0123456789');
const NAMED = { 'Content-Type': 'text/plain', 'X-Name': 'ten.txt' };
const handles = [];
let srv, port, dir;

before(async () => {
  dir = tmpDir('worca-send-range-');
  writeFileSync(join(dir, 'ten'), BYTES);
  writeFileSync(join(dir, 'none'), '');
  const app = express();
  app.get('/:file', async (req, res) => {
    const { sendRange } = await import('../src/core/stream-handle.mjs');
    const fh = await open(join(dir, req.params.file));
    const seen = { closes: 0, reads: 0 };
    const close = fh.close.bind(fh);
    fh.close = () => { seen.closes++; return close(); };
    const read = fh.createReadStream.bind(fh);
    fh.createReadStream = (opts) => { seen.reads++; return read(opts); };
    handles.push({ fh, seen });
    const { size } = await fh.stat();
    res.set('X-Always', 'yes');
    return sendRange(req, res, fh, { size, headers: NAMED });
  });
  app.use((err, req, res, next) => { res.status(500).json({ error: String(err) }); });
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
});
after(() => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r); }));

const hit = (path, { range, method = 'GET' } = {}) => new Promise((resolve, reject) => {
  http.request({ host: '127.0.0.1', port, path, method, agent: false, headers: range ? { range } : {} }, (res) => {
    const parts = [];
    res.on('data', (c) => parts.push(c));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
  }).on('error', reject).end();
});
/** [status, Content-Range, Content-Length, body, the file's own headers were sent] */
const row = (r) => [r.status, r.headers['content-range'] ?? null, r.headers['content-length'] ?? null, String(r.body), r.headers['x-name'] === 'ten.txt'];

test('sendRange: the whole file, one range, several ranges and a range it cannot give', async () => {
  const whole = [200, null, '10', '0123456789', true];
  assert.deepEqual(row(await hit('/ten')), whole);
  assert.deepEqual(row(await hit('/ten', { range: 'bytes=2-4' })), [206, 'bytes 2-4/10', '3', '234', true]);
  assert.deepEqual(row(await hit('/ten', { range: 'bytes=7-' })), [206, 'bytes 7-9/10', '3', '789', true]);
  assert.deepEqual(row(await hit('/ten', { range: 'bytes=-2' })), [206, 'bytes 8-9/10', '2', '89', true]);
  assert.deepEqual(row(await hit('/ten', { range: 'bytes=0-3,2-5' })), [206, 'bytes 0-5/10', '6', '012345', true], 'ranges that touch are one');
  for (const range of ['bytes=0-1,5-6', 'items=0-1', 'bytes']) assert.deepEqual(row(await hit('/ten', { range })), whole, range);
  const past = await hit('/ten', { range: 'bytes=10-' });
  assert.deepEqual(row(past), [416, 'bytes */10', '0', '', false], 'a refusal carries no header that names the file');
  assert.equal(past.headers['content-type'], undefined);
  assert.equal(past.headers['x-always'], 'yes', 'what the caller set first goes out with a refusal too');
  assert.equal(past.headers['accept-ranges'], 'bytes');
});

test('sendRange: HEAD sends the same headers and no body', async () => {
  assert.deepEqual(row(await hit('/ten', { method: 'HEAD' })), [200, null, '10', '', true]);
  assert.deepEqual(row(await hit('/ten', { method: 'HEAD', range: 'bytes=2-4' })), [206, 'bytes 2-4/10', '3', '', true]);
});

test('sendRange: an empty file is a whole empty answer, and any range of it is refused', async () => {
  assert.deepEqual(row(await hit('/none')), [200, null, '0', '', true]);
  for (const range of ['bytes=0-', 'bytes=0-3', 'bytes=-5', 'bytes']) assert.deepEqual(row(await hit('/none', { range })), [416, 'bytes */0', '0', '', false], range);
});

test('sendRange closes the file on every path, and one with no body to send once and unread', async () => {
  await waitFor(() => handles.every(({ fh }) => fh.fd === -1), { timeout: 5000 });
  handles.length = 0;
  await hit('/ten', { method: 'HEAD' });
  await hit('/none');
  await hit('/ten', { range: 'bytes=99-' });
  await waitFor(() => handles.every(({ fh }) => fh.fd === -1), { timeout: 5000 });
  assert.deepEqual(handles.map(({ seen }) => seen), Array(3).fill({ closes: 1, reads: 0 }));
});

test('sendStream: a file sent into a response that is gone is closed, and one that then fails to open ends nothing', async () => {
  const { sendStream } = await import('../src/core/stream-handle.mjs');
  const res = new PassThrough();
  res.destroy();
  await once(res, 'close');
  for (const name of ['ten', 'not-there']) {
    const stream = createReadStream(join(dir, name));
    sendStream(stream, res);
    await waitFor(() => stream.closed, { timeout: 5000 });
    assert.equal(stream.fd, null, name);
  }
});
