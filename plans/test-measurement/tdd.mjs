// The same agent repairs the same bug twice: once with today's test-first rules, once with the new ones.
// Costs money: it uses the claude command of the person who runs it.
import { spawn } from 'node:child_process';
import { constants, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { must, runTests } from './copies.mjs';

export const ARMS = ['with', 'without'];
const TOOLS = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash(node:*)', 'Bash(npm run:*)', 'Bash(npm test:*)', 'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(ls:*)', 'Bash(rg:*)', 'Bash(grep:*)', 'Bash(sed -n:*)'];

// The task and the side with the fewest results so far come first, so everybody's runs add up.
export function nextTask(tasks, runs) {
  const count = (t) => runs.filter((r) => r.task === t.id).length;
  return [...tasks].sort((a, b) => count(a) - count(b))[0];
}

function rules(dir) {
  const body = readFileSync(join(dir, 'agents/worca-cc-implementer.md'), 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '');
  const { inputs } = JSON.parse(readFileSync(join(dir, 'agents/implementer.meta.json'), 'utf8'));
  return { body, directive: inputs.find((i) => i.id === 'plan').directive };
}

function agent({ dir, home, prompt, system, model, limit }) {
  const env = { ...process.env, WORCA_HOME: home, WORCA_GIT: '1', WORCA_TEST_CONCURRENCY: '2' };
  for (const k of Object.keys(env)) if (/^(GH_|GITHUB_|CLAUDECODE$|CLAUDE_CODE_(ENTRYPOINT|SESSION))/.test(k)) delete env[k];
  const args = ['-p', '--safe-mode', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json', '--model', model, '--max-budget-usd', String(limit),
    '--permission-mode', 'acceptEdits', '--tools', 'Read,Write,Edit,Glob,Grep,Bash', '--append-system-prompt', system, '--allowedTools', TOOLS.join(',')];
  return new Promise((ok, no) => {
    const child = spawn(process.env.WORCA_MEASURE_CLAUDE || 'claude', args, { cwd: dir, env });
    const stop = () => child.kill('SIGTERM'); process.once('exit', stop);
    let out = ''; let err = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.on('error', no);
    child.on('close', () => {
      process.off('exit', stop);
      let r; try { r = JSON.parse(out); } catch { return no(new Error(`claude gave no result: ${(err || out).slice(-400)}`)); }
      if (r.is_error && !/budget|max_turns/i.test(r.subtype ?? '')) return no(new Error(`claude stopped: ${String(r.result ?? r.subtype).slice(0, 400)}`));
      ok(r);
    });
    child.stdin.end(prompt);
  });
}

export async function tddPair({ task, model, limit, patches }, { old, small, home }) {
  const root = join(home, '..'); const patch = join(patches, `${task.id}.patch`);
  const work = Object.fromEntries(ARMS.map((arm) => [arm, join(root, `agent-${arm}`)]));
  for (const dir of Object.values(work)) {
    cpSync(old, dir, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
    must('git', ['apply', patch], dir);
    for (const f of task.hiddenTests) rmSync(join(dir, f));
    // A new history, so that neither the repair nor the hidden tests can be looked up.
    rmSync(join(dir, '.git'), { recursive: true, force: true });
    must('git', ['init', '-q'], dir); must('git', ['add', '-A'], dir);
    must('git', ['-c', 'user.name=measure', '-c', 'user.email=measure@localhost', '-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', 'start'], dir);
  }
  const plan = join(root, 'plan.md');
  writeFileSync(plan, `# Plan\n\n${task.text}\n\nFind the cause in the code and repair it. The plan names no files.\n`);
  const runs = await Promise.allSettled(ARMS.map(async (arm) => {
    const { body, directive } = rules(arm === 'with' ? old : small); const agentHome = join(root, `home-${arm}`); mkdirSync(agentHome);
    const prompt = `Mode: implement.\n\nplan: ${plan}\n${directive}\n\nThe plan:\n\n${readFileSync(plan, 'utf8')}\nNot the full suite: run the tests that cover what you change. Nobody can answer questions. Do not commit.`;
    const from = Date.now(); const r = await agent({ dir: work[arm], home: agentHome, prompt, system: body, model, limit });
    return { arm, r, minutes: (Date.now() - from) / 60000 };
  }));
  const failed = runs.find((x) => x.status === 'rejected'); if (failed) throw failed.reason;
  const out = [];
  for (const { value: { arm, r, minutes } } of runs) {
    const dir = work[arm];
    must('git', ['add', '-AN'], dir);
    const testsLeft = must('git', ['diff', '--unified=0', '--', 'test', ':!*worcatmp*'], dir).split('\n').filter((l) => /^\+\s*(await )?(t\.)?(test|it)\(/.test(l)).length;
    for (const f of task.hiddenTests) cpSync(join(old, f), join(dir, f));
    let red; try { red = (await runTests(dir, join(root, `check-${arm}`), task.hiddenTests)).red; } catch (e) { red = [e.message.split('\n')[0]]; }
    out.push({ task: task.id, arm, passed: !red.length, testsLeft, costUsd: Math.round((r.total_cost_usd ?? 0) * 100) / 100, minutes: Math.round(minutes * 10) / 10, model, date: new Date().toISOString().slice(0, 10), red: red.slice(0, 5), ...(r.is_error ? { stopped: r.subtype } : {}) });
  }
  return out;
}
