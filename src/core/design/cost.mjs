import { priceUsage, usageTokens } from '../session-cost.mjs';
import { liveCostRates, modelCostConfig, modelHasBaseUrlRouting, resolveModelCost } from '../config.mjs';
import { HOST_BUDGET_IS_CUMULATIVE } from '../session-host.mjs';
import { engineReportsCost } from '../../shared/engine-switch.mjs';
import { teamCapsForTarget } from '../policy/gate.mjs';
import { teamRunDiscover } from '../git-free/team-repo.mjs';

const BUDGET_FLOOR_USD = 0.01;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' && v.trim() ? v : null);

function peakUsage(prev, next, deep = true) {
  const out = { ...prev };
  for (const [k, v] of Object.entries(next)) {
    if (Number.isFinite(v)) out[k] = Number.isFinite(out[k]) ? Math.max(out[k], v) : v;
    else if (deep && isObj(v)) out[k] = peakUsage(isObj(out[k]) ? out[k] : {}, v, false);
  }
  return out;
}

export function createAgentMeter({ model = null, engine = 'claude', priorUsd = 0, sessionUsd = priorUsd, costCfg = modelCostConfig(model), ratesFor } = {}) {
  const configured = str(model);
  const prior = Number.isFinite(priorUsd) && priorUsd > 0 ? priorUsd : 0;
  const reportsCost = engineReportsCost(engine);
  const memo = new Map();
  const rates = ratesFor || ((id) => {
    if (!memo.has(id)) memo.set(id, liveCostRates(id));
    return memo.get(id);
  });
  let sessionModel = null;
  let cliBaseline = Number.isFinite(sessionUsd) && sessionUsd > 0 ? sessionUsd : 0;
  let cutUsd = 0;
  let bookedUsd = prior;
  let booked = prior > 0;
  let costKnown = reportsCost;
  let anon = 0;
  const open = new Map();
  const totals = { in: 0, out: 0, cr: 0, cw: 0 };

  const priceModel = () => configured ?? sessionModel;
  const keyOf = (evt) => {
    if (evt.messageId != null) return `m:${evt.messageId}`;
    if (evt.phase === 'start') anon += 1;
    return `a:${anon}`;
  };
  const openUsd = () => {
    let sum = 0;
    for (const usage of open.values()) sum += priceUsage(priceModel(), usage, { ratesFor: rates });
    return sum;
  };
  const retire = () => {
    for (const usage of open.values()) {
      const t = usageTokens(usage);
      for (const k of Object.keys(totals)) totals[k] += t[k];
    }
    open.clear();
  };
  const book = (usd) => { bookedUsd += usd; booked = true; return usd; };
  const unknown = () => { costKnown = false; return null; };

  function onResult(evt) {
    retire();
    if (!reportsCost) return unknown();
    const cli = evt.costUsd != null ? Number(evt.costUsd) : NaN;
    let raw = cli;
    if (evt.cumulativeCost === true && Number.isFinite(cli)) {
      raw = Math.max(0, cli - (cliBaseline + cutUsd));
      cliBaseline = cli;
      cutUsd = 0;
    }
    const usd = costCfg ? resolveModelCost(priceModel(), raw, evt.usage, costCfg) : raw;
    return Number.isFinite(usd) ? book(usd) : unknown();
  }

  return {
    observe(evt) {
      if (!isObj(evt)) return undefined;
      if (evt.type === 'session') {
        if (evt.init === true && str(evt.model)) sessionModel = evt.model;
        return undefined;
      }
      if (evt.type === 'usage') {
        if (evt.parentId != null || !isObj(evt.usage)) return undefined;
        const key = keyOf(evt);
        open.set(key, peakUsage(open.get(key) || {}, evt.usage));
        return undefined;
      }
      if (evt.type === 'result') return onResult(evt);
      return undefined;
    },
    settleCut() {
      if (!open.size) return null;
      const priced = openUsd();
      retire();
      if (!reportsCost || !Number.isFinite(priced)) return unknown();
      cutUsd += priced;
      return book(priced);
    },
    snapshot() {
      const est = open.size ? openUsd() : 0;
      const tokens = { ...totals };
      for (const usage of open.values()) {
        const t = usageTokens(usage);
        for (const k of Object.keys(tokens)) tokens[k] += t[k];
      }
      return { costUsd: booked ? bookedUsd : null, estimatedUsd: Number.isFinite(est) ? est : null, costKnown, tokens };
    },
    sessionTotalUsd() { return cliBaseline + cutUsd; },
  };
}

export function processBudgetUsd({ remainingUsd = null, sessionTotalUsd = 0, listPriced = true } = {}) {
  if (!listPriced || !Number.isFinite(remainingUsd)) return null;
  const session = HOST_BUDGET_IS_CUMULATIVE && Number.isFinite(sessionTotalUsd) ? sessionTotalUsd : 0;
  return Math.max(BUDGET_FLOOR_USD, remainingUsd + session);
}

export function isListPriced(model) {
  if (typeof process.env.WORCA_BROKER_URL === 'string' && process.env.WORCA_BROKER_URL.trim()) return false;
  return !(model && (modelCostConfig(model) || modelHasBaseUrlRouting(model)));
}

export async function readDesignCaps({ projectDir = null } = {}, { teamCaps = teamCapsForTarget } = {}) {
  const caps = await teamCaps({ projectDir }, { discover: projectDir ? teamRunDiscover(null, projectDir) : false });
  const pipe = caps.pipeline;
  const warnsOnly = pipe.binding === 'team' && (pipe.team?.onBreach || 'pause') === 'warn';
  return { perRunCapUsd: warnsOnly ? null : pipe.cap, totalCapUsd: caps.total.cap, period: caps.period };
}
