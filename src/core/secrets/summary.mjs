import { mcpSecretLiteralCount, mcpSecretRefs } from '../mcp/store.mjs';
import { installedPluginNames, pluginSecretLiterals, pluginSecretRefs } from '../plugin-config.mjs';
import { worcaHome } from '../projects.mjs';
import { proxyLoginLiteral, storedRef } from '../proxy-credentials.mjs';
import { readSettings, settingsSecretLiterals } from '../settings.mjs';
import { isVaultRef } from './refs.mjs';
import { settingsSecretSlots } from './settings-resolver.mjs';
import { ownsSettingsHome } from './settings-vault.mjs';

const zero = () => ({ settings: 0, mcp: 0, plugin: 0, proxy: 0 });
const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };

export function settingsKeysHere({ home } = {}) {
  return safe(() => ownsSettingsHome(home ?? worcaHome()), false);
}

export function secretCounts({ home } = {}) {
  const h = home ?? worcaHome();
  const vault = zero();
  const files = zero();
  if (safe(() => ownsSettingsHome(h), false)) {
    const s = safe(() => readSettings(), {});
    vault.settings = safe(() => settingsSecretSlots(s).filter((slot) => isVaultRef(slot.value)).length, 0);
    files.settings = safe(() => settingsSecretLiterals(s).length, 0);
  }
  vault.mcp = safe(() => mcpSecretRefs().length, 0);
  files.mcp = safe(() => mcpSecretLiteralCount(), 0);
  for (const name of safe(() => installedPluginNames(), [])) {
    vault.plugin += safe(() => pluginSecretRefs(name).length, 0);
    files.plugin += safe(() => pluginSecretLiterals(name).length, 0);
  }
  vault.proxy = safe(() => (storedRef(h) ? 1 : 0), 0);
  files.proxy = safe(() => { const p = proxyLoginLiteral({ home: h }); return p && !p.insecure ? 1 : 0; }, 0);
  return { vault, files };
}
