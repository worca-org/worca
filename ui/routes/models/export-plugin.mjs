import { defaultEffortsFor, modelEnvRef } from '../../../src/core/model-env.mjs';
import { PLUGIN_NAME_RE as MANIFEST_PLUGIN_NAME_RE, normalizeManifest } from '../../../src/core/plugin-manifest.mjs';
import { listGlobalModels } from '../../../src/core/settings.mjs';
import { isVaultRef } from '../../../src/core/secrets/refs.mjs';
import { isSecretHeaderName } from '../../../src/shared/secret-names.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { badRequest } from '../http.mjs';
import { scrubGitText } from '../../../src/core/git-sync.mjs';

export function register(app, ctx) {
app.post('/api/models/export-plugin', async (req, res) => {
  const b = req.body || {};
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!MANIFEST_PLUGIN_NAME_RE.test(name) || name.length > 64) {
    return badRequest(res, 'name must be kebab-case (e.g. "team-models")');
  }
  const picks = Array.isArray(b.models) ? b.models : [];
  if (!picks.length) return badRequest(res, 'models must be a non-empty array');
  const destRaw = typeof b.dest === 'string' ? b.dest.trim() : '';
  if (!destRaw) return badRequest(res, 'dest is required');
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  const dest = path.resolve(destRaw.startsWith('~') ? path.join(home, destRaw.slice(1)) : destRaw);
  try {
    if (fs.existsSync(dest)) {
      if (!fs.statSync(dest).isDirectory()) return badRequest(res, 'dest exists and is not a directory');
      if (fs.readdirSync(dest).length) return badRequest(res, 'dest folder is not empty');
    }
  } catch (err) {
    return badRequest(res, `dest is not usable: ${err.message}`);
  }

  const globals = listGlobalModels();
  const secretKeyFor = (envKey) => envKey.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const models = [];
  const modelSecrets = new Map();
  const omitted = [];
  const shareableUpstream = (id, upstream) => {
    const out = { ...upstream };
    if (out.apiKey && !modelEnvRef(out.apiKey)) {
      delete out.apiKey;
      omitted.push({ id, what: 'provider key' });
    }
    if (out.baseUrl) {
      let url = null;
      try { url = new URL(out.baseUrl); } catch {}
      if (url && (url.username || url.password)) {
        url.username = '';
        url.password = '';
        out.baseUrl = url.href;
        omitted.push({ id, what: 'base URL credentials' });
      }
    }
    if (out.headers) {
      const kept = {};
      for (const [header, value] of Object.entries(out.headers)) {
        if (isSecretHeaderName(header) && !modelEnvRef(value)) omitted.push({ id, what: `header ${header}` });
        else kept[header] = value;
      }
      if (Object.keys(kept).length) out.headers = kept;
      else delete out.headers;
    }
    return out;
  };
  const defaultEfforts = (entry) => {
    const dflt = defaultEffortsFor(entry.engine);
    return entry.efforts.length === dflt.length && dflt.every((e) => entry.efforts.includes(e));
  };
  for (const pick of picks) {
    const id = pick && typeof pick.id === 'string' ? pick.id.trim() : '';
    const entry = globals.find((m) => m.id.toLowerCase() === id.toLowerCase());
    if (!entry) return badRequest(res, `unknown global model id ${JSON.stringify(id)}`);
    const modes = pick.env && typeof pick.env === 'object' && !Array.isArray(pick.env) ? pick.env : {};
    const env = {};
    for (const [k, mode] of Object.entries(modes)) {
      if (!entry.env || !(k in entry.env)) return badRequest(res, `model ${JSON.stringify(entry.id)} has no env key ${JSON.stringify(k)}`);
      if (mode === 'omit') continue;
      if (mode === 'include') {
        // Why: A vault reference opens only on this machine: exported, it gives teammates a key that cannot work.
        if (isVaultRef(entry.env[k])) omitted.push({ id: entry.id, what: `env ${k}` });
        else env[k] = entry.env[k];
        continue;
      }
      if (mode === 'secret') {
        const skey = secretKeyFor(k);
        if (!skey) return badRequest(res, `cannot derive a secret key from ${JSON.stringify(k)}`);
        if (!modelSecrets.has(skey)) modelSecrets.set(skey, { key: skey, label: k });
        env[k] = { secret: skey };
        continue;
      }
      return badRequest(res, `env mode for ${JSON.stringify(k)} must be include | secret | omit`);
    }
    models.push({
      id: entry.id,
      ...(entry.label !== entry.id ? { label: entry.label } : {}),
      ...(entry.engine && entry.engine !== 'claude' ? { engine: entry.engine } : {}),
      ...(entry.efforts.length && !defaultEfforts(entry) ? { efforts: entry.efforts } : {}),
      ...(Object.keys(env).length ? { env } : {}),
      ...(entry.cost ? { cost: entry.cost } : {}),
      ...(entry.upstream ? { upstream: shareableUpstream(entry.id, entry.upstream) } : {}),
    });
  }

  const manifest = {
    name,
    ...(typeof b.version === 'string' && b.version.trim() ? { version: b.version.trim() } : { version: '0.1.0' }),
    ...(typeof b.description === 'string' && b.description.trim() ? { description: b.description.trim() } : {}),
    models,
    ...(modelSecrets.size ? { modelSecrets: [...modelSecrets.values()] } : {}),
  };
  const norm = normalizeManifest(manifest);
  if (!norm.ok) return badRequest(res, `generated manifest is invalid: ${norm.errors.join('; ')}`);

  const readme = [
    `# ${name}`,
    '',
    manifest.description || 'Worca CC model plugin.',
    '',
    '## Models',
    '',
    ...models.map((m) => `- \`${m.id}\`${m.label ? ` — ${m.label}` : ''}`),
    ...(modelSecrets.size ? [
      '',
      '## Secrets requested at install',
      '',
      ...[...modelSecrets.values()].map((s) => `- \`${s.key}\` (${s.label})`),
      '',
      'Teammates set these under the plugin\'s **Model secrets** after installing;',
      'values live in their local `data/secrets.json` (0600) and never in this repo.',
    ] : []),
    ...(omitted.length ? [
      '',
      '## Not included',
      '',
      'These held a secret, so they are not in this repo. Teammates add their own:',
      '',
      ...omitted.map((o) => `- \`${o.id}\`: ${o.what}`),
    ] : []),
    '',
    '## Publish',
    '',
    '```sh',
    `cd ${dest}`,
    'git init -b main && git add -A && git commit -m "model plugin"',
    'git remote add origin <your-team-repo-url> && git push -u origin main',
    '```',
    '',
    '## Install (teammates)',
    '',
    'worca → Marketplace → Add marketplace → paste the repo URL → Add → Install.',
    'Model secrets are asked for in the install\'s Set up step.',
    '',
  ].join('\n');

  try {
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(dest, 'worca-cc-plugin.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.join(dest, 'README.md'), readme, 'utf8');
  } catch (err) {
    return res.status(500).json({ error: `could not write the scaffold: ${scrubGitText(err.message)}` });
  }
  res.json({
    ok: true, dir: dest, files: ['worca-cc-plugin.json', 'README.md'],
    modelSecrets: [...modelSecrets.values()],
    omitted,
  });
});
}
