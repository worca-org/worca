import { join, resolve } from 'node:path';
import process from 'node:process';
import { argsWith, benchStopper } from './shared.mjs';

function scriptHelp(runtimes) {
  return `worca script: registered scripts (script cards): list, author, test

Usage:
  worca script list [--json]                      Every registered script (key, name, origin, runtime, cases)
  worca script show <key> [--json]                One script: meta, resolved file or command, source
  worca script new <key> [--runtime ${runtimes.join('|')}] [--from <key>]
                                                  A user script from the template, or a copy of another
  worca script rm <key>                           Delete a user script
  worca script test <key> [options]               Run it once in a bench folder

worca script test options:
  --case <id>             Run one saved case (not combinable with the value flags below)
  --all                   Run every saved case, in order
  --param <id>=<value>    Param value; repeatable
  --input <port>=<value>  Bound input; repeatable. <value> is text, @<file>, or
                          fired for a void port; @@ starts a literal @
  --cwd <dir>             Working dir for this run (default: a scratch folder)
  --project <key>         Working dir = a registered project's checkout
  --timeout <s>           Timeout in seconds, 1 to 86400 (default: the script's own)
  --json                  The full result as JSON on stdout

Lines stream to stderr; the result goes to stdout.
worca script test exit codes: with an expectation 0 all passed, 1 any failed; without
one 0 clean, 1 blocking; 2 an execution error, a timeout, bad arguments or an unknown
key. Every other verb: 0 ok, 1 failure, 2 usage/validation errors.
`;
}

const scriptPortLine = (m) => (m.ports === 'config' ? 'ports per card' : (m.portSummary || ''));

function splitAssign(flag, spec, fail) {
  const eq = String(spec).indexOf('=');
  if (eq <= 0) fail(`${flag} must be <name>=<value> (got "${spec}")`);
  return [String(spec).slice(0, eq), String(spec).slice(eq + 1)];
}

function coerceParamValue(def, raw) {
  if (def.type === 'number') {
    const n = String(raw).trim() === '' ? NaN : Number(raw);
    if (!Number.isFinite(n)) return { error: `--param ${def.id}: "${raw}" is not a number` };
    return { value: n };
  }
  if (def.type === 'boolean') {
    if (/^(1|true|yes|on)$/i.test(raw)) return { value: true };
    if (/^(0|false|no|off)$/i.test(raw)) return { value: false };
    return { error: `--param ${def.id}: "${raw}" is not true or false` };
  }
  return { value: String(raw) };
}

async function readInputSpec(port, raw) {
  if (port.type === 'void') {
    if (raw !== 'fired') return { error: `--input ${port.id}: a void port takes "fired" (got "${raw}")` };
    return { value: { fired: true } };
  }
  if (raw.startsWith('@@')) return { value: { text: raw.slice(1) } };
  if (raw.startsWith('@')) {
    const path = resolve(process.cwd(), raw.slice(1));
    const { readFile, stat } = await import('node:fs/promises');
    const { MAX_CASE_INPUT_BYTES } = await import('../shared/graph/script-cases.mjs');
    try {
      if ((await stat(path)).size > MAX_CASE_INPUT_BYTES) {
        return { error: `--input ${port.id}: ${path} is over ${MAX_CASE_INPUT_BYTES} bytes` };
      }
      return { value: { text: await readFile(path, 'utf8') } };
    } catch (e) { return { error: `--input ${port.id}: cannot read ${path} (${e.message})` }; }
  }
  return { value: { text: raw } };
}

function benchExitCode(r) {
  if (r.status === 'stopped') return 2;
  if (r.expect) return r.expect.pass ? 0 : 1;
  if (r.status === 'clean') return 0;
  if (r.status === 'blocking') return 1;
  return 2;
}

function printBenchResult(key, r, { out, c }) {
  const dur = `${((r.durationMs || 0) / 1000).toFixed(1)}s`;
  const exit = r.exitCode == null ? '' : `\texit ${r.exitCode}`;
  out(`${key}\t${r.runtime}\t${r.status}${exit}\t${dur}${r.draft ? '\tdraft' : ''}`);
  if (r.summary) out(`  ${r.summary}`);
  if ((r.fired || []).length) out(`  fired: ${r.fired.join(', ')}`);
  if (r.expect && r.status !== 'stopped') {
    out(`  expect: ${r.expect.pass ? c('green', 'pass') : c('red', 'fail')}`);
    for (const d of r.expect.diffs || []) out(`    ${d}`);
  }
  const fired = new Set(r.fired || []);
  for (const [port, o] of Object.entries(r.outputs || {})) {
    if (!(fired.has(port) || (r.error && o.bytes))) continue;
    out(o.type === 'void' ? `  ${port}\tvoid` : `  ${port}\t${o.path}\t${o.bytes} bytes${o.truncated ? '\ttruncated' : ''}`);
  }
  if (r.envelopePath) out(`  envelope\t${r.envelopePath}`);
  if (r.error) {
    out(`  ${c('red', 'error')}: ${r.error.message}`);
    for (const l of r.error.tail || []) out(`    ${l}`);
  }
  for (const w of r.warnings || []) out(`  ${c('yellow', 'warn')}\t${w}`);
}

function printCaseRun(key, r, { out, c }) {
  for (const row of r.cases || []) {
    const ok = benchExitCode(row.result) === 0;
    out(`${ok ? c('green', '✓') : c('red', '✗')} ${key}/${row.caseId}\t${row.result.status}`
      + `\t${((row.result.durationMs || 0) / 1000).toFixed(1)}s`);
    for (const d of (row.result.expect && row.result.expect.diffs) || []) out(`    ${d}`);
    if (row.result.error) out(`    ${row.result.error.message}`);
  }
  let { passed, failed, unchecked } = r;
  for (const row of r.cases || []) {
    if (row.result.status !== 'stopped') continue;
    if (!row.result.expect) unchecked -= 1;
    else if (row.result.expect.pass) passed -= 1;
    else continue;
    failed += 1;
  }
  out(`${passed} passed, ${failed} failed, ${unchecked} unchecked`);
}

async function scriptTest(rest, store, { out, c, fail }) {
  const pluginArgs = argsWith(fail);
  const a = pluginArgs(rest, ['--case', '--cwd', '--project', '--timeout'], ['--all', '--json'], ['--param', '--input']);
  const key = a._[0];
  if (!key) {
    fail('Usage: worca script test <key> [--case <id> | --all] [--param id=value]… '
      + '[--input port=value]… [--cwd <dir> | --project <key>] [--timeout <s>] [--json]');
  }
  if (a.case !== undefined && a.all) fail('--case and --all are mutually exclusive');
  if (a.cwd !== undefined && a.project !== undefined) fail('--cwd and --project are mutually exclusive');
  const byCase = a.case !== undefined || a.all === true;
  const typed = [['--param', a.param], ['--input', a.input], ['--cwd', a.cwd], ['--project', a.project], ['--timeout', a.timeout]]
    .filter(([, v]) => v !== undefined).map(([f]) => f);
  if (byCase && typed.length) {
    fail(`${typed.join(', ')} cannot be combined with ${a.all ? '--all' : '--case'}: a saved case carries its own setup`);
  }

  const data = await store.readScript(key);
  if (!data) {
    process.stderr.write(`worca script test: unknown script "${key}"\n`);
    return 2;
  }
  const meta = data.meta;

  let request;
  if (a.all) {
    if (!((data.cases || []).length + (data.userCases || []).length)) {
      process.stderr.write(`no saved cases for "${key}"\n`);
      if (a.json) process.stdout.write(JSON.stringify({ cases: [], passed: 0, failed: 0, unchecked: 0 }, null, 2) + '\n');
      return 0;
    }
    request = { key, all: true };
  } else if (a.case !== undefined) {
    request = { key, caseId: a.case };
  } else {
    const config = meta.ports === 'config';
    const ports = config
      ? (meta.defaultPorts || { inputs: [], outputs: [] })
      : { inputs: meta.inputs || [], outputs: meta.outputs || [] };
    const params = {};
    for (const spec of a.param || []) {
      const [id, raw] = splitAssign('--param', spec, fail);
      const def = (meta.params || []).find((p) => p.id === id);
      if (!def) {
        process.stderr.write(`worca script test: unknown param "${id}" for script "${key}"\n`);
        return 2;
      }
      const r = coerceParamValue(def, raw);
      if (r.error) { process.stderr.write(`worca script test: ${r.error}\n`); return 2; }
      params[id] = r.value;
    }
    const inputs = {};
    for (const spec of a.input || []) {
      const [id, raw] = splitAssign('--input', spec, fail);
      const port = (ports.inputs || []).find((p) => p.id === id);
      if (!port) {
        process.stderr.write(`worca script test: unknown input port "${id}" for script "${key}"\n`);
        return 2;
      }
      const r = await readInputSpec(port, raw);
      if (r.error) { process.stderr.write(`worca script test: ${r.error}\n`); return 2; }
      inputs[id] = r.value;
    }
    let timeoutMs;
    if (a.timeout !== undefined) {
      const s = Number(a.timeout);
      if (!Number.isFinite(s) || s < 1 || s > 86400) fail(`--timeout must be between 1 and 86400 seconds (got ${a.timeout})`);
      timeoutMs = Math.round(s * 1000);
    }
    const cwd = a.cwd !== undefined ? { kind: 'dir', dir: resolve(process.cwd(), a.cwd) }
      : a.project !== undefined ? { kind: 'project', projectKey: a.project }
        : { kind: 'scratch' };
    request = { key, params, inputs, cwd, ...(config ? { ports } : {}), ...(timeoutMs ? { timeoutMs } : {}) };
  }

  const { runBenchOnce } = await import('../core/script-bench.mjs');
  const stopper = benchStopper();
  let result;
  try {
    result = await runBenchOnce(request, {
      allowDirCwd: true,

      onLine: (ev) => {
        const tag = ev && ev.caseId ? `[${ev.caseId}] ` : '';
        process.stderr.write(`${tag}${String((ev && ev.text) || '').replace(/\n$/, '')}\n`);
      },
      onBench: stopper.onBench,
    });
  } catch (e) {
    process.stderr.write(`worca script test: ${e && e.message ? e.message : e}\n`);
    return 2;
  } finally {
    stopper.release();
  }

  const multi = Array.isArray(result.cases);
  const code = multi
    ? (result.cases || []).reduce((worst, row) => Math.max(worst, benchExitCode(row.result)), 0)
    : benchExitCode(result);
  if (a.json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  else if (multi) printCaseRun(key, result, { out, c });
  else printBenchResult(key, result, { out, c });
  return code;
}

export async function cmdScript(argv, { out, c, fail }) {
  const pluginArgs = argsWith(fail);
  const verb = argv[0];
  const rest = argv.slice(1);
  const { SCRIPT_RUNTIMES } = await import('../shared/graph/script-meta.mjs');
  if (!verb || verb === 'help') {
    process.stdout.write(scriptHelp(SCRIPT_RUNTIMES));
    return 0;
  }
  const store = await import('../core/script-store.mjs');
  try {
    switch (verb) {
      case 'list': {
        const a = pluginArgs(rest, [], ['--json']);
        const list = await store.listScripts();
        if (a.json) {
          process.stdout.write(JSON.stringify(list, null, 2) + '\n');
          return 0;
        }
        for (const m of list) {
          out(`${m.key}\t${m.displayName || m.key}\t${m.origin}\t${m.runtime}\t${m.caseCount || 0}`);
        }
        return 0;
      }

      case 'show': {
        const a = pluginArgs(rest, [], ['--json']);
        const key = a._[0];
        if (!key) fail('Usage: worca script show <key> [--json]');
        const data = await store.readScript(key);
        if (!data) {
          process.stderr.write(`worca script show: unknown script "${key}"\n`);
          return 2;
        }
        if (a.json) {
          process.stdout.write(JSON.stringify(data, null, 2) + '\n');
          return 0;
        }
        const m = data.meta;
        const row = (label, value) => { if (value !== '' && value != null) out(`${label.padEnd(13)}${value}`); };
        row('key', m.key);
        row('name', m.displayName || m.key);
        row('description', m.description);
        row('origin', m.origin);
        row('runtime', m.runtime);
        row('file', data.sourcePath || m.commandResolved || '');
        row('ports', scriptPortLine(m));
        row('params', (m.params || []).map((p) => `${p.id}: ${p.type}${p.required ? ' *' : ''}`).join(', '));
        row('timeout', `${Math.round((m.timeoutMs || 0) / 1000)}s`);
        row('cases', `${(data.cases || []).length} shipped, ${(data.userCases || []).length} yours`);
        if (data.source) {
          out('');
          process.stdout.write(data.source.endsWith('\n') ? data.source : `${data.source}\n`);
        }
        if (data.sourceTruncated) out(c('yellow', `(source truncated; read ${data.sourcePath})`));
        return 0;
      }

      case 'new': {
        const a = pluginArgs(rest, ['--runtime', '--from'], []);
        const key = a._[0];
        if (!key) fail(`Usage: worca script new <key> [--runtime ${SCRIPT_RUNTIMES.join('|')}] [--from <key>]`);
        if (a.from) {
          if (a.runtime !== undefined) fail(`--runtime cannot be combined with --from: a copy keeps the runtime of "${a.from}"`);
          const copy = await store.duplicateScript(a.from, key, 'cli');
          out(`created\t${copy.meta.key}\t(copy of ${a.from})`);
          return 0;
        }
        const runtime = a.runtime || 'node';
        if (!SCRIPT_RUNTIMES.includes(runtime)) {
          fail(`--runtime must be one of ${SCRIPT_RUNTIMES.join(', ')} (got ${runtime})`);
        }
        const tpl = await import('../shared/graph/script-templates.mjs');
        const written = await store.createScript({
          meta: tpl.scriptMetaTemplate(key, runtime),
          source: tpl.scriptSourceTemplate(runtime),
          sourceWin32: runtime === 'shell' ? tpl.scriptSourceTemplate(runtime, { win32: true }) : undefined,
          by: 'cli',
        });
        const { userScriptsDir } = await import('../core/script-registry.mjs');
        const dir = userScriptsDir();
        out(`created\t${join(dir, `${key}.meta.json`)}`);
        const files = typeof written.meta.file === 'string'
          ? [written.meta.file]
          : Object.values(written.meta.file || {});
        for (const f of files) out(`created\t${join(dir, f)}`);
        return 0;
      }

      case 'rm': {
        const a = pluginArgs(rest);
        const key = a._[0];
        if (!key) fail('Usage: worca script rm <key>');
        await store.deleteScript(key);
        out(`removed\t${key}`);
        return 0;
      }

      case 'test':
        return await scriptTest(rest, store, { out, c, fail });

      default:
        fail(`unknown script verb "${verb}"; see: worca script help`);
    }
  } catch (err) {
    process.stderr.write(`worca script ${verb}: ${err && err.message ? err.message : err}\n`);
    return err && (err.code === 'NOT_FOUND' || err.code === 'BAD_REQUEST') ? 2 : 1;
  }
}
