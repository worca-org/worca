// test/ask-turn-bridges.test.mjs — the bridges one chat turn opens to this process (the tool relay, or the terminal, the
// proxy and the tabs): what is opened, and that whatever was opened is always closed again, once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openTurnBridges } from '../src/core/ask/turn.mjs';

/** Bridge deps that write down each open and each dispose; `over` replaces one opener. */
function rig(over = {}) {
  const log = [];
  const opener = (name) => (args) => { log.push(['open', name, args]); return { name, dispose: () => log.push(['close', name]) }; };
  const d = { commandBridge: opener('commands'), proxyBridge: opener('proxy'), tabsBridge: opener('tabs'), ...over };
  return { d, log, opener, closed: () => log.filter(([what]) => what === 'close').map(([, name]) => name) };
}
const TURN = { threadId: 'ask_00000001', agentMode: true, relayArgs: { reader: 'ada', web: null } };

test('without a relay the three bridges open, each for the thread; a bridge the server has none of stays null', () => {
  const r = rig();
  const b = openTurnBridges(r.d, TURN);
  assert.deepEqual([b.relay, b.commands.name, b.proxyBridge.name, b.tabsBridge.name], [null, 'commands', 'proxy', 'tabs']);
  assert.deepEqual(r.log, ['commands', 'proxy', 'tabs'].map((n) => ['open', n, { threadId: TURN.threadId }]));
  const none = openTurnBridges({ commandBridge: null, proxyBridge: () => null, tabsBridge: undefined }, TURN);
  assert.deepEqual([none.relay, none.commands, none.proxyBridge, none.tabsBridge], [null, null, null, null]);
  none.disposeAll();
});

test('the terminal bridge only in agent mode', () => {
  const r = rig();
  const b = openTurnBridges(r.d, { ...TURN, agentMode: false });
  assert.equal(b.commands, null);
  assert.deepEqual(r.log.map(([, name]) => name), ['proxy', 'tabs']);
});

test('the relay opens first, with the turn\'s own arguments, and then the other three are not asked', () => {
  const r = rig();
  const b = openTurnBridges({ ...r.d, agentRelay: r.opener('relay') }, TURN);
  assert.deepEqual([b.relay.name, b.commands, b.proxyBridge, b.tabsBridge], ['relay', null, null, null]);
  assert.deepEqual(r.log, [['open', 'relay', { threadId: TURN.threadId, reader: 'ada', web: null }]]);
  b.disposeAll();
  assert.deepEqual(r.closed(), ['relay']);
});

test('a relay the server refuses (null) leaves the three to open', () => {
  const r = rig();
  const b = openTurnBridges({ ...r.d, agentRelay: () => null }, TURN);
  assert.deepEqual([b.relay, b.commands.name, b.proxyBridge.name, b.tabsBridge.name], [null, 'commands', 'proxy', 'tabs']);
});

test('a third open that throws: the first two are closed and the error goes on', () => {
  const boom = new Error('no port');
  const r = rig({ tabsBridge: () => { throw boom; } });
  assert.throws(() => openTurnBridges(r.d, TURN), (err) => err === boom);
  assert.deepEqual(r.closed(), ['commands', 'proxy']);
});

test('a dispose that throws does not stop the others, nor hide the error of an open that failed', () => {
  const stuck = (log, name) => () => ({ name, dispose: () => { log.push(['close', name]); throw new Error('already gone'); } });
  const r = rig();
  r.d.commandBridge = stuck(r.log, 'commands');
  openTurnBridges(r.d, TURN).disposeAll();
  assert.deepEqual(r.closed(), ['commands', 'proxy', 'tabs']);

  const boom = new Error('no port');
  const s = rig({ tabsBridge: () => { throw boom; } });
  s.d.commandBridge = stuck(s.log, 'commands');
  assert.throws(() => openTurnBridges(s.d, TURN), (err) => err === boom);
  assert.deepEqual(s.closed(), ['commands', 'proxy']);
});

test('disposeAll closes each bridge once, however often it is called', () => {
  const r = rig();
  const b = openTurnBridges(r.d, TURN);
  b.disposeAll();
  b.disposeAll();
  assert.deepEqual(r.closed(), ['commands', 'proxy', 'tabs']);
});
