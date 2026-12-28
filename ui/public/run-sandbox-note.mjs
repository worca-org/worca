import { docsLink } from './docs-links.mjs';
import { syncFacts } from './run-page-head.mjs';

export const LOCAL_NOTE_TEXT = 'Local runs are not sandboxed: agents work on this machine, as your user.';
export const PREPARING_IMAGE_BUILD = 'image-build';

export function runExecEnvSeg(r, { label, titleWithArticle }) {
  if (r?.execEnv && r.execEnv !== 'local') {
    if (r.execEnvPreparing === PREPARING_IMAGE_BUILD) {
      return ['rd-exec-env', 'building the sandbox image, first use…', false,
        { title: `${label(r.execEnv)}: Worca builds its sandbox image on this machine once per Worca upgrade. It takes a few minutes; the run starts when it is done. The Logs tab shows the build steps.` }];
    }
    if (r.execEnvWaiting) return ['rd-exec-env', `waiting for ${titleWithArticle(r.execEnv)} slot`, false, {}];
    return ['rd-exec-env', label(r.execEnv), false, {}];
  }
  return null;
}

export function execEnvSegNode(doc, [cls, text, strong, extra = {}]) {
  const node = doc.createElement('span');
  node.className = cls + (strong ? ' strong' : '');
  node.textContent = text;
  if (extra.title) node.title = extra.title;
  return node;
}

export function paintSandboxCell(row, seg) {
  if (!row) return;
  const dd = row.querySelector(':scope > .rd-kv-v');
  const sig = seg ? JSON.stringify(seg) : '';
  if (dd && dd.dataset.sig !== sig) {
    dd.dataset.sig = sig;
    const [, text = '', , extra = {}] = seg || [];
    if (extra.title) dd.title = extra.title; else dd.removeAttribute('title');
    dd.replaceChildren(...(seg ? [row.ownerDocument.createTextNode(text.charAt(0).toUpperCase() + text.slice(1))] : []));
  }
  syncFacts(row.closest('.rd-kv'));
}

export function paintLocalRunNote(node, { show }) {
  if (!node) return;
  node.hidden = !show;
  if (!show || node.dataset.painted) return;
  const doc = node.ownerDocument;
  node.replaceChildren(doc.createTextNode(`${LOCAL_NOTE_TEXT} `), docsLink(doc, 'choose-a-setup', 'Choose a setup'));
  node.dataset.painted = '1';
}
