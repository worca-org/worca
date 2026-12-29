export function h(doc, tag, cls, text) {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = String(text);
  return n;
}

export function attrs(node, map) {
  for (const [k, v] of Object.entries(map || {})) {
    if (v == null || v === false) continue;
    node.setAttribute(k, v === true ? '' : String(v));
  }
  return node;
}

function appendKids(node, kids) {
  for (const kid of kids.flat()) if (kid != null && kid !== false) node.append(kid);
  return node;
}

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

export function svg(doc, tag, map, ...kids) {
  return appendKids(attrs(doc.createElementNS(SVG_NS, tag), map), kids);
}

export function setText(node, text) {
  const t = text == null || text === false ? '' : String(text);
  if (node.textContent !== t) node.textContent = t;
}

export function setAttr(node, name, value) {
  if (value == null || value === false) { if (node.hasAttribute(name)) node.removeAttribute(name); return; }
  const v = value === true ? '' : String(value);
  if (node.getAttribute(name) !== v) node.setAttribute(name, v);
}

export function setHidden(node, hidden) {
  const v = !!hidden;
  if (node.hidden !== v) node.hidden = v;
}

export const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return String(s); } };
