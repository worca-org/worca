import { networkProxySettings, previewNetworkProxy, networkProxyEnabled } from '../settings.mjs';
import { loopbackBridge } from './bridge-client.mjs';
import { createProxyChangeValidator, createProxyFlagValidator, PROXY_LIVE_NOTE } from './proxy-proposal.mjs';

const enabledNow = () => networkProxyEnabled();
export const validateProxyChange = createProxyChangeValidator({ current: networkProxySettings, preview: previewNetworkProxy });
export const validateProxyFlagOn = createProxyFlagValidator({ enabledNow });

export async function applyProxyChange(card, io = {}) {
  const invalid = (r) => Object.assign(new Error((r && r.errors ? r.errors : ['invalid proposal']).join('; ')), { code: 'INVALID' });
  if (typeof io.saveSettings !== 'function') throw new Error('proxy settings: no proxy host in this process');
  let patch;
  if (card.kind === 'enable' || card.kind === 'flag') {
    if ((io.enabledNow ?? enabledNow)()) return { ok: true, detail: 'The corporate proxy was already on.' };
    patch = { enabled: true };
  } else if (card.kind === 'settings') {
    const r = await (io.validateChange ?? validateProxyChange)({ ...(card.patch || {}) });
    if (!r.ok) throw invalid(r);
    patch = r.card.patch;
  } else throw new Error(`unknown proxy change kind "${card.kind}"`);
  let saved = await io.saveSettings(patch);
  if (saved && saved.refused && typeof io.test === 'function') {
    const t = await io.test(patch);
    if (!(t && t.status === 200 && t.body.ok)) throw Object.assign(new Error('the proxy test did not pass; nothing was saved'), { code: 'UNTESTED' });
    saved = await io.saveSettings(patch);
  }
  if (saved && saved.refused) throw Object.assign(new Error(saved.refused.body.error), { code: saved.refused.body.code });
  const pending = (saved && saved.pending) || [];
  return { ok: true, detail: `Saved. ${PROXY_LIVE_NOTE}${pending.includes('fixedPort') ? ' The local proxy port applies at the next start.' : ''}` };
}

export function defaultProxyDeps({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const bridge = loopbackBridge({ env, cfgVar: 'WORCA_ASK_PROXY', tokenVar: 'ASK_PROXY_TOKEN', header: 'x-worca-ask-proxy', fetchImpl });
  const call = (op) => (bridge ? () => bridge.call(op) : null);
  return { proxy: {
    status: call('status'),
    test: call('test'),
    testOff: null,
    validateChange: validateProxyChange,
    validateFlagOn: validateProxyFlagOn,
  } };
}
