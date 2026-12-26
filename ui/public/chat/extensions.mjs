const cards = new Map();
const addons = [];

export function registerChatCard(type, build) {
  if (typeof type !== 'string' || !type) throw new TypeError('registerChatCard: type must be a non-empty string');
  if (typeof build !== 'function') throw new TypeError('registerChatCard: build must be a function');
  cards.set(type, build);
}

export function chatCardBuilder(type) {
  return typeof type === 'string' && cards.has(type) ? cards.get(type) : null;
}

export function registerComposerAddon(addon) {
  if (!addon || typeof addon !== 'object' || typeof addon.id !== 'string' || !addon.id) {
    throw new TypeError('registerComposerAddon: addon.id must be a non-empty string');
  }
  if (typeof addon.mount !== 'function') throw new TypeError('registerComposerAddon: addon.mount must be a function');
  const at = addons.findIndex((a) => a.id === addon.id);
  if (at >= 0) addons[at] = addon;
  else addons.push(addon);
}

export function composerAddons() {
  return addons.slice();
}

export function _resetChatExtensions() {
  cards.clear();
  addons.length = 0;
}
