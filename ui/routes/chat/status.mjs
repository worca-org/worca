import { parseIdList } from '../../../src/core/chat/allowlist.mjs';
import { renderTest } from '../../../src/core/chat/renderers.mjs';
import { readPluginConfig } from '../../../src/core/plugin-config.mjs';
import { badRequest } from '../http.mjs';
import { errText } from '../../../src/shared/error-text.mjs';

export function register(app, ctx) {
function chatStatusRows() {
  const entries = ctx.channelHost.list();
  return ctx.channelHost.status().map((row) => {
    const entry = entries.find((e) => e.plugin === row.plugin && e.channelId === row.channelId);
    let ids = [];
    try { ids = parseIdList(readPluginConfig(row.plugin, entry?.configSchema || []).allowedChatIds); }
    catch {}
    const refused = ctx.chatRefusals.get(`${row.plugin}/${row.channelId}`) || null;
    return {
      ...row,
      commands: { allowed: ids.length, lastRefused: refused && !ids.includes(refused.chatId) ? refused : null },
    };
  });
}

app.get('/api/chat/status', (_req, res) => {
  res.json({ channels: chatStatusRows() });
});

app.post('/api/chat/test', async (req, res) => {
  const { plugin, channelId } = req.body || {};
  if (!plugin || !channelId) return badRequest(res, 'plugin and channelId are required');
  try {
    res.json(await ctx.chatNotifier.sendTest(plugin, channelId, renderTest()));
  } catch (err) {
    return badRequest(res, errText(err));
  }
});
}
