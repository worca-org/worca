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
  if (style.sheet) fetchAhead();
  else style.addEventListener('load', fetchAhead, { once: true });
}
