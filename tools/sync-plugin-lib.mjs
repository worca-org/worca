#!/usr/bin/env node
// tools/sync-plugin-lib.mjs — copy the shared lib/ files of one plugin over the same-named files of the other plugins.
// Plugins are self-contained, so shared code is vendored into each one's lib/, and test/chat-lib-drift.test.mjs holds
// the copies byte-identical. Edit the copy in the canon plugin, then run this. The canon of the chat plugins' files is
// plugins/telegram-chat; html-md.mjs is not among them, its canon is plugins/jira-source.
//   node tools/sync-plugin-lib.mjs [--from plugins/telegram-chat]
// It never creates a file: a plugin carries only the shared files it uses.
import { copyFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { flagArgs } from '../src/cli/args.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGINS = join(ROOT, 'plugins');

function refuse(why) {
  console.error(`${why}\nusage: node tools/sync-plugin-lib.mjs [--from plugins/telegram-chat]`);
  process.exit(2);
}

const args = flagArgs(process.argv.slice(2), { value: ['--from'] }, ({ kind, flag }) =>
  refuse(kind === 'missing' ? `${flag} needs a plugin folder` : `unknown flag ${flag}`));
if (args._.length) refuse(`unexpected argument ${args._[0]}`);

const canon = resolve(ROOT, args.from ?? 'plugins/telegram-chat');
if (dirname(canon) !== PLUGINS || !existsSync(join(canon, 'lib'))) refuse(`${args.from} is not a plugin with a lib/ folder`);

const files = readdirSync(join(canon, 'lib'), { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
let copied = 0;
for (const plugin of readdirSync(PLUGINS)) {
  if (join(PLUGINS, plugin) === canon) continue;
  for (const file of files) {
    const from = join(canon, 'lib', file);
    const to = join(PLUGINS, plugin, 'lib', file);
    if (!existsSync(to) || readFileSync(to).equals(readFileSync(from))) continue;
    // Why: This overwrites the other plugins' copies: an edit made there, and not in the canon, is lost.
    copyFileSync(from, to);
    copied += 1;
    console.log(`copied ${relative(ROOT, to)}`);
  }
}
if (!copied) console.log(`every copy already equals ${relative(ROOT, canon)}/lib`);
