import { levelShows } from './ui-level.mjs';

export const LIST_FIELD = 'input:not([type="checkbox"]), textarea, select, [contenteditable="true"]';

export function isMac(win) {
  const nav = win?.navigator;
  return /mac|iphone|ipad|ipod/i.test(String(nav?.userAgentData?.platform || nav?.platform || ''));
}

const ARROWS = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };
const MAC = { mod: '⌘', alt: '⌥', shift: '⇧', Backspace: '⌫', Enter: '↵', Escape: 'Esc', Space: 'Space' };
const PC = { mod: 'Ctrl', alt: 'Alt', shift: 'Shift', Backspace: 'Backspace', Enter: 'Enter', Escape: 'Esc', Space: 'Space' };

export function keyGlyph(token, mac) {
  return ARROWS[token] || (mac ? MAC : PC)[token] || String(token).toUpperCase();
}

export function keyHint(tokens, mac) {
  const g = tokens.map((t) => keyGlyph(t, mac));
  return mac ? g.join('') : g.join('+');
}

export function listKeyAction(e, { size = 0, list = 'runs', level } = {}) {
  if (e.key === 'Escape') return size > 0 ? 'clear' : null;
  if (e.inField) return null;
  if (e.metaKey || e.ctrlKey) return !e.altKey && (e.key === 'a' || e.key === 'A') ? 'all' : null;
  if (e.altKey) return null;
  if (e.key === '?') return 'help';
  if (e.key === ' ') return e.targetIsRow ? 'toggle' : null;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') return `${e.shiftKey ? 'extend-' : ''}${e.key === 'ArrowDown' ? 'down' : 'up'}`;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const adv = list !== 'runs' || levelShows(level, 'advanced');
  if (e.shiftKey) return k === 'g' && adv ? 'leave-group' : null;
  switch (k) {
    case 'j': return 'down';
    case 'k': return 'up';
    case 'Enter': return e.targetIsRow ? 'open' : null;
    case 'ArrowRight': return 'unfold';
    case 'ArrowLeft': return 'fold';
    case '.': return 'menu';
    case 'e': return 'archive';
    case 's': return list === 'runs' ? 'stop' : null;
    case 'r': return list === 'chats' ? 'rename' : null;
    case 'p': return list === 'chats' ? 'pin' : null;
    case 'g': return adv ? 'add-to-group' : null;
    case 'Backspace': case 'Delete': return adv ? 'delete' : null;
    default: return null;
  }
}

export function chatPageKeyAction(e, { mac = false } = {}) {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.altKey && !e.shiftKey && e.code === 'KeyN' && (mac || /^n$/i.test(e.key))) return 'new-chat';
  if (mod && !e.altKey && !e.shiftKey && (e.code === 'Backslash' || e.key === '\\')) return 'toggle-list';
  if (mod && !e.altKey && e.shiftKey && e.code === 'KeyL') return 'focus-list';
  if (e.altKey && !mod && !e.shiftKey && !e.inField && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) return e.key === 'ArrowUp' ? 'prev-chat' : 'next-chat';
  return null;
}
