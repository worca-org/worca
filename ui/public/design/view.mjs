const DESIGN_ID = /^d_[0-9a-f]{12}$/;

export function mountDesignView(deps = {}) {
  const { win, route, openDesign } = deps;
  let shown = false;

  const view = {
    async show(param = '') {
      const id = typeof param === 'string' ? param : '';
      shown = true;
      if (id !== '' && DESIGN_ID.test(id) && typeof openDesign === 'function') {
        await openDesign(id);
        return;
      }
      if (id !== '') route?.('');
    },
    leave() {
      if (!shown) return;
      shown = false;
    },
    destroy() {
      view.leave();
      if (win && win.__design?.view === view) delete win.__design;
    },
  };
  if (win) win.__design = { view };
  return view;
}
