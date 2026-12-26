import fs from 'node:fs';
import vm from 'node:vm';

const input = fs.readFileSync(0, 'utf8');
const exit = process.exit.bind(process);
const writeOut = (obj) => fs.writeSync(1, `${JSON.stringify(obj)}\n`);

// Why: On Node 22 `--permission` leaves network and signals open, so a script that escapes would have both.
for (const k of ['getBuiltinModule', 'binding', '_linkedBinding', 'kill', 'dlopen', 'mainModule', 'report']) {
  try { Object.defineProperty(process, k, { value: undefined, configurable: false, writable: false }); } catch {}
}
for (const k of ['stdin', 'stdout', 'stderr', 'channel']) {
  try { Object.defineProperty(process, k, { get: () => undefined, configurable: false }); } catch {}
}
for (const k of ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'navigator', 'Request', 'Response', 'Headers', 'BroadcastChannel', 'MessageChannel', 'Worker']) {
  try { delete globalThis[k]; } catch {}
}

const HELPERS = String.raw`
var __needDns = null;
function __resolve(h) {
  h = String(h);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return h;
  if (!Object.prototype.hasOwnProperty.call(__in.dns, h)) { __needDns = h; throw new Error('needDns'); }
  return __in.dns[h];
}
function __ipNum(ip) { return String(ip).split('.').reduce(function (n, p) { return (n * 256) + (Number(p) & 255); }, 0) >>> 0; }
var __DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
function __inRange(v, a, b) { return a <= b ? v >= a && v <= b : v >= a || v <= b; }
function isPlainHostName(h) { return String(h).indexOf('.') < 0; }
function dnsDomainIs(h, d) { h = String(h).toLowerCase(); d = String(d).toLowerCase(); return h.length >= d.length && h.slice(h.length - d.length) === d; }
function localHostOrDomainIs(h, hd) { var a = String(h).toLowerCase(), b = String(hd).toLowerCase(); return a === b || (a.indexOf('.') < 0 && b.indexOf(a + '.') === 0); }
function isResolvable(h) { return __resolve(h) != null; }
function isResolvableEx(h) { return __resolve(h) != null; }
function dnsResolve(h) { return __resolve(h); }
function dnsResolveEx(h) { return __resolve(h) || ''; }
function myIpAddress() { return __in.myIp; }
function myIpAddressEx() { return __in.myIp; }
function isInNet(h, pattern, mask) { var ip = __resolve(h); return ip != null && (__ipNum(ip) & __ipNum(mask)) === (__ipNum(pattern) & __ipNum(mask)); }
function convert_addr(ip) { return __ipNum(ip); }
function dnsDomainLevels(h) { return (String(h).match(/\./g) || []).length; }
function shExpMatch(str, pattern) { return new RegExp('^' + String(pattern).replace(/[.+^$\{\}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i').test(String(str)); }
function weekdayRange(a, b) { var d = new Date().getDay(), i = __DAYS.indexOf(String(a).toUpperCase()), j = b && __DAYS.indexOf(String(b).toUpperCase()) >= 0 ? __DAYS.indexOf(String(b).toUpperCase()) : i; return __inRange(d, i, j); }
function dateRange() { return true; }   // date and time windows are no routing fact Worca can act on: always in range
function timeRange() { return true; }
function alert() {}
function __run() {
  try {
    if (typeof FindProxyForURL !== 'function') return JSON.stringify({ error: 'the PAC file has no FindProxyForURL function' });
    return JSON.stringify({ result: String(FindProxyForURL(__in.url, __in.host)) });
  } catch (e) {
    if (__needDns !== null) return JSON.stringify({ needDns: String(__needDns) });
    return JSON.stringify({ error: 'the PAC file failed (' + String(e && e.message).slice(0, 200) + ')' });
  }
}
`;

function evaluate(raw) {
  let req;
  try { req = JSON.parse(raw); } catch { return { error: 'bad input' }; }
  const data = JSON.stringify({ url: String(req.url), host: String(req.host), dns: req.dns || {}, myIp: String(req.myIp || '127.0.0.1') });
  // Why: Any object of this realm in the context lets a script climb through its constructor to `process`.
  const context = vm.createContext(vm.constants.DONT_CONTEXTIFY, { codeGeneration: { strings: false, wasm: false } });
  try {
    vm.runInContext(`var __in = JSON.parse(${JSON.stringify(data)});${HELPERS}`, context, { timeout: 1000 });
    vm.runInContext(String(req.script), context, { timeout: 1000 });
    const out = vm.runInContext('__run()', context, { timeout: 1000 });
    if (typeof out !== 'string') return { error: 'the PAC file failed (bad answer)' };
    const parsed = JSON.parse(out);
    const pick = (k) => (typeof parsed[k] === 'string' ? parsed[k] : undefined);
    if (pick('needDns') !== undefined) return { needDns: pick('needDns') };
    if (pick('result') !== undefined) return { result: pick('result') };
    return { error: pick('error') || 'the PAC file failed' };
  } catch (err) {
    let code;
    try { code = err && typeof err === 'object' ? Object.getOwnPropertyDescriptor(err, 'code')?.value : undefined; } catch {}
    return { error: code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? 'the PAC file took too long' : 'the PAC file failed' };
  }
}

writeOut(evaluate(input));
// Why: Without the exit, code that the script queued runs next, and an endless loop loses the answer.
exit(0);
