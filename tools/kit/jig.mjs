import { describe } from '/kit/describe.mjs';
import { COMPONENTS } from '/kit/registry.mjs';
import { createInspector } from '/kit/inspect.mjs';
import { createDock } from '/kit/dock.mjs';

const loadRules = () => fetch('/kit/outside-look.json', { cache: 'no-store' }).then((r) => {
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}).then((j) => j.rules);

createInspector({ win: window, describe, components: COMPONENTS, loadRules });
createDock({ win: window });
