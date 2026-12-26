import { readPluginConfig } from '../plugin-config.mjs';
import { parseIdList } from './allowlist.mjs';
import { createRateLimiter } from './rate-limiter.mjs';
import { renderAway, renderDone, renderError, renderQuestion, renderSchedule, renderPrWatch } from './renderers.mjs';
import { pauseConsequences } from '../failure-policy.mjs';

export function createNotifier({ channelHost, getPrefs, chatContext, logger = () => {}, ratePerMin = 20, skipNotice = () => false }) {
  const limiters = new Map();

  const limiterFor = (key) => {
    let l = limiters.get(key);
    if (!l) { l = createRateLimiter({ ratePerMin, logger }); limiters.set(key, l); }
    return l;
  };

  // Why: No caller awaits this: an error that gets out is an unhandled rejection, which ends the server.
  // Why: Nobody awaits deliver: anything it throws is an unhandled rejection and ends the server.
  async function deliver(message, skip = null) {
    let prefs;
    try { prefs = getPrefs(); } catch { prefs = { notify: {}, channels: {} }; }
    for (const entry of channelHost.list()) {
      const key = `${entry.plugin}/${entry.channelId}`;
      if (!entry.capabilities?.outbound) continue;
      if (prefs.channels?.[key]?.enabled === false) continue;
      let chatIds = [];
      try { chatIds = parseIdList(readPluginConfig(entry.plugin, entry.configSchema).notifyChatIds); }
      catch {}
      for (const chatId of chatIds) {
        if (skip) {
          let skipped = false;
          try { skipped = skip({ plugin: entry.plugin, channelId: entry.channelId, chatId }) === true; }
          catch (err) { logger('error', `chat notify skip check failed (${key} -> ${chatId}): ${err?.message || err}`); }
          if (skipped) continue;
        }
        const chatKey = `${entry.platform}:${chatId}`;
        if (chatContext.isMuted(chatKey)) {
          try { chatContext.incrementMuted(chatKey); } catch {}
          continue;
        }
        limiterFor(key).send(message, (m) => channelHost.sendMessage({
          plugin: entry.plugin, channelId: entry.channelId, chatId, message: m,
        })).then((sent) => {
          if (!sent) logger('warn', `chat notify dropped after rate-limit retries (${key} -> ${chatId})`);
        }).catch((err) => {
          logger('error', `chat notify failed (${key} -> ${chatId}): ${err?.message || err}`);
        });
      }
    }
  }

  return {
    attach(orch, { runId, entry } = {}) {
      const meta = () => ({
        runId,
        title: entry?.title || orch?.state?.title || '',
        totalCostUsd: orch?.state?.totalCostUsd,
        runEngine: orch?.state?.runEngine,
        runEngines: orch?.state?.runEngines,
        totalActiveMs: orch?.state?.totalActiveMs,
        elapsedMs: orch?.state?.elapsedMs,
        directions: orch?.state?.directions,
        night: orch?.state?.night,
      });
      const guard = (fn) => (payload) => {
        try { fn(payload); } catch (err) { logger('error', `chat notifier: ${err?.message || err}`); }
      };

      orch.on('question', guard((payload) => {
        if (getPrefsSafe().notify.question === false) return;
        deliver(renderQuestion(meta(), payload || {}));
      }));

      orch.on('error', guard((payload) => {
        if (getPrefsSafe().notify.error === false) return;
        deliver(renderError(meta(), payload || {}));
      }));

      orch.on('done', guard((payload) => {
        const status = payload?.status || 'done';
        if (status === 'error') return;
        const prefs = getPrefsSafe().notify;
        const gate = status === 'paused' ? prefs[pauseConsequences(payload?.reason).notifyPref] : prefs.done;
        if (gate === false) return;
        deliver(renderDone(meta(), payload || {}));
      }));

      function getPrefsSafe() {
        try { return getPrefs(); } catch { return { notify: {} }; }
      }
    },

    notifySchedule(notification) {
      try {
        if (!notification || ['completed', 'run_error', 'run_paused', 'retrying'].includes(notification.kind)) return;
        let prefs; try { prefs = getPrefs(); } catch { prefs = { notify: {} }; }
        if (prefs.notify?.schedule === false) return;
        deliver(renderSchedule(notification), (dest) => skipNotice?.(notification, dest));
      } catch (err) { logger('error', `chat notifier: ${err?.message || err}`); }
    },

    notifyAway(text) {
      try {
        let prefs; try { prefs = getPrefs(); } catch { prefs = { notify: {} }; }
        if (prefs.notify?.away === false) return;
        deliver(renderAway(text));
      } catch (err) { logger('error', `chat notifier: ${err?.message || err}`); }
    },

    notifyPrWatch(event) {
      try {
        let prefs; try { prefs = getPrefs(); } catch { prefs = { notify: {} }; }
        if (prefs.notify?.prWatch === false) return;
        deliver(renderPrWatch(event));
      } catch (err) { logger('error', `chat notifier: ${err?.message || err}`); }
    },

    async sendTest(plugin, channelId, message) {
      const entry = channelHost.list().find((e) => e.plugin === plugin && e.channelId === channelId);
      if (!entry) throw new Error(`no such chat channel "${plugin}/${channelId}"`);
      const chatIds = parseIdList(readPluginConfig(entry.plugin, entry.configSchema).notifyChatIds);
      if (!chatIds.length) throw new Error('notifyChatIds is not configured for this channel');
      const results = [];
      for (const chatId of chatIds) {
        try {
          await channelHost.sendMessage({ plugin, channelId, chatId, message });
          results.push({ chatId, ok: true });
        } catch (err) {
          results.push({ chatId, ok: false, error: { kind: err?.kind || 'plugin', message: err?.message || String(err) } });
        }
      }
      return { ok: results.every((r) => r.ok), results };
    },
  };
}
