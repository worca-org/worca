export const BROWSER = typeof __WORCA_EXT_BROWSER__ === 'string' ? __WORCA_EXT_BROWSER__ : 'chrome';
export const TEST_BUILD = typeof __WORCA_EXT_TEST__ === 'boolean' ? __WORCA_EXT_TEST__ : false;
export const BUILD_BASE_URL = typeof __WORCA_EXT_DEFAULT_BASE_URL__ === 'string' ? __WORCA_EXT_DEFAULT_BASE_URL__ : '';
export const DEMO_BUILD = typeof __WORCA_EXT_DEMO__ === 'boolean' ? __WORCA_EXT_DEMO__ : false;
