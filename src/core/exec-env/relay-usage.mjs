import { gunzipSync } from 'node:zlib';
import { estimateCost, liveCostRates, modelCostConfig } from '../config.mjs';
import { UNPRICED_RATES } from '../../broker/usage.mjs';
import { MAX_JSON, count, emptyUsage, addInto, anthropicParser, responsesParser, chatParser, textMeter } from '../../broker/usage-meter.mjs';

function protoFields(buf) {
  const out = []; let i = 0;
  const varint = () => {
    let n = 0; let mul = 1;
    for (let k = 0; k < 10; k++) {
      if (i >= buf.length) throw new Error('truncated');
      const b = buf[i++]; n += (b & 0x7f) * mul; mul *= 128;
      if (!(b & 0x80)) return n;
    }
    throw new Error('varint too long');
  };
  while (i < buf.length) {
    const key = varint(); const no = Math.floor(key / 8); const wt = key & 7;
    if (wt === 0) out.push([no, wt, varint()]);
    else if (wt === 1) { i += 8; out.push([no, wt, null]); }
    else if (wt === 5) { i += 4; out.push([no, wt, null]); }
    else if (wt === 2) { const len = varint(); if (i + len > buf.length) throw new Error('truncated'); out.push([no, wt, buf.subarray(i, i + len)]); i += len; }
    else throw new Error('unsupported wire type');
    if (i > buf.length) throw new Error('truncated');
  }
  return out;
}
const protoMessage = (fields, no) => fields.find(([n, wt]) => n === no && wt === 2)?.[2] ?? null;
const protoNumber = (fields, no) => { const f = fields.find(([n, wt]) => n === no && wt === 0); return f ? count(f[2]) : 0; };

export function cursorTurnUsage(msg) {
  try {
    const update = protoMessage(protoFields(msg), 1);
    const ended = update && protoMessage(protoFields(update), 14);
    if (!ended) return null;
    const f = protoFields(ended);
    return { ...emptyUsage(), input_tokens: protoNumber(f, 1), output_tokens: protoNumber(f, 2),
      cache_read_input_tokens: protoNumber(f, 3), cache_creation_input_tokens: protoNumber(f, 4) };
  } catch { return null; }
}

function connectMeter(commit) {
  let buf = Buffer.alloc(0); let done = false;
  return {
    push(chunk) {
      if (done) return;
      buf = buf.length ? Buffer.concat([buf, chunk]) : Buffer.from(chunk);
      while (buf.length >= 5) {
        const flag = buf[0]; const len = buf.readUInt32BE(1);
        if (len > MAX_JSON) { done = true; buf = Buffer.alloc(0); return; }
        if (buf.length < 5 + len) return;
        let msg = buf.subarray(5, 5 + len); buf = buf.subarray(5 + len);
        if (flag & 2) continue;
        if (flag & 1) { try { msg = gunzipSync(msg, { maxOutputLength: MAX_JSON }); } catch { continue; } }
        const usage = cursorTurnUsage(msg);
        if (usage) commit('', usage);
      }
    },
    end() { done = true; buf = Buffer.alloc(0); },
  };
}

const NOT_METERED = Object.freeze({ push() {}, end() {} });
const CURSOR_TURN_PATH = '/agent.v1.AgentService/RunSSE';

function replyMeter(pathname, commit) {
  const p = String(pathname || '');
  if (p.endsWith('/responses')) return textMeter(responsesParser(commit));
  if (p.endsWith('/chat/completions')) return textMeter(chatParser(commit));
  if (p === CURSOR_TURN_PATH) return connectMeter(commit);
  if (/^\/[a-z0-9]+\.v\d+\./i.test(p)) return NOT_METERED;
  return textMeter(anthropicParser(commit));
}

export function createRouteMeter() {
  let pending = { messages: 0, byModel: {} };
  const commit = (model, usage) => {
    pending.messages += 1;
    addInto(pending.byModel[model] ||= emptyUsage(), usage);
  };
  return {
    reply: (pathname = '') => replyMeter(pathname, commit),
    take() { const out = pending; pending = { messages: 0, byModel: {} }; return out; },
  };
}

export function relayUsageTotal(relay) {
  const total = emptyUsage();
  for (const u of Object.values(relay?.byModel || {})) addInto(total, u);
  return total;
}

export function priceRelayUsage(relay, dispatched = null) {
  const byModel = relay?.byModel || {};
  const cfg = dispatched ? modelCostConfig(dispatched) : null;
  if (cfg?.free) return { costUsd: 0, unpriced: [] };
  if (cfg?.perMtok) return { costUsd: estimateCost(relayUsageTotal(relay), cfg.perMtok), unpriced: [] };
  let costUsd = 0; const unpriced = [];
  for (const [model, usage] of Object.entries(byModel)) {
    const rates = (model && liveCostRates(model)) || (dispatched && liveCostRates(dispatched)) || null;
    if (!rates) unpriced.push(model || '(unnamed)');
    costUsd += estimateCost(usage, rates || UNPRICED_RATES);
  }
  return { costUsd, unpriced };
}
