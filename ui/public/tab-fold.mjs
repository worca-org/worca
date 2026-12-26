const px = (n) => (Number.isFinite(n) ? n : 0);

export function foldTabs({ tabs, active, avail, gap, more }) {
  const folded = [];
  if (!(avail > 0)) return folded;
  const fits = () => {
    const widths = tabs.filter((t) => !folded.includes(t.key)).map((t) => px(t.width));
    if (folded.length) widths.push(px(more));
    const drawn = widths.reduce((sum, w) => sum + w, 0) + px(gap) * (widths.length - 1);
    return drawn <= avail + 0.5;
  };
  for (const { key } of tabs.filter((t) => t.key !== 'overview' && t.key !== active).reverse()) {
    if (fits()) break;
    folded.push(key);
  }
  return folded;
}
