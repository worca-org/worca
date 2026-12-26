import { openArtifactViewer } from '../artifacts/viewer.mjs';
import { linkDecision, linkHint, sameAddress } from '../chat-link-route.mjs';
import { notify } from '../feedback.mjs';
import { flagOn, onFlagChange } from '../flags.mjs';
import { filePreviewOf } from './file-renderers.mjs';
import { fileViewerUrls, filesForViewer } from './files-card.mjs';

export function createOpenLinks({ deps, page, chatDeps }) {
  const { diffHljsLoader, state, openRunArtifactPopup, downloadRunArtifact, artifactViewerDeps } = deps;
  let chatLinksPref = null;
  let previewPortGate = { range: false, low: null, high: null };
  function setChatLinksPref(on) {
    const next = on !== false;
    if (next === chatLinksPref) return;
    chatLinksPref = next;
    page.askPanel?.refreshAnswers?.();
  }
  function chatLinksOn() { return chatLinksPref !== false && flagOn('toolPanel'); }

  chatDeps.openArtifact = (ref, artifact, list) => { openRunArtifactPopup(ref || {}, artifact, list); };
  chatDeps.downloadArtifact = (ref, artifact) => downloadRunArtifact(ref || {}, artifact);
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
    if (changed && chatLinksOn()) page.askPanel?.refreshAnswers?.();
  }
  function previewPortAllowed(port) {
    const g = previewPortGate;
    if (!g.range) return true;
    if (g.low != null && g.high != null && port >= g.low && port <= g.high) return true;
    return (state.actionsRunning || []).some((s) => Object.values(s.ports || {}).includes(port));
  }
  function chatLinkContext(href) {
    return { href, origin: window.location.origin, enabled: chatLinksOn(), refused: (o) => deps.frameVerdicts.refused(o), portAllowed: previewPortAllowed };
  }
  function wireLinks() {
    chatDeps.linksInPanel = () => chatLinksOn();
    onFlagChange('toolPanel', () => page.askPanel?.refreshAnswers?.());
    chatDeps.linksRead = () => chatLinksPref !== null;
    chatDeps.linkHint = (href) => linkHint(chatLinkContext(href));
    chatDeps.openFileLink = (t) => openChatFile(t);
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
