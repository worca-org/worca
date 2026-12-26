import process from 'node:process';
import { flagEnabled } from '../../src/core/flags.mjs';
import { actionsSettings } from '../../src/core/settings.mjs';
import { getThread as askGetThread, addAttachment as askAddAttachment, listAttachments as askListAttachments } from '../../src/core/ask/store.mjs';
import { ASK_LIMITS } from '../../src/core/ask/limits.mjs';
import { agentIdentity } from '../../src/core/agent-user.mjs';
import { parsePortRange } from '../../src/core/actions/ports.mjs';
import { createPreviewProxy, createPreviewTokens, portRefusal, previewPrefix, sendPreviewNote } from '../../src/core/preview-proxy.mjs';
import { createToolTabsMirror } from '../../src/core/tool-tabs-mirror.mjs';
import { createTabTools, modelPortRefusal, TabToolError } from '../../src/core/tab-tools.mjs';
import { ChatLinkError } from '../../src/core/chat-links.mjs';
import { UI_TOKEN_HEADER, probeUi } from '../../src/core/ui-instance.mjs';
import { chatScopeOf } from '../../src/core/ask/scope.mjs';
import { readWorkspace } from '../../src/core/workspaces.mjs';

export function createPreviews(ctx) {
const isPreviewPath = (p) => typeof p === 'string' && p.startsWith('/preview/');
const previewHostOk = (req) => ctx.hostGuard({ headers: { host: req.headers.host } });
const previewTokens = createPreviewTokens();
const previewPortMode = () => (ctx.REMOTE_MODE ? 'range' : actionsSettings().previewPorts);
const previewRefusal = (port, { model = false } = {}) => portRefusal(port, { all: !model && previewPortMode() === 'all',
  range: parsePortRange(actionsSettings()), held: ctx.actions.running().flatMap((s) => Object.values(s.ports || {})), self: ctx.updatePort() });
const previewProxy = createPreviewProxy({
  tokens: previewTokens,
  refuse: previewRefusal,
  pageOrigins: (req) => (req.headers.host ? [`http://${req.headers.host}`, `https://${req.headers.host}`] : []),
  drop: () => [UI_TOKEN_HEADER, String(process.env.WORCA_IDENTITY_HEADER || '').trim()],
  isWorca: async (host, port) => (await probeUi({ host, port, timeoutMs: 1000 })).state === 'worca',
});
const PREVIEW_ACTIONS_OFF = 'Actions are turned off on this hosted deployment, and local previews with them. An administrator can enable them with WORCA_ACTIONS_REMOTE=1.';
function handlePreview(req, res) {
  if (!ctx.actionsEnabledHere(req)) return sendPreviewNote(res, 403, 'ACTIONS_DISABLED', PREVIEW_ACTIONS_OFF);
  previewProxy.handle(req, res).catch((e) => {
    console.warn(`[worca-ui] preview: ${e?.message || e}`);
    if (!res.headersSent) sendPreviewNote(res, 502, 'UPSTREAM', 'The preview failed.');
  });
}
// Why: Upgrades bypass express: a gate not repeated here by hand does not hold for WebSockets.
async function upgradePreview(req, socket, head) {
  const refuse = (status, text) => { socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy()); };
  socket.on('error', () => socket.destroy());
  if (!ctx.isTrustedPeer(req)) return refuse(403, 'Forbidden');
  ctx.dropUntrustedIdentityHeader(req);
  if (!previewHostOk(req)) return refuse(403, 'Forbidden');
  let who = null;
  try { who = await ctx.requestIdentity(req); } catch { return refuse(503, 'Service Unavailable'); }
  if (!who) return refuse(401, 'Unauthorized');
  req.worcaUser = who;
  if (!ctx.admitThisBoxCaller(req, { ws: true }) || !ctx.actionsEnabledHere(req)) return refuse(403, 'Forbidden');
  return previewProxy.upgrade(req, socket, head);
}
function closePreviewSockets() { previewProxy.closeAll(); }
const PREVIEW_REFUSED = {
  BAD_PORT: [400, () => 'port must be a whole number from 1 to 65535.'],
  SELF: [403, () => 'Worca does not preview itself.'],
  PORT_NOT_ALLOWED: [403, (port) => {
    const r = parsePortRange(actionsSettings());
    return ctx.REMOTE_MODE
      ? `Port ${port} is outside the ports Worca previews on this hosted deployment: ${r.low}–${r.high} and running Actions.`
      : `Port ${port} is outside the ports Worca previews: ${r.low}–${r.high} and running Actions. Choose "All local ports" under Preview ports in Settings › Runs › Actions, or widen the range.`;
  }],
};

const toolTabs = createToolTabsMirror();
const tabOwnerOf = (t) => (ctx.askSharedOwner(t) ? t.createdBy : '');
const PREVIEW_ACTIONS_OFF_SHORT = 'Actions are turned off on this hosted deployment, and local previews with them.';
const tabTools = createTabTools({
  mirror: toolTabs,
  thread: (threadId) => {
    const t = askGetThread(threadId);
    if (!t || t.archivedAt) return null;
    const scope = chatScopeOf(t.context);
    return { owner: tabOwnerOf(t), projectKey: scope?.projectKey || null, workspaceId: scope?.workspaceId || null };
  },
  workspaceMembers: async (id) => [...((await readWorkspace(id))?.projectKeys || [])],
  web: (threadId) => ctx.askWebAccessFor(threadId, askGetThread(threadId)?.context),
  previewRefusal: async (port, { model = false } = {}) => {
    if (!ctx.actionsEnabledHere(null)) return PREVIEW_ACTIONS_OFF_SHORT;
    const why = previewRefusal(port, { model });
    if (why) return model && why === 'PORT_NOT_ALLOWED' ? modelPortRefusal(port, parsePortRange(actionsSettings())) : PREVIEW_REFUSED[why][1](port);
    if (await previewProxy.worcaAt(port)) return 'This port runs a Worca. Open it in a browser tab of its own.';
    return null;
  },
  previewBase: async (port) => {
    const token = previewTokens.issue(port);
    return { origin: `http://127.0.0.1:${ctx.updatePort()}`, prefix: previewPrefix(port, token), done: () => previewTokens.revoke(token) };
  },
  capture: (o) => ctx.pageCapture.capture(o),
  saveImage: (threadId, { name, png }) => {
    const used = askListAttachments(threadId).reduce((n, a) => n + (Number(a.bytes) || 0), 0);
    if (used + png.length > ASK_LIMITS.showFiles.threadBytes) {
      throw new TabToolError(`screenshot_tab: this chat's files would pass ${Math.round(ASK_LIMITS.showFiles.threadBytes / 1048576)} MiB`, 'BUDGET');
    }
    const att = askAddAttachment(threadId, null, { name, kind: 'image', mime: 'image/png', data: png });
    return { id: att.id, name: att.name, bytes: att.bytes };
  },
  // Why: Only ask-* frames stay with the chat's owner: under another name every signed-in person gets it.
  notify: (threadId, extra = {}) => ctx.broadcast({ type: 'ask-tool-tabs', threadId, ...extra }),
  fileTarget: async (threadId, input) => {
    const mf = input.member ? await ctx.chatToolFolder(threadId, null, { trusted: true, member: input.member }) : null;
    const r = mf ? (mf.gone || mf.error ? mf : { roots: [{ kind: 'dir', dir: mf.dir, root: null, member: input.member, label: mf.label }] })
      : await ctx.chatLinkRoots(threadId, null, { trusted: true });
    if (r.gone) throw new TabToolError('open_tab: this chat is gone', 'NOT_FOUND');
    if (r.error) throw new TabToolError(`open_tab: ${r.error}`, r.code || 'NO_ROOT');
    try { return await ctx.chatLinks.target(r.roots, input); }
    catch (e) { if (e instanceof ChatLinkError) throw new TabToolError(`open_tab: ${e.message}`, e.code); throw e; }
  },
});

const askTabsEnabled = () => !agentIdentity(), toolPanelOn = () => flagEnabled('toolPanel');

return {
  isPreviewPath, previewHostOk, previewTokens, previewPortMode, previewRefusal, previewProxy, handlePreview, upgradePreview, closePreviewSockets,
  PREVIEW_REFUSED, toolTabs, tabOwnerOf, tabTools, askTabsEnabled, toolPanelOn,
};
}
