// ui/public/chat/open-links.mjs — what a link, a file or a run artifact in a chat opens: the tool panel's tabs, the artifact popup, or the
// browser. It holds the two settings that decide it: "Open chat links in the panel" and which preview ports are allowed.
import { openArtifactViewer } from '../artifacts/viewer.mjs';
import { linkDecision, linkHint, sameAddress } from '../chat-link-route.mjs';
import { notify } from '../feedback.mjs';
import { flagOn, onFlagChange } from '../flags.mjs';
import { filePreviewOf } from './file-renderers.mjs';
import { fileViewerUrls, filesForViewer } from './files-card.mjs';

export function createOpenLinks({ deps, page, chatDeps }) {
  const { diffHljsLoader, state, openRunArtifactPopup, downloadRunArtifact, artifactViewerDeps } = deps;
  // "Open chat links in the panel" (issue 1064 §4): read at boot and on every settings paint. null = not read yet, and it
  // counts as on (chatLinksOn): only an explicit false turns the setting off. The file links' resolve POST still waits for
  // the read (chatDeps.linksRead), so someone with the setting off never sends one.
  let chatLinksPref = null;
  // The preview port rule as the page knows it (D16, mirrors preview-proxy.mjs portRefusal): range mode (a hosted Worca, or
  // Settings › Actions "Preview ports: range") allows the Actions range and the running Actions' ports only.
  let previewPortGate = { range: false, low: null, high: null };
  function setChatLinksPref(on) {
    const next = on !== false;   // from null (not read yet) to either value always repaints
    if (next === chatLinksPref) return;
    chatLinksPref = next;
    page.askPanel?.refreshAnswers?.();
  }
  /** The one reading of the setting: on unless it is explicitly off (null, not read yet, counts as on), and only with the
   *  Tool panel flag (Settings › Labs) on. */
  function chatLinksOn() { return chatLinksPref !== false && flagOn('toolPanel'); }

  // Chat P5 (CONTRACT §3): the Chat opens artifacts in this same popup. ask-panel reads chatDeps.openArtifact at call
  // time.
  chatDeps.openArtifact = (ref, artifact, list) => { openRunArtifactPopup(ref || {}, artifact, list); };   // `list`: the files ←/→ walk
  chatDeps.downloadArtifact = (ref, artifact) => downloadRunArtifact(ref || {}, artifact);   // P3: the no-project run card's Download
  // The chat files card (show_files, docs/show-files.md) opens its files in the same popup, over the attachment route.
  chatDeps.openFiles = ({ threadId, items, index = 0 }) => {
    if (!threadId || !Array.isArray(items) || !items.length) return null;
    const list = filesForViewer(items);
    return openArtifactViewer({
      doc: document, win: window, fetch: (u, o) => fetch(u, o),
      artifact: list[index] || list[0], list,
      urls: fileViewerUrls(threadId),
      metaFor: () => ({ step: null, cycle: null }),
      deps: { ...artifactViewerDeps(), hljsLoader: diffHljsLoader },
    });
  };
  // Show in folder on the files card: whether this worca can open a folder on this machine (asked once; null = no) and the
  // open itself. The server keeps the path; the card only names the attachment.
  let askRevealInfo = null;
  chatDeps.revealInfo = () => (askRevealInfo ??= fetch('/api/ask/reveal')
    .then((r) => (r.ok ? r.json() : null), () => null)
    .then((j) => (j && j.available && j.label ? { label: j.label } : null)));
  chatDeps.revealFile = async ({ threadId, attId, name }) => {
    let r = null;
    try { r = await fetch(`/api/ask/threads/${encodeURIComponent(threadId)}/attachments/${encodeURIComponent(attId)}/reveal`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); }
    catch { r = null; }
    if (r && r.ok) return;
    const body = r ? await r.json().catch(() => null) : null;
    notify({ tone: 'err', title: `Could not show ${name || 'the file'}`, detail: (body && body.error) || 'The server did not answer.' });
  };

  // Chat links (issue 1064 §2–§4): web links in the chat's answers open in a Browser tab of the chat, file links (buttons
  // built by ask-file-links.mjs) in a Files tab. The tab goes into the chat's tab group: on another page (the side column)
  // it shows in that page's panel as a guest. The panel opens if closed (the full-screen sheet when narrow).
  function chatToolScope(threadId) { return typeof threadId === 'string' && threadId ? { type: 'chat', id: threadId } : null; }
  function openChatFile({ threadId, path, type, line, endLine, root, member }) {
    const scope = chatToolScope(threadId);
    if (!scope || !deps.toolPanel || typeof path !== 'string') return;
    const dir = type === 'dir';
    const state = { ...(dir ? { path, file: undefined, line: undefined, endLine: undefined } : { file: path, line: line || undefined, endLine: endLine || undefined }),
      root: root || undefined, member: member || undefined, att: undefined };
    void deps.toolPanel.openIn('files', scope, state, { match: (t) => !t.state.att && (dir ? t.state.path === path && !t.state.file : t.state.file === path)
      && (t.state.root || null) === (root || null) && (t.state.member || null) === (member || null) });
  }
  function openChatUrl(url) {
    const scope = chatToolScope(page.askPanel?.threadId?.());
    if (!scope || !deps.toolPanel) return false;
    void deps.toolPanel.openIn('browser', scope, { url }, { match: (t) => sameAddress(t.state.url, url) });
    return true;
  }
  function setPreviewPortGate(data) {
    const gate = (data && data.actionsGate) || {};
    const a = (data && data.actions) || {};
    const n = (v) => (Number.isInteger(v) ? v : null);
    const next = { range: !!gate.previewPortsLocked || gate.previewPorts === 'range', low: n(a.portLow), high: n(a.portHigh) };
    const changed = next.range !== previewPortGate.range || next.low !== previewPortGate.low || next.high !== previewPortGate.high;
    previewPortGate = next;
    if (changed && chatLinksOn()) page.askPanel?.refreshAnswers?.();   // a loopback link's accessible name may change
  }
  /** May the preview proxy show this loopback port? (worca's own port never gets here: it is worca's own origin.) */
  function previewPortAllowed(port) {
    const g = previewPortGate;
    if (!g.range) return true;
    if (g.low != null && g.high != null && port >= g.low && port <= g.high) return true;
    return (state.actionsRunning || []).some((s) => Object.values(s.ports || {}).includes(port));
  }
  /** The fields every chat link decision shares (the click and the accessible name). */
  function chatLinkContext(href) {
    return { href, origin: window.location.origin, enabled: chatLinksOn(), refused: (o) => deps.frameVerdicts.refused(o), portAllowed: previewPortAllowed };
  }
  /** Called once the tool panel exists. */
  function wireLinks() {
    chatDeps.linksInPanel = () => chatLinksOn();
    onFlagChange('toolPanel', () => page.askPanel?.refreshAnswers?.());
    chatDeps.linksRead = () => chatLinksPref !== null;
    chatDeps.linkHint = (href) => linkHint(chatLinkContext(href));
    chatDeps.openFileLink = (t) => openChatFile(t);
    // The composer's context meter on the Chat page (issue 1064 D5): the panel's Overview with Context open (false: the popover).
    chatDeps.openOverview = ({ threadId, section }) => deps.toolPanel?.showOverview({ scope: chatToolScope(threadId), expand: section }) === true;
    chatDeps.openInPanel = ({ threadId, item }) => {
      const scope = chatToolScope(threadId);
      if (!scope || !deps.toolPanel || !item?.attId) return;
      void deps.toolPanel.openIn('files', scope, { att: item.attId, attName: item.name, attBytes: item.bytes, attKind: filePreviewOf(item) },
        { match: (t) => t.state.att === item.attId });
    };
    document.addEventListener('click', (e) => {
      const a = e.target.closest?.('a[href]');
      if (!a || e.defaultPrevented || !page.askPanel || !deps.toolPanel || !page.askPanel.root.contains(a) || !a.closest('.ask-md')) return;
      const d = linkDecision({ ...chatLinkContext(a.getAttribute('href')), button: e.button, meta: e.metaKey, ctrl: e.ctrlKey,
        shift: e.shiftKey, alt: e.altKey });
      if (d.action === 'native') {
        // the browser opens it (target=_blank) inside this click; a refused preview port says why it did not go to the panel
        if (d.notice === 'port') notify({ tone: 'info', title: `Port ${d.port} is not previewed here`, detail: 'It opened in a new browser tab.' });
        return;
      }
      e.preventDefault();
      if (d.action === 'inapp') { page.askSide?.uncover?.(); window.location.hash = d.hash; return; }
      if (d.action === 'panel' && !openChatUrl(d.url)) window.open(d.url, '_blank', 'noopener,noreferrer');
    });
  }

  return {
    openChatFile, setChatLinksPref, setPreviewPortGate, wireLinks,
    get chatLinksPref() { return chatLinksPref; }, get previewPortGate() { return previewPortGate; },
  };
}
