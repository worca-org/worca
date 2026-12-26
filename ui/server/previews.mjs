// ui/server/previews.mjs — a Browser tab of the page: the proxy in front of a run's dev server, and the tabs a chat opens
// and reads.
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
// ── The Browser tab's preview proxy (issue 1064, src/core/preview-proxy.mjs) ─────────────────────────────────────────
// /preview/<port>/<token>/… forwards to 127.0.0.1 (then ::1) only. Allowed ports: every loopback port by default, or
// the Actions range and running instances' ports (Settings › Runs › Actions › Preview ports); a hosted Worca is always
// "Actions range only" — any loopback port there reaches the server's own internal services. Never Worca's own port.
// Same gates as the Actions routes: hosted Worca proxies only with WORCA_ACTIONS_REMOTE=1. A token is minted per tab
// (ui/routes/tool-panel, an exact-origin /api request) and names one port; the frame's own requests carry no cookie (opaque
// origin), so the token is their auth.
const isPreviewPath = (p) => typeof p === 'string' && p.startsWith('/preview/');
/** The host guard without its Origin half: a preview page's Origin is `null` on purpose. */
const previewHostOk = (req) => ctx.hostGuard({ headers: { host: req.headers.host } });
const previewTokens = createPreviewTokens();
/** 'all' | 'range' — what the proxy applies. Hosted is ENFORCED to 'range': no stored setting can lift it. */
const previewPortMode = () => (ctx.REMOTE_MODE ? 'range' : actionsSettings().previewPorts);
const previewRefusal = (port, { model = false } = {}) => portRefusal(port, { all: !model && previewPortMode() === 'all',
  range: parsePortRange(actionsSettings()), held: ctx.actions.running().flatMap((s) => Object.values(s.ports || {})), self: ctx.updatePort() });
const previewProxy = createPreviewProxy({
  tokens: previewTokens,
  refuse: previewRefusal,
  pageOrigins: (req) => (req.headers.host ? [`http://${req.headers.host}`, `https://${req.headers.host}`] : []),
  drop: () => [UI_TOKEN_HEADER, String(process.env.WORCA_IDENTITY_HEADER || '').trim()],
  // Another Worca (a run's Action of worca itself): asked again whenever the proxy re-resolves a port's host, so a token
  // minted for a dev server is refused once a Worca answers on that port instead.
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

// ── The tool panel's tabs for the chat (issue 1064 slice 3, src/core/tab-tools.mjs) ───────────────────────────────
// The page mirrors its chat and project tabs (PUT /api/tools/tabs); open_tab adds the assistant's; screenshot_tab,
// read_tab and Pick element load a page in headless Chrome through the same preview rules the Browser tab follows.
const toolTabs = createToolTabsMirror();
/** Who owns a chat's mirrored tabs: its creator on a shared deployment, '' otherwise (askViewer(req) on the page side). */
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
  // Headless Chrome on THIS machine reaches Worca's own loopback listener (the command bridge's address). The token
  // is the capture's own and is revoked when the capture ends (done), so captures never evict a live tab's token.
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
  notify: (threadId, extra = {}) => ctx.broadcast({ type: 'ask-tool-tabs', threadId, ...extra }),   // ask-*: askFrameOwner keeps it to the chat's owner
  // open_tab files (issue 1064 §1): the chat's link root, checked by chat-links.mjs; its refusals reach the assistant.
  fileTarget: async (threadId, input) => {
    // a workspace chat's member (open_tab projectKey): that member's folder is the only root
    const mf = input.member ? await ctx.chatToolFolder(threadId, null, { trusted: true, member: input.member }) : null;
    const r = mf ? (mf.gone || mf.error ? mf : { roots: [{ kind: 'dir', dir: mf.dir, root: null, member: input.member, label: mf.label }] })
      : await ctx.chatLinkRoots(threadId, null, { trusted: true });
    if (r.gone) throw new TabToolError('open_tab: this chat is gone', 'NOT_FOUND');
    if (r.error) throw new TabToolError(`open_tab: ${r.error}`, r.code || 'NO_ROOT');
    try { return await ctx.chatLinks.target(r.roots, input); }
    catch (e) { if (e instanceof ChatLinkError) throw new TabToolError(`open_tab: ${e.message}`, e.code); throw e; }
  },
});

// The tab bridge (classic mode only: relay mode is agent isolation, where the preview proxy refuses agent callers).
const askTabsEnabled = () => !agentIdentity(), toolPanelOn = () => flagEnabled('toolPanel');   // toolPanel: the tab tools (Labs)

return {
  isPreviewPath, previewHostOk, previewTokens, previewPortMode, previewRefusal, previewProxy, handlePreview, upgradePreview, closePreviewSockets,
  PREVIEW_REFUSED, toolTabs, tabOwnerOf, tabTools, askTabsEnabled, toolPanelOn,
};
}
