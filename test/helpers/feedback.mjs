export const cardAlertOf = (card) => {
  const a = card?.querySelector('.card-alert');
  return a ? { title: a.querySelector('.ca-title')?.textContent || '', detail: a.querySelector('.ca-detail')?.textContent || '' } : null;
};
export const edit = (window, node, value) => {
  if (node.type === 'checkbox' || node.type === 'radio') node.checked = value; else node.value = value;
  node.dispatchEvent(new window.Event('input', { bubbles: true }));
  node.dispatchEvent(new window.Event('change', { bubbles: true }));
};
