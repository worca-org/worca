// ui/public/dom.mjs
// The DOM builders the browser modules share, so a missing value means the same thing in each of them. This file imports
// nothing and touches no global: the target `document` always arrives as `doc` (a test boots a fresh one), and every
// builder returns a DETACHED node. Text goes in as text, never as markup.
//
// The attribute rule: null, undefined and `false` are absent, `true` is the empty value, anything else is its string.
// An `aria-*` state is therefore passed as the string 'true' or 'false': a boolean would drop the "false" a screen reader
// needs to hear.

/** `<tag class=cls>text</tag>`. `text` goes through textContent, always. Only null and undefined are no text: a `false` or a 0
 *  is printed, so leave a conditional text to `hx`. */
export function h(doc, tag, cls, text) {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = String(text);
  return n;
}

/** Set attributes from a map; null/undefined/false are skipped, true becomes ''. */
export function attrs(node, map) {
  for (const [k, v] of Object.entries(map || {})) {
    if (v == null || v === false) continue;
    node.setAttribute(k, v === true ? '' : String(v));
  }
  return node;
}

/** `cond && node` is how a caller leaves a kid out, so `false` is dropped with null and undefined, also one list deep. */
function appendKids(node, kids) {
  for (const kid of kids.flat()) if (kid != null && kid !== false) node.append(kid);
  return node;
}

/**
 * An element from a props map and its kids (nodes, text, or a list of them). `class`, `text`, `hidden` and `disabled` are
 * set as properties; `on<event>` binds a function and drops anything else, so a string never becomes an inline handler;
 * every other key is an attribute (the rule above).
 */
export function hx(doc, tag, props, ...kids) {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = String(v);
    else if (k === 'hidden' || k === 'disabled') node[k] = !!v;
    else if (/^on/i.test(k)) { if (typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v); }
    else attrs(node, { [k]: v });
  }
  return appendKids(node, kids);
}

/**
 * A `<button type="button">`. `size` ('sm', 'lg') and `variant` ('primary', 'quiet', 'danger') make it the library's button:
 * `btn`, the size, the variant, then `cls`. With neither, `cls` is the whole class, for a row, chip or tab with its own
 * look. `icon` is a ready node and goes first; `label` is the aria-label; `data` goes onto the dataset. The caller sets
 * `disabled` and the aria states on the node.
 */
export function button(doc, text, { variant, size, cls, icon, title, label, data, onClick } = {}) {
  const look = size || variant ? ['btn', size && `btn-${size}`, variant && `btn-${variant}`, cls].filter(Boolean).join(' ') : cls;
  const b = h(doc, 'button', look, text);
  b.type = 'button';
  if (icon) b.prepend(icon);
  if (title) b.title = title;
  if (label) b.setAttribute('aria-label', label);
  for (const [k, v] of Object.entries(data || {})) if (v != null) b.dataset[k] = v;
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** An SVG element under the same attribute and kid rule. `class` is an attribute here: an SVG className is read-only. */
export function svg(doc, tag, map, ...kids) {
  return appendKids(attrs(doc.createElementNS(SVG_NS, tag), map), kids);
}

// The setters for a repaint write only a change: a write of the same value still wakes every MutationObserver, and new text
// drops the reader's selection.

/** The node's text; null, undefined and `false` are the empty text. */
export function setText(node, text) {
  const t = text == null || text === false ? '' : String(text);
  if (node.textContent !== t) node.textContent = t;
}

/** One attribute by the rule above: null, undefined and `false` remove it. */
export function setAttr(node, name, value) {
  if (value == null || value === false) { if (node.hasAttribute(name)) node.removeAttribute(name); return; }
  const v = value === true ? '' : String(value);
  if (node.getAttribute(name) !== v) node.setAttribute(name, v);
}

/** The `hidden` state, from any value. */
export function setHidden(node, hidden) {
  const v = !!hidden;
  if (node.hidden !== v) node.hidden = v;
}
