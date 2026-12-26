import { SUPPORTED_LANGUAGE_IDS } from '../../src/shared/hljs-languages.mjs';
import { copyButton, copyFromButton } from './copy-button.mjs';

const ALLOWED_TAGS = Object.freeze(['p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'ul', 'ol', 'li', 'a',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input']);
const ALLOWED_ATTR = Object.freeze(['href', 'class', 'type', 'checked', 'disabled', 'align']);
const ALLOWED_URI_REGEXP = /^(?:https?:|mailto:|#)/i;
const ADD_URI_SAFE_ATTR = Object.freeze(['type', 'align']);
export const PURIFY_BASE = Object.freeze({ ALLOWED_TAGS, ALLOWED_ATTR, ALLOWED_URI_REGEXP, ADD_URI_SAFE_ATTR });
const CODE_CLASS_RE = /^language-[A-Za-z0-9_+-]{1,64}$/;
const HLJS_CLASS_RE = /^(?:hljs-[A-Za-z0-9_-]+|[A-Za-z0-9-]+_+)$/;
const PLAIN_LIMIT = 200_000;
const MAX_ATTEMPTS = 3;

export const LANGUAGE_ALIASES = Object.freeze({
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', node: 'javascript',
  ts: 'typescript', tsx: 'typescript',
  sh: 'bash', shell: 'bash', zsh: 'bash', console: 'bash',
  yml: 'yaml', html: 'xml', htm: 'xml', svg: 'xml', vue: 'xml',
  py: 'python', rb: 'ruby', md: 'markdown', golang: 'go', 'c++': 'cpp', cs: 'csharp', patch: 'diff', toml: 'ini',
});

const SUPPORTED = new Set(SUPPORTED_LANGUAGE_IDS);

export function createMarkdownRenderer({ doc, load, hljsLoader }) {
  let mods = null;
  let loading = null;
  let attempts = 0;
  let failed = false;

  function ensure() {
    if (mods) return Promise.resolve(true);
    if (failed) return Promise.resolve(false);
    if (!loading) {
      loading = Promise.resolve()
        .then(() => load())
        .then((loaded) => {
          const marked = loaded && loaded.marked;
          const createDOMPurify = loaded && loaded.createDOMPurify;
          const purifier = typeof createDOMPurify === 'function' ? createDOMPurify(doc.defaultView) : null;
          if (!marked || typeof marked.parse !== 'function' || !purifier || typeof purifier.sanitize !== 'function') {
            throw new Error('markdown modules have an unexpected shape');
          }
          mods = { marked, purifier };
          return true;
        })
        .catch(() => {
          attempts += 1;
          loading = null;
          if (attempts >= MAX_ATTEMPTS) failed = true;
          return false;
        });
    }
    return loading;
  }

  function render(text) {
    const s = String(text ?? '');
    if (!mods || failed || s.length > PLAIN_LIMIT) return { kind: 'plain' };
    let html;
    try {
      html = mods.marked.parse(s, { gfm: true, breaks: true, async: false });
    } catch {
      return { kind: 'plain' };
    }
    let frag;
    try {
      frag = mods.purifier.sanitize(html, { ...PURIFY_BASE, RETURN_DOM_FRAGMENT: true });
    } catch {
      return { kind: 'plain' };
    }
    for (const node of [...frag.querySelectorAll('[class]')]) {
      const tag = node.tagName;
      const keep = [...node.classList].filter((c) => (
        tag === 'CODE' ? CODE_CLASS_RE.test(c) : tag === 'SPAN' ? HLJS_CLASS_RE.test(c) : false
      ));
      if (keep.length) node.setAttribute('class', keep.join(' '));
      else node.removeAttribute('class');
    }
    for (const a of [...frag.querySelectorAll('a[href]')]) {
      const href = a.getAttribute('href') || '';
      if (/^(?:https?:|mailto:)/i.test(href)) {
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer');
      }
    }
    for (const input of [...frag.querySelectorAll('input')]) {
      if ((input.getAttribute('type') || '').toLowerCase() !== 'checkbox') { input.remove(); continue; }
      input.setAttribute('disabled', '');
    }
    for (const pre of [...frag.querySelectorAll('pre')]) {
      const box = doc.createElement('div');
      box.className = 'md-code';
      const btn = copyButton(doc, { name: 'Copy code', cls: 'md-code-copy' });
      btn.addEventListener('click', () => { void copyFromButton(btn, pre.textContent); });
      pre.replaceWith(box);
      box.append(pre, btn);
    }
    return { kind: 'md', frag };
  }

  async function highlight(container) {
    if (!container || !hljsLoader || failed) return;
    for (const code of [...container.querySelectorAll('pre > code')]) {
      const cls = [...code.classList].find((c) => c.startsWith('language-'));
      if (!cls) continue;
      const raw = cls.slice('language-'.length).toLowerCase();
      const lang = SUPPORTED.has(raw) ? raw : LANGUAGE_ALIASES[raw];
      if (!lang || !SUPPORTED.has(lang)) continue;
      let binding = null;
      try { binding = await hljsLoader.forLanguage(lang); } catch { binding = null; }
      if (!binding) continue;
      const source = code.textContent;
      let html = '';
      try { html = binding.highlight(source); } catch { continue; }
      const holder = doc.createElement('span');
      holder.innerHTML = html;
      if (holder.textContent !== source) continue;
      const els = [...holder.querySelectorAll('*')];
      // Why: This went in as HTML: a tag or attribute let through here is live markup in the chat.
      const bad = els.some((el) => el.tagName !== 'SPAN'
        || [...el.attributes].some((attr) => attr.name !== 'class')
        || [...el.classList].some((c) => !HLJS_CLASS_RE.test(c)));
      if (bad) continue;
      code.replaceChildren(...holder.childNodes);
    }
  }

  return Object.freeze({
    ensure,
    isReady: () => !!mods,
    isFailed: () => failed,
    render,
    highlight,
  });
}
