// Why: In a content script a page element with the id browser hides this global, so ask for its runtime.
export const api = globalThis.browser?.runtime?.id ? globalThis.browser : globalThis.chrome;
export { BROWSER, DEMO_BUILD, TEST_BUILD } from './build-flags.mjs';   // re-export only; see build-flags.mjs
// pinpointOnSelect: "Show Pinpoint when I select text" (D11, absent = off); askPick: the composer's {model, effort} (D12).
export const STORAGE_KEYS = Object.freeze({ baseUrl: 'worca.baseUrl', token: 'worca.token', pairedId: 'worca.pairedId', pinpointOnSelect: 'worca.pinpointOnSelect', askPick: 'worca.askPick' });
// Keys an older build stored and nothing reads any more; the sidebar removes them at startup (the theme choice: the
// sidebar and Pinpoint now always follow the browser's colour scheme).
export const LEGACY_STORAGE_KEYS = Object.freeze(['worca.theme']);
