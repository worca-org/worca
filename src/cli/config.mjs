// src/cli/config.mjs
import { fmtUsd } from '../shared/format.mjs';

/** `worca config` — list/get/set/unset the budget settings.
 *  Exit codes: 0 ok, 2 usage/validation (fail()). */
export async function cmdConfig(argv, { out, fail }) {
  const settings = await import('../core/settings.mjs');
  const { budgetStatus } = await import('../core/cost-budget.mjs');

  const KEYS = {
    pipelineCostLimitUsd: {
      aliases: ['pipeline-cost-limit', 'pipeline-cost-limit-usd'],
      read: settings.pipelineCostLimitUsd, write: settings.setPipelineCostLimitUsd, numeric: true,
    },
    totalCostLimitUsd: {
      aliases: ['total-cost-limit', 'total-cost-limit-usd'],
      read: settings.totalCostLimitUsd, write: settings.setTotalCostLimitUsd, numeric: true,
    },
    costLimitResetPeriod: {
      aliases: ['cost-reset-period'],
      read: settings.costLimitResetPeriod, write: settings.setCostLimitResetPeriod, numeric: false,
    },
  };
  const canonical = (name) => {
    if (!name) return null;
    if (KEYS[name]) return name;
    return Object.keys(KEYS).find((k) => KEYS[k].aliases.includes(name)) || null;
  };
  const allowed = () => Object.keys(KEYS).join(', ');
  const show = (k) => {
    const v = KEYS[k].read();
    return v === null || v === undefined ? '(unset)' : String(v);
  };
  const fmtLocal = (ms) => {
    const d = new Date(ms);
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  const fmtIn = (ms) => {
    const dDays = Math.floor(ms / 86400000);
    const dHours = Math.floor((ms % 86400000) / 3600000);
    return `${dDays}d ${dHours}h`;
  };

  const [verb, keyArg, valueArg] = argv;
  if (!verb) {
    for (const k of Object.keys(KEYS)) out(`${k}\t${show(k)}`);
    const b = budgetStatus();
    if (b.totalLimitUsd != null) {
      const periodWord = b.resetPeriod === 'weekly' ? 'week' : 'month';
      out(`window\t${fmtUsd(b.windowSpendUsd, { round: 'fixed' })} of ${fmtUsd(b.totalLimitUsd, { round: 'fixed' })} spent this ${periodWord}; `
        + `resets ${fmtLocal(b.windowEndMs)} (in ${fmtIn(b.msUntilReset)})`);
    }
    return 0;
  }
  if (!['get', 'set', 'unset'].includes(verb)) {
    fail(`Unknown config verb: ${verb}. Use get | set | unset (or no verb to list).`);
  }
  const key = canonical(keyArg);
  if (!key) fail(`Unknown config key: ${keyArg || '(none)'}. Allowed: ${allowed()}`);
  if (verb === 'get') { out(show(key)); return 0; }
  try {
    if (verb === 'unset') { await KEYS[key].write(''); out(`${key}\t(unset)`); return 0; }
    if (valueArg === undefined) fail(`config set ${key} requires a value.`);
    const input = KEYS[key].numeric ? Number(valueArg) : valueArg;
    if (KEYS[key].numeric && !Number.isFinite(input)) {
      fail(`${key} must be a positive number of USD, got: ${valueArg}`);
    }
    await KEYS[key].write(input);
    out(`${key}\t${show(key)}`);
    return 0;
  } catch (err) {
    fail(err && err.message ? err.message : String(err));
  }
}
