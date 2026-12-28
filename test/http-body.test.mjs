import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { readBodyCapped } from '../src/core/http-body.mjs';
import { checkRows } from './helpers/rows.mjs';

function webStream(chunks) {
  const seen = { pulls: 0, cancelled: false };
  let i = 0;
  const stream = new ReadableStream({
    pull(c) {
      if (i >= chunks.length) { c.close(); return; }
      seen.pulls += 1;
      c.enqueue(chunks[i++]);
    },
    cancel() { seen.cancelled = true; },
  }, { highWaterMark: 0 });
  return { stream, seen };
}

function iterable(chunks) {
  const seen = { pulls: 0, returned: false };
  let i = 0;
  const body = {
    [Symbol.asyncIterator]() {
      return {
        next: async () => (i < chunks.length ? (seen.pulls += 1, { done: false, value: chunks[i++] }) : { done: true, value: undefined }),
        return: async () => { seen.returned = true; return { done: true, value: undefined }; },
      };
    },
  };
  return { body, seen };
}

const bytes = (n, fill = 0x61) => new Uint8Array(n).fill(fill);

test('readBodyCapped: every body shape, the cap, truncation and a stop', async () => {
  await checkRows([
    { name: 'a web stream under the cap is read whole', run: async () => {
      const { stream, seen } = webStream([bytes(3), bytes(4, 0x62)]);
      const r = await readBodyCapped(stream, 10);
      assert.deepEqual({ text: r.buf.toString('latin1'), tooBig: r.tooBig, truncated: r.truncated }, { text: 'aaabbbb', tooBig: false, truncated: false });
      assert.ok(Buffer.isBuffer(r.buf));
      assert.equal(seen.cancelled, false);
    } },
    { name: 'exactly the cap is not too big', run: async () => {
      const r = await readBodyCapped(webStream([bytes(5), bytes(5)]).stream, 10);
      assert.equal(r.tooBig, false);
      assert.equal(r.buf.length, 10);
    } },
    { name: 'a web stream past the cap answers tooBig, cancelled at the chunk that passed it', run: async () => {
      const { stream, seen } = webStream([bytes(4), bytes(4), bytes(4), bytes(4), bytes(4)]);
      const r = await readBodyCapped(stream, 10);
      assert.equal(r.tooBig, true);
      assert.equal(r.truncated, false);
      assert.equal(seen.pulls, 3, 'no chunk is pulled after the one that passed the cap');
      assert.equal(seen.cancelled, true);
    } },
    { name: 'an async iterable is read; past the cap its iterator is returned', run: async () => {
      const ok = iterable([Buffer.from('ab'), Buffer.from('cd')]);
      const whole = await readBodyCapped(ok.body, 10);
      assert.equal(whole.buf.toString(), 'abcd');
      assert.equal(ok.seen.returned, false);
      const big = iterable([bytes(6), bytes(6), bytes(6)]);
      const r = await readBodyCapped(big.body, 10);
      assert.equal(r.tooBig, true);
      assert.equal(big.seen.pulls, 2);
      assert.equal(big.seen.returned, true);
    } },
    { name: 'no body is an empty buffer', run: async () => {
      for (const body of [null, undefined]) {
        const r = await readBodyCapped(body, 10);
        assert.ok(Buffer.isBuffer(r.buf));
        assert.deepEqual([r.buf.length, r.tooBig, r.truncated], [0, false, false]);
      }
    } },
    { name: 'string and Uint8Array chunks count in bytes', run: async () => {
      const r = await readBodyCapped(iterable(['é', new Uint8Array([0x21]), Buffer.from('?')]).body, 4);
      assert.equal(r.buf.toString('utf8'), 'é!?');
      assert.equal(r.tooBig, false);
      const over = await readBodyCapped(iterable(['éé', '!']).body, 4);
      assert.equal(over.tooBig, true, 'two two-byte characters fill the cap; one more byte passes it');
    } },
    { name: 'a declared length over the cap answers tooBig before any read, and cancels the body', run: async () => {
      const { stream, seen } = webStream([bytes(2)]);
      const r = await readBodyCapped(stream, 10, { declaredLength: 11 });
      assert.equal(r.tooBig, true);
      assert.equal(seen.pulls, 0);
      assert.equal(seen.cancelled, true);
      const it = iterable([bytes(2)]);
      assert.equal((await readBodyCapped(it.body, 10, { declaredLength: 11 })).tooBig, true);
      assert.deepEqual([it.seen.pulls, it.seen.returned], [0, true]);
    } },
    { name: 'a declared length is not trusted: a short declaration still stops at the cap', run: async () => {
      const { stream, seen } = webStream([bytes(8), bytes(8)]);
      const r = await readBodyCapped(stream, 10, { declaredLength: 4 });
      assert.equal(r.tooBig, true);
      assert.equal(seen.cancelled, true);
      assert.equal((await readBodyCapped(webStream([bytes(2)]).stream, 10, { declaredLength: Number.NaN })).tooBig, false);
    } },
    { name: 'truncate keeps exactly the cap, part of the last chunk too, and releases the body', run: async () => {
      const { stream, seen } = webStream([Buffer.from('abcd'), Buffer.from('efgh'), Buffer.from('ijkl')]);
      const r = await readBodyCapped(stream, 6, { truncate: true });
      assert.deepEqual({ text: r.buf.toString(), tooBig: r.tooBig, truncated: r.truncated }, { text: 'abcdef', tooBig: false, truncated: true });
      assert.equal(seen.pulls, 2);
      assert.equal(seen.cancelled, true);
      const it = iterable([Buffer.from('abcd'), Buffer.from('efgh')]);
      const t = await readBodyCapped(it.body, 5, { truncate: true });
      assert.deepEqual([t.buf.toString(), t.truncated, it.seen.returned], ['abcde', true, true]);
    } },
    { name: 'truncate ignores a declared length, and a body that ends at the cap is not truncated', run: async () => {
      const r = await readBodyCapped(webStream([Buffer.from('abc')]).stream, 3, { truncate: true, declaredLength: 1e9 });
      assert.deepEqual([r.buf.toString(), r.tooBig, r.truncated], ['abc', false, false]);
    } },
    { name: 'an already aborted signal cancels the body and throws its reason', run: async () => {
      const { stream, seen } = webStream([bytes(2)]);
      const why = new Error('stopped');
      const ctl = new AbortController();
      ctl.abort(why);
      await assert.rejects(readBodyCapped(stream, 10, { signal: ctl.signal }), (e) => e === why);
      assert.equal(seen.pulls, 0);
      assert.equal(seen.cancelled, true);
    } },
    { name: 'a stop while a read waits cancels the body and throws the reason', run: async () => {
      let cancelled = false;
      const stalled = new ReadableStream({ pull() { return new Promise(() => {}); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
      const ctl = new AbortController();
      const why = new Error('the person stopped it');
      const p = readBodyCapped(stalled, 10, { signal: ctl.signal });
      setImmediate(() => ctl.abort(why));
      await assert.rejects(p, (e) => e === why);
      assert.equal(cancelled, true);
      const it = { [Symbol.asyncIterator]() { return { next: () => new Promise(() => {}), return: async () => { it.returned = true; return { done: true }; } }; } };
      const ctl2 = new AbortController();
      const p2 = readBodyCapped(it, 10, { signal: ctl2.signal });
      setImmediate(() => ctl2.abort(why));
      await assert.rejects(p2, (e) => e === why);
      assert.equal(it.returned, true);
    } },
    { name: 'a stop while a Node stream waits destroys it: its own iterator queues a return behind the waiting read', run: async () => {
      const stalled = new Readable({ read() {} });
      const ctl = new AbortController();
      const why = new Error('stopped');
      const p = readBodyCapped(stalled, 10, { signal: ctl.signal });
      setImmediate(() => ctl.abort(why));
      await assert.rejects(p, (e) => e === why);
      assert.equal(stalled.destroyed, true);
    } },
    { name: 'a bare ArrayBuffer chunk is its bytes', run: async () => {
      assert.equal((await readBodyCapped(iterable([bytes(3).buffer]).body, 10)).buf.toString(), 'aaa');
    } },
    { name: 'a body that fails mid-read throws that failure', run: async () => {
      const broken = new ReadableStream({ start(c) { c.enqueue(bytes(2)); c.error(new Error('socket hang up')); } });
      await assert.rejects(readBodyCapped(broken, 10), /socket hang up/);
    } },
  ]);
});

test('a stop does not wait for a generator that is still in its own read', async () => {
  const why = new Error('stopped');
  const ctl = new AbortController();
  let give;
  const slow = new Promise((res) => { give = res; });
  async function* body() { yield await slow; }
  const read = readBodyCapped(body(), 10, { signal: ctl.signal }).catch((e) => e);
  ctl.abort(why);
  assert.equal(await Promise.race([read, new Promise((res) => { setImmediate(res, 'still waiting'); })]), why);
  give('late');
});
