import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { createDiscordWorker } from '../plugins/discord-chat/channel/worker.mjs';
import { createSlackWorker } from '../plugins/slack-chat/channel/worker.mjs';
import { createJwtValidator, decodeJwt } from '../plugins/teams-chat/channel/jwt.mjs';
import { createTeamsWorker } from '../plugins/teams-chat/channel/worker.mjs';
import { createTelegramWorker } from '../plugins/telegram-chat/channel/worker.mjs';
import { checkRows } from './helpers/rows.mjs';

const APP_ID = 'app-1234';
const SERVICE_URL = 'https://smba.trafficmanager.net/emea/';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const { privateKey: rogueKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const JWK = { ...publicKey.export({ format: 'jwk' }), kid: 'kid-1', use: 'sig', alg: 'RS256' };

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function mint({ kid = 'kid-1', alg = 'RS256', key = privateKey, ...claims } = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    iss: 'https://api.botframework.com', aud: APP_ID,
    exp: nowSec + 600, nbf: nowSec - 60, serviceurl: SERVICE_URL,
    ...claims,
  };
  const signed = `${b64url(JSON.stringify({ typ: 'JWT', alg, kid }))}.${b64url(JSON.stringify(payload))}`;
  const sig = createSign('RSA-SHA256').update(signed).sign(key);
  return `${signed}.${b64url(sig)}`;
}

const jwksFetch = async (url) => {
  if (url.includes('openidconfiguration')) return { ok: true, status: 200, json: async () => ({ jwks_uri: 'https://login.test/keys' }) };
  if (url.includes('/keys')) return { ok: true, status: 200, json: async () => ({ keys: [JWK] }) };
  throw new Error(`unexpected ${url}`);
};

test('Teams messages count only with a token Microsoft signed for this bot, this address and this time', async () => {
  await checkRows([
    { name: 'one wrong claim at a time', run: async () => {
      const v = createJwtValidator({ appId: APP_ID, fetchFn: jwksFetch });
      assert.equal((await v.validate(`Bearer ${mint()}`, SERVICE_URL)).ok, true);
      const cases = [
        [`Bearer ${mint({ iss: 'https://evil.example' })}`, SERVICE_URL, 'bad issuer'],
        [`Bearer ${mint({ aud: 'other-app' })}`, SERVICE_URL, 'bad audience'],
        [`Bearer ${mint({ exp: Math.floor(Date.now() / 1000) - 1000 })}`, SERVICE_URL, 'expired'],
        [`Bearer ${mint({ nbf: Math.floor(Date.now() / 1000) + 1000 })}`, SERVICE_URL, 'not yet valid'],
        [`Bearer ${mint({ key: rogueKey })}`, SERVICE_URL, 'bad signature'],
        [`Bearer ${mint()}`, 'https://spoofed.example/', 'serviceUrl mismatch'],
        [`Bearer ${mint({ kid: 'kid-unknown' })}`, SERVICE_URL, 'unknown signing key'],
        [`Bearer ${mint({ alg: 'none' })}`, SERVICE_URL, 'a token without a signature'],
        ['', SERVICE_URL, 'missing bearer'],
        ['Bearer not.a.jwt', SERVICE_URL, 'malformed'],
      ];
      for (const [header, svc, why] of cases) {
        const out = await v.validate(header, svc);
        assert.equal(out.ok, false, why);
      }
    } },
    { name: 'a signed token WITHOUT exp is rejected (fail closed)', run: async () => {
      const token = mint({ exp: undefined });
      assert.equal(decodeJwt(token).payload.exp, undefined, 'fixture guard: token really has no exp');
      const v = createJwtValidator({ appId: APP_ID, fetchFn: jwksFetch });
      const r = await v.validate(`Bearer ${token}`, SERVICE_URL);
      assert.equal(r.ok, false);
    } },
    { name: 'a string exp is rejected', run: async () => {
      const v = createJwtValidator({ appId: APP_ID, fetchFn: jwksFetch });
      const r = await v.validate(`Bearer ${mint({ exp: 'never' })}`, SERVICE_URL);
      assert.equal(r.ok, false);
    } },
  ]);
});

const json = (body) => ({ ok: true, status: 200, headers: new Headers(), json: async () => body });
const never = new Promise(() => {});

async function socketMessenger(createWorker, ctx, answers, frames) {
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  class FakeSocket extends EventTarget {
    constructor() { super(); open(this); }
    send() {}
    close() { this.dispatchEvent(new Event('close')); }
  }
  const worker = createWorker(ctx, { WebSocketImpl: FakeSocket, _sleep: () => never, fetchFn: async (url) => json(Object.entries(answers).find(([end]) => url.endsWith(end))[1]) });
  await worker.start();
  const socket = await opened;
  for (const frame of frames) socket.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(frame) }));
  return worker;
}

const MESSENGERS = {
  discord: async (ctx) => {
    const message = (over) => ({ op: 0, t: 'MESSAGE_CREATE', d: { id: 'M1', channel_id: 'C1', guild_id: 'G1', author: { id: 'U1' }, content: 'hi', ...over } });
    return socketMessenger(createDiscordWorker, ctx, { '/users/@me': { id: 'SELF', username: 'worca' }, '/gateway/bot': { url: 'wss://gateway.test' } }, [
      { op: 0, t: 'READY', d: { session_id: 's', user: { id: 'SELF' } } },
      message({ id: 'M2', author: { id: 'B1', bot: true } }), message({ id: 'M3', author: { id: 'SELF' } }), message({ id: 'M4', channel_id: 'C9' }), message()]);
  },
  slack: async (ctx) => {
    const message = (over) => ({ type: 'events_api', envelope_id: 'e', payload: { event: { type: 'message', channel_type: 'channel', channel: 'C1', user: 'U1', text: 'hi', ts: '1.1', ...over } } });
    return socketMessenger(createSlackWorker, ctx, { '/auth.test': { ok: true, user: 'worca', user_id: 'SELF' }, '/apps.connections.open': { ok: true, url: 'wss://slack.test' } }, [
      message({ ts: '1.2', bot_id: 'B1' }), message({ ts: '1.3', user: 'SELF' }), message({ ts: '1.4', channel: 'C9' }), message(), message()]);
  },
  telegram: async (ctx) => {
    const message = (update_id, from = { id: 'U1' }) => ({ update_id, message: { message_id: update_id, chat: { id: 'C1', type: 'private' }, from, text: 'hi' } });
    const polls = [[message(1, { id: 'B1', is_bot: true }), message(2, { id: 'SELF', is_bot: true }), message(3)], [message(3)]];
    let done;
    const polled = new Promise((resolve) => { done = resolve; });
    const worker = createTelegramWorker(ctx, { fetchFn: async (url) => {
      if (url.endsWith('/getMe')) return json({ ok: true, result: { id: 'SELF', username: 'worca' } });
      if (!polls.length) { done(); return never; }
      return json({ ok: true, result: polls.shift() });
    } });
    for (const [k, v] of Object.entries({ cursor: 901, lastUpdateId: 900, cursorAt: Date.now() - 8 * 86_400_000 })) await ctx.state.set(k, v);
    await worker.start();
    await polled;
    return worker;
  },
  teams: async (ctx) => {
    const worker = createTeamsWorker(ctx, { fetchFn: async (url) => (/openidconfiguration|\/keys/.test(url) ? jwksFetch(url) : json({ access_token: 't', expires_in: 3600 })) });
    await worker.start();
    const deliver = async (over, token = mint()) => {
      const activity = { type: 'message', id: 'A1', text: 'hi', serviceUrl: SERVICE_URL, conversation: { id: 'C1', conversationType: 'personal' }, from: { id: '29:x', aadObjectId: 'U1' }, recipient: { id: 'SELF' }, ...over };
      return (await worker.handleWebhook({ headers: { authorization: `Bearer ${token}` }, bodyB64: Buffer.from(JSON.stringify(activity)).toString('base64') })).statusCode;
    };
    assert.deepEqual([await deliver({}, 'garbage'), await deliver({ id: 'A2', from: { id: 'B1', role: 'bot' } }), await deliver({ id: 'A3', from: { id: 'SELF' } }), await deliver(), await deliver()],
      [401, 200, 200, 200, 200]);
    return worker;
  },
};

test('on every messenger a bot, a channel that is not allowed and a repeated message pass nothing on; a wrong Teams token gives 401', async () => {
  await checkRows(Object.entries(MESSENGERS).map(([platform, play]) => ({ name: platform, run: async () => {
    const passedOn = [];
    const state = new Map();
    const ctx = {
      apiVersion: 2, platform, mock: false, log: () => {}, setStatus: () => {}, shutdownSignal: new AbortController().signal,
      config: { botToken: 'tok', appToken: 'app', channelAllowlist: 'C1', appId: APP_ID, appPassword: 'pw', tenantType: 'multi-tenant', ingressToken: 'in' },
      state: { get: async (k) => state.get(k), set: async (k, v) => { state.set(k, v); } },
      emitMessage: ({ chatId, userId, text }) => passedOn.push([chatId, userId, text]), emitInteraction: (e) => passedOn.push(e),
    };
    const worker = await play(ctx);
    await worker.stop();
    assert.deepEqual(passedOn, [['C1', 'U1', 'hi']]);
  } })));
});
