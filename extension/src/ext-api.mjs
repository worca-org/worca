// Why: In a content script a page element with the id browser hides this global, so ask for its runtime.
export const api = globalThis.browser?.runtime?.id ? globalThis.browser : globalThis.chrome;
export { BROWSER, DEMO_BUILD, TEST_BUILD } from './build-flags.mjs';
export const STORAGE_KEYS = Object.freeze({ baseUrl: 'worca.baseUrl', token: 'worca.token', pairedId: 'worca.pairedId', pinpointOnSelect: 'worca.pinpointOnSelect', askPick: 'worca.askPick' });
export const LEGACY_STORAGE_KEYS = Object.freeze(['worca.theme']);
