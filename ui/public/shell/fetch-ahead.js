// ui/public/shell/fetch-ahead.js — asks for the modules named in this script's own tag, all at once, so that the browser
// need not find them import by import (src/core/page-modules.mjs makes the list). A module preload fetches and runs nothing.
// It waits for the stylesheet: hundreds of files beside it on the line would hold up the first paint.
// The tag says async, not defer: a deferred script that hangs would keep the app from starting. And it is a classic script,
// because only that knows its own tag.
{
  const { modules } = document.currentScript.dataset;
  const style = document.querySelector('link[rel="stylesheet"]');
  const fetchAhead = () => {
    for (const href of modules.split(' ')) {
      const link = document.createElement('link');
      link.rel = 'modulepreload';
      link.href = href;
      document.head.append(link);
    }
  };
  if (style.sheet) fetchAhead();   // it is there already
  else style.addEventListener('load', fetchAhead, { once: true });
}
