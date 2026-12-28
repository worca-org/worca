const MAX_NAME = 200;

export function keyName(key) {
  const name = typeof key?.name === 'string' ? key.name : '';
  return name.replace(/\p{Cc}/gu, ' ').trim().slice(0, MAX_NAME);
}

export function noticeLines(notice, { surface = 'cli' } = {}) {
  const keys = Array.isArray(notice?.keys) ? notice.keys.map(keyName).filter(Boolean) : [];
  const n = keys.length;
  const left = Number.isInteger(notice?.left) && notice.left > 0 ? notice.left : 0;
  const moved = `Worca moved ${n} saved ${n === 1 ? 'secret' : 'secrets'} into the vault.`;
  const label = typeof notice?.label === 'string' ? notice.label.replace(/\p{Cc}/gu, ' ').trim() : '';
  const lines = [surface === 'cli' && label ? `${moved} Its key is kept in ${label}.` : moved];
  lines.push('These keys are now in the vault:');
  for (const k of keys) lines.push(`  - ${k}`);
  if (left) lines.push(`${left} ${left === 1 ? 'secret was' : 'secrets were'} left in the config file (too large, or saved for another Worca home).`);
  if (surface === 'cli') {
    lines.push('Run `worca secrets ack` to dismiss this message, or press Got it in Settings › General › Secret vault.');
  }
  return lines;
}

const serverName = (id) => { const s = String(id ?? ''); const i = s.indexOf(':'); return i >= 0 ? s.slice(i + 1) : s; };

export function settingsKeyName({ path = [], modelId } = {}) {
  if (path[0] === 'models') {
    const id = String(modelId ?? path[1]);
    return path[2] === 'env' ? `Model ${id}: env ${path[3]}` : `Model ${id}: upstream API key`;
  }
  return `Provider key: ${path.slice(1, -1).join(' ')}`;
}

export function mcpKeyName({ set, server, key } = {}) {
  return `MCP set ${set}, server ${serverName(server)}: ${key}`;
}

export function pluginKeyName({ name, profile, key } = {}) {
  return `Plugin ${name}, profile ${profile}: ${key}`;
}

export const PROXY_KEY_NAME = 'Proxy login';
