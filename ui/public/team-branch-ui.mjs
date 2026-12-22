// ui/public/team-branch-ui.mjs — the parts Team policy and Team metrics share. Both live on one branch of a project's
// origin and are turned on, followed and shown the same way, so the dialogs, the state lines and the empty page are drawn
// here once. Pure DOM: no fetch, no listeners.
import { button, h } from './dom.mjs';

/** The state dot. `tone` is its colour: green, amber, red, grey or muted (hollow). */
export function dot(doc, tone) {
  const d = h(doc, 'span', `dot tm-dot ${tone}`);
  d.setAttribute('aria-hidden', 'true');
  return d;
}

export const code = (doc, text) => h(doc, 'code', 'mono', text);

/** A project, workspace or home NAME inside prose: bold and mono, so it reads as a name, not a word. */
export const ref = (doc, name) => h(doc, 'b', 'ref mono', name);

/** `text` with every occurrence of `name` rendered as a ref; plain text when the name is absent. */
export function withRef(doc, text, name) {
  const frag = doc.createDocumentFragment();
  if (!name || !String(text).includes(name)) { frag.append(String(text)); return frag; }
  const parts = String(text).split(name);
  parts.forEach((part, i) => { if (i) frag.append(ref(doc, name)); if (part) frag.append(part); });
  return frag;
}

/** Prose as `node`'s children: a string is text, `{ code }` a branch or file name. */
function prose(doc, node, body) {
  for (const part of body) node.append(typeof part === 'string' ? part : code(doc, part.code));
  return node;
}

/** One choice of a dialog: the radio, its title and a line under it. */
export function radioCard(doc, { name, value, checked, title, body, disabled = false }) {
  const card = h(doc, 'label', `radio-card${checked ? ' on' : ''}${disabled ? ' disabled' : ''}`);
  const input = h(doc, 'input');
  input.type = 'radio'; input.name = name; input.value = value; input.checked = !!checked; input.disabled = disabled;
  const text = h(doc, 'span', 'radio-card-text');
  text.append(h(doc, 'b', null, title), prose(doc, h(doc, 'small', 'hint'), body));
  card.append(input, text);
  return card;
}

/** The GitHub repository field (no git, no repository named in .git/config): a real <label for>, no hint text. `prefix`
 *  is the page's own (`tp`, `tm`): the input's id and its hook class start with it. */
export function repoField(doc, prefix, repo = '') {
  const f = h(doc, 'div', 'field');
  const label = h(doc, 'label', null, 'GitHub repository');
  label.htmlFor = `${prefix}-repo-input`;
  const input = h(doc, 'input', `input mono ${prefix}-repo`);
  Object.assign(input, { id: `${prefix}-repo-input`, type: 'text', placeholder: 'owner/name', value: repo || '' });
  input.setAttribute('spellcheck', 'false');
  input.setAttribute('autocomplete', 'off');
  f.append(label, input);
  return f;
}

/** The page before any project uses the branch: turn it on for a project, pick a home for a workspace, or look again.
 *  `project` and `workspace` are `{ title, body }`, `foot` the line before Check now, `checkCls` that button's classes. */
export function emptyState(doc, { project, workspace, foot, checkCls }) {
  const grid = h(doc, 'div', 'empty tm-empty');
  const step = (kicker, { title, body }, href, label, look) => {
    const card = h(doc, 'section', 'card');
    const go = h(doc, 'a', look, label);
    go.href = href;
    card.append(h(doc, 'div', 'tm-step', kicker), h(doc, 'h3', null, title), prose(doc, h(doc, 'p', 'hint'), body), go);
    return card;
  };
  grid.append(
    step('01 · PROJECT', project, '#projects', 'Go to Projects', 'btn btn-primary btn-sm'),
    step('02 · WORKSPACE', workspace, '#workspaces', 'Go to Workspaces', 'btn btn-sm'),
  );
  const line = h(doc, 'small', 'hint tm-empty-foot', foot);
  line.append(button(doc, 'Check now', { cls: checkCls }));
  const out = h(doc, 'div');
  out.append(grid, line);
  return out;
}
