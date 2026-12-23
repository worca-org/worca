// ui/public/breadcrumbs.mjs — the library's folder breadcrumb (docs/design-system.md › Breadcrumb,
// design-system/breadcrumbs.css): `root / plans / later`, every step a `.crumb` button that goes back up to it, the
// current folder the same `.crumb` with aria-current="location" that does not press, a `.crumb-sep` "/" between.
// The Files tab (tool-files.mjs) and New run › Plan › Browse… (new-run/project-file-picker.mjs) both paint with it.

/**
 * Paint the breadcrumb of `path` into `el` (its children are replaced; `el` gets the `crumbs` class).
 * `root` is the first step's label (the folder the path starts in); `go(rel)` is called with the step's path, '' for the
 * root. `atFolder: false` (a file is open below the last folder) leaves every step pressable.
 */
export function paintFolderCrumbs(el, { root = 'Folder', path = '', atFolder = true, go } = {}) {
  const doc = el.ownerDocument;
  el.classList.add('crumbs');
  el.replaceChildren();
  const parts = path ? String(path).split('/').filter(Boolean) : [];
  const step = (label, rel, current) => {
    const b = doc.createElement('button');
    b.type = 'button';
    b.className = 'crumb';
    b.textContent = label;
    b.dataset.path = rel;
    if (current) b.setAttribute('aria-current', 'location');
    else if (typeof go === 'function') b.addEventListener('click', () => go(rel));
    return b;
  };
  el.append(step(root, '', atFolder && !parts.length));
  parts.forEach((name, i) => {
    const sep = doc.createElement('span');
    sep.className = 'crumb-sep';
    sep.setAttribute('aria-hidden', 'true');
    sep.textContent = '/';
    el.append(sep, step(name, parts.slice(0, i + 1).join('/'), atFolder && i === parts.length - 1));
  });
  return el;
}
