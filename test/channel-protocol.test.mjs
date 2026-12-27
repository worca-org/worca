import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidFrame } from '../src/core/chat/channel-protocol.mjs';

const MSG = { title: 'Run done', body: [{ kind: 'text', value: 'ok' }], severity: 'success' };
const HELLO = {
  type: 'hello', apiVersion: 2, plugin: 'p', channelId: 'main',
  platform: 'telegram', module: '/abs/worker.mjs', config: {}, state: {},
};

test('isValidFrame: every direction, strict on type, tolerant on extras', () => {
  assert.equal(isValidFrame(HELLO), true);
  assert.equal(isValidFrame({ ...HELLO, extra: 1 }), true, 'additive growth allowed');
  assert.equal(isValidFrame({ ...HELLO, module: undefined }), false);
  assert.equal(isValidFrame({ type: 'send', id: 's-1', chatId: '42', message: MSG }), true);
  assert.equal(isValidFrame({ type: 'send', id: 's-1', chatId: '42', message: { bad: 1 } }), false);
  assert.equal(isValidFrame({ type: 'send-result', id: 's-1', ok: true }), true);
  assert.equal(isValidFrame({ type: 'send-result', id: 's-1', ok: false, error: { kind: 'auth', message: 'x' } }), true);
  assert.equal(isValidFrame({ type: 'send-result', id: 's-1', ok: false }), false, 'failure needs error.message');
  assert.equal(isValidFrame({ type: 'status', state: 'connected' }), true);
  assert.equal(isValidFrame({ type: 'status', state: 'zombie' }), false);
  assert.equal(isValidFrame({ type: 'inbound', msg: { chatId: '42', userId: 'u', text: 'hi' } }), true);
  assert.equal(isValidFrame({ type: 'state-delta', delta: { cursor: 7 } }), true);
  assert.equal(isValidFrame({ type: 'state-delta', delta: [1] }), false);
  assert.equal(isValidFrame({ type: 'webhook', id: 'w-1', method: 'POST', path: '/x', headers: {}, bodyB64: '' }), true);
  assert.equal(isValidFrame({ type: 'webhook-result', id: 'w-1', statusCode: 401 }), true);
  assert.equal(isValidFrame({ type: 'ping', id: 'p1' }), true);
  assert.equal(isValidFrame({ type: 'shutdown' }), true);
  assert.equal(isValidFrame({ type: 'wat' }), false);
  assert.equal(isValidFrame(null), false);
});

