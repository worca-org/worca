// tools/isolated-home-preload.mjs
// `node --import ./tools/isolated-home-preload.mjs …`: runs before the script's own modules, and points HOME, USERPROFILE
// and WORCA_HOME at one folder (WORCA_HOME when given, else a new temp folder), so the npm smoke scripts never touch the
// person's settings file.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { applyIsolatedHome } from '../src/core/isolated-home.mjs';

applyIsolatedHome(resolve(process.env.WORCA_HOME?.trim() || mkdtempSync(join(tmpdir(), 'worca-smoke-home-'))));
