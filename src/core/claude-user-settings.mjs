import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isSignInEnvKey } from './engines/claude-sign-in.mjs';
import { managedSettingsFiles } from './skills-registry/host.mjs';

export function userClaudeSignIn({ env = process.env, home, read = (p) => readFileSync(p, 'utf8') } = {}) {
  try {
    const dir = typeof env?.CLAUDE_CONFIG_DIR === 'string' && env.CLAUDE_CONFIG_DIR.trim()
      ? env.CLAUDE_CONFIG_DIR.trim() : join(home ?? homedir(), '.claude');
    let raw;
    try { raw = String(read(join(dir, 'settings.json'))); } catch (err) {
      return !(err && (err.code === 'ENOENT' || err.code === 'ENOTDIR'));
    }
    const text = raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw;
    if (!text.trim()) return false;
    let s;
    try { s = JSON.parse(text); } catch { return true; }
    if (!s || typeof s !== 'object' || Array.isArray(s)) return false;
    for (const key of ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport']) if (typeof s[key] === 'string' && s[key] !== '') return true;
    const e = s.env;
    return !!e && typeof e === 'object' && !Array.isArray(e) && Object.keys(e).some(isSignInEnvKey);
  } catch { return false; }
}

export function claudeSettingsEnv({ env = process.env, home, cwd, sources, read = (p) => readFileSync(p, 'utf8') } = {}) {
  const dir = typeof env?.CLAUDE_CONFIG_DIR === 'string' && env.CLAUDE_CONFIG_DIR.trim()
    ? env.CLAUDE_CONFIG_DIR.trim() : join(home ?? homedir(), '.claude');
  const loads = (name) => !Array.isArray(sources) || sources.includes(name);
  const files = [...(loads('user') ? [join(dir, 'settings.json')] : []),
    ...(cwd && loads('project') ? [join(cwd, '.claude', 'settings.json')] : []),
    ...(cwd && loads('local') ? [join(cwd, '.claude', 'settings.local.json')] : []),
    ...managedSettingsFiles(process.platform, env)];
  const out = {};
  for (const file of files) {
    try {
      const raw = String(read(file));
      const s = JSON.parse(raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw);
      const e = s && typeof s === 'object' ? s.env : null;
      if (!e || typeof e !== 'object' || Array.isArray(e)) continue;
      for (const [k, v] of Object.entries(e)) if (typeof v === 'string') out[k] = v;
    } catch {}
  }
  return out;
}
