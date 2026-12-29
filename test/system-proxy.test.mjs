import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { evaluatePac } from '../src/core/pac-eval.mjs';

const PAC = `function FindProxyForURL(url, host) {
  if (isPlainHostName(host) || shExpMatch(host, "*.corp.example.com")) return "DIRECT";
  if (isInNet(dnsResolve(host), "10.0.0.0", "255.0.0.0")) return "DIRECT";
  return "PROXY proxy.example.com:8080; PROXY backup.example.com:3128; DIRECT";
}`;



test('PAC sandbox: no file access, no processes, a time limit, and DNS answered by the parent', async () => {
  const esc = (body) => `function FindProxyForURL(){ try { const P = this.constructor.constructor("return process")(); ${body} } catch (e) { return "BLOCKED " + (e && e.message); } }`;
  const marker = join(tmpdir(), `worca-pac-${process.pid}`);
  for (const body of [
    'return "READ " + P.getBuiltinModule("fs").readFileSync("/etc/hosts", "utf8");',
    `P.getBuiltinModule("fs").writeFileSync(${JSON.stringify(marker)}, "x"); return "WROTE";`,
    'return "RAN " + P.getBuiltinModule("child_process").execSync("id");',
  ]) assert.match((await evaluatePac(esc(body), 'https://api.anthropic.com/')).raw, /^BLOCKED /, body);
  const globals = await evaluatePac('function FindProxyForURL(){ return [typeof process, typeof require, typeof fetch, typeof WebSocket].join(","); }', 'https://api.anthropic.com/');
  assert.equal(globals.raw, 'undefined,undefined,undefined,undefined');
  assert.equal(existsSync(marker), false); rmSync(marker, { force: true });
  for (const reach of ['this', '__in', '__in.dns', '__run']) {
    const r = await evaluatePac(`function FindProxyForURL(){ try { return "RAN " + ${reach}.constructor.constructor("return 1")(); } catch (e) { return "BLOCKED"; } }`, 'https://api.anthropic.com/');
    assert.equal(r.raw, 'BLOCKED', `no way out through ${reach}`);
  }
  assert.deepEqual(await evaluatePac('while (true) {}', 'https://api.anthropic.com/'), { error: 'the PAC file took too long' });
  assert.deepEqual(await evaluatePac('var x = 1;', 'https://api.anthropic.com/'), { error: 'the PAC file has no FindProxyForURL function' });
  const asked = [];
  const r = await evaluatePac(PAC, 'https://api.anthropic.com/', { dnsLookup: async (h) => { asked.push(h); return '10.1.2.3'; } });
  assert.deepEqual([asked, r.raw], [['api.anthropic.com'], 'DIRECT'], 'an address in 10/8 goes direct');
});
