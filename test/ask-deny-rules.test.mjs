import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askPathDenied } from '../src/core/ask/deny-rules.mjs';

const HOME = '/Users/zed';
const W = '/Users/zed/.worca-cc';
const CASES = [
  ['Read(//**/worca-cc.db*)', `${W}/worca-cc.db-wal`],
  ['Read(//**/worca.db*)', `${W}/worca.db`],
  ['Read(//**/secrets.json)', '/repo/plugins/p/data/secrets.json'],
  ['Read(//**/worca-vault*)', '/srv/worca/worca-vault.enc'],
  ['Read(//**/chat-marks.key)', '/srv/worca/chat-marks.key'],
  ['Read(//**/.env*)', '/repo/sub/.env.local'],
  ['Read(//**/.worca-cc/settings.json)', `${W}/settings.json`],
  ['Read(//**/.worca-cc/store/**)', `${W}/store/k/run/log.txt`],
  ['Read(//**/.worca-cc/runs/**)', `${W}/runs/r1/checkout/a.js`],
  ['Read(//**/.worca-cc/plugins/**)', `${W}/plugins/p/manifest.json`],
  ['Read(//**/.worca-cc/tmp/**)', `${W}/tmp/ask/mcp-askm_00000001.json`],
  ['Read(//**/.worca-cc/logs/**)', `${W}/logs/ask-web.jsonl`],
  ['Read(//**/.worca-cc/mcp/**)', `${W}/mcp/servers.json`],
  ['Read(//**/.worca-cc/skills/**)', `${W}/skills/library/demo/SKILL.md`],
  ['Read(~/.ssh/**)', `${HOME}/.ssh/id_ed25519`],
  ['Read(~/.aws/**)', `${HOME}/.aws/credentials`],
  ['Read(~/.gnupg/**)', `${HOME}/.gnupg/pubring.kbx`],
  ['Read(~/.kube/**)', `${HOME}/.kube/config`],
  ['Read(~/.docker/**)', `${HOME}/.docker/config.json`],
  ['Read(~/.claude/**)', `${HOME}/.claude/.credentials.json`],
  ['Read(~/.netrc)', `${HOME}/.netrc`],
  ['Read(~/.npmrc)', `${HOME}/.npmrc`],
  ['Read(~/.config/gh/**)', `${HOME}/.config/gh/hosts.yml`],
  ['Read(//proc/**)', '/proc/1/environ'],
  ['Read(//**/proxy-login.json*)', `${W}/proxy-login.json`],
  ['Read(//run/secrets/**)', '/run/secrets/proxy_login'],
  ['Read(//var/run/secrets/**)', '/var/run/secrets/proxy_login'],
  ['Read(//worca/egress/**)', '/worca/egress/state/login.json'],
];

test('each rule denies its sample, and askPathDenied names the first denying rule in list order', () => {
  for (const [rule, path] of CASES) assert.equal(askPathDenied(path, { home: HOME }), rule, path);
});

const WIN_HOME = String.raw`C:\Users\zed`;
const win = (p) => (p.startsWith(HOME) ? WIN_HOME + p.slice(HOME.length) : `C:${p}`).replaceAll('/', '\\');

test('Windows drive paths: each rule denies its sample written as a C: path, under a Windows home', () => {
  for (const [rule, path] of CASES) {
    if (['Read(//proc/**)', 'Read(//run/secrets/**)', 'Read(//var/run/secrets/**)', 'Read(//worca/egress/**)'].includes(rule)) continue;
    assert.equal(askPathDenied(win(path), { home: WIN_HOME }), rule, win(path));
  }
  assert.equal(askPathDenied('c:/repo/sub/.env', { home: WIN_HOME }), 'Read(//**/.env*)', 'a lower-case drive letter');
  assert.equal(askPathDenied(String.raw`D:\work\plugins\p\data\secrets.json`, { home: WIN_HOME }), 'Read(//**/secrets.json)', 'another drive');
  assert.equal(askPathDenied(String.raw`\\server\share\repo\.env`, { home: WIN_HOME }), 'Read(//**/.env*)', 'a UNC path');
});

