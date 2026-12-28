import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile, execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { _resetForTests } from '../src/core/db.mjs';
import { guardDecision } from '../src/core/workflow-tests/try-guard.mjs';
import { withTryGuardEnv } from '../src/core/workflow-tests/try-guard-env.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let home;
before(() => { home = tmpDir('worca-cc-wftguard-'); _resetForTests(); process.env.WORCA_HOME = home; });
after(() => { _resetForTests(); delete process.env.WORCA_HOME; rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

test('what the hook stops, and what it lets through', () => {
  const STOPPED = [
    'git push origin fix-482', 'git -C repo -c a=b push', 'cd x && FOO=1 git push', 'sh -c "git push origin main"', 'echo $(git push)',
    'git remote add up https://example.com/x.git', 'gh pr create --title "Fix rounding" --base main', 'gh issue comment 482 --body "Fixed"', 'glab mr create',
    'az repos pr create --title T', 'npm publish', 'curl -X POST https://api.example.com/x', 'curl -d a=1 https://api.example.com/x',
    'wget --post-data=a https://example.com', 'curl -sX POST https://api.example.com/x', 'curl -sXPUT https://api.example.com/x',
    'curl -sd a=1 https://api.example.com/x', 'curl -sSfF f=@x https://api.example.com/x', 'curl -fsT file https://api.example.com/x',
    'curl --data-binary @x https://api.example.com/x', 'curl --json {} https://api.example.com/x', 'curl --form a=1 https://api.example.com/x',
    'curl --upload-file x https://api.example.com/x', 'curl --request=DELETE https://api.example.com/x', 'wget --method POST https://example.com',
    'wget --method=PUT https://example.com', 'wget --body-data x https://example.com', 'bash -lc "git push origin main"', 'sh -ec \'git push\'',
    'zsh -o pipefail -c "gh pr create"', 'cmd /c git push', 'cmd.exe /d /s /c "git status & git push"', 'C:/Windows/System32/cmd.exe /C npm publish',
    'powershell -NoProfile -Command "git push origin main"', 'pwsh -c "gh pr create --title x"', 'powershell.exe -ExecutionPolicy Bypass "git push"',
    'powershell -EncodedCommand ZwBpAHQAIABwAHUAcwBoAA==', 'pwsh -enc ZwBpAHQAIABwAHUAcwBoAA==', 'pwsh -ec ZwBpAHQAIABwAHUAcwBoAA==', 'timeout 30 git push',
    'timeout -s KILL -k 5 30s git push', 'nice -n 10 git push', 'nice -5 git push', 'nohup git push &', 'time git push', 'exec git push', 'sudo -u deploy git push',
    'sudo -E -H git push', 'env -i -u HOME A=1 B=2 git push', 'env -S "git push origin main"', 'echo main | xargs -n1 -I{} git push origin {}', 'stdbuf -oL -eL git push',
    'ionice -c2 -n7 git push', 'command git push', 'sudo nice -n 5 env A=1 git push', '{ git push; }', 'if true; then { npm publish; }; fi',
    'eval "git push origin main"', 'eval git push', 'echo "result: $(git push)"', 'echo "`git push`"', 'git -c alias.ship=push ship origin main',
    'git -c "alias.x=!git push" x', 'git subtree push --prefix dist origin gh-pages', 'git lfs push origin main', 'npm --registry https://r.example.com publish',
    'yarn npm publish', 'pnpm -r publish --access public', 'bash <<EOF\ngit push\nEOF', 'cat <<EOF\n$(git push)\nEOF', 'echo $((1<<2))\ngit push',
  ];
  for (const c of STOPPED) assert.equal(guardDecision(c)?.readOnly, false, c);
  assert.equal(guardDecision('gh pr view 12')?.readOnly, true);
  const PASSED = [
    'git status', 'git commit -m "push it"', 'echo "git push"', 'npm test', 'npm ci', 'curl https://example.com', 'node test.mjs',
    'git commit -m "push"', 'git commit -m push', 'echo publish', 'echo git push', 'npm run build', 'npm publish-docs',
    'git log --grep=push', 'git pull', 'git fetch origin', 'gitk', 'curl -sSfL https://example.com', 'curl -H "X-d: 1" https://example.com',
    'curl -o out.json https://example.com', 'wget https://example.com', 'wget --method GET https://example.com',
    'bash -l script.sh', 'cmd /c dir', 'powershell -Command Get-ChildItem', 'pwsh -File build.ps1',
    'timeout 30 npm test', 'env A=1 node x.mjs', 'xargs echo', "echo '$(git push)'", '# git push',
    'echo ok # ; git push',
    'cat <<EOF > notes.md\ngit push origin main\nnpm publish\nEOF',
    "cat <<'EOF' > notes.md\ngit push origin main\n$(git push)\nEOF",
    'cat <<-EOF > notes.md\n\tgh pr create\n\tEOF\necho done',
  ];
  for (const c of PASSED) assert.equal(guardDecision(c), null, c);
});

test('git in a try cannot sign in: the credential helper is reset, ssh fails fast, nothing is asked', async () => {
  const env0 = { ...process.env, GCM_INTERACTIVE: 'never', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: 'credential.helper', GIT_CONFIG_VALUE_1: '!f() { echo username=u; echo password=p; }; f' };
  const env = withTryGuardEnv(env0, { logFile: join(home, 'calls-git.ndjson') }, { home });
  const helpers = execFileSync('git', ['config', '--get-all', 'credential.helper'], { env, encoding: 'utf8' }).split(/\r?\n/);
  assert.equal(helpers[helpers.length - 2], '', 'the last entry resets the list');
  const repo = tmpDir('worca-cc-wftguard-repo-');
  const gitAsync = (args, e) => new Promise((done) => execFile('git', args, { cwd: repo, env: e, timeout: 30000 },
    (err, _out, stderr) => done({ status: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stderr: String(stderr) })));
  try {
    execFileSync('git', ['init', '-q'], { cwd: repo });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: repo });
    assert.notEqual((await gitAsync(['push', 'ssh://git@127.0.0.1:1/x.git', 'HEAD'], env)).status, 0, 'ssh fails at once');
    let withAuth = 0;
    const srv = http.createServer((req, res) => {
      if (req.headers.authorization) withAuth += 1;
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' }); res.end();
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${srv.address().port}/x.git`;
    try {
      assert.notEqual((await gitAsync(['push', url, 'HEAD'], env)).status, 0);
      assert.equal(withAuth, 0, 'the guarded push sent no credentials');
      await gitAsync(['push', url, 'HEAD'], env0);
      assert.ok(withAuth > 0, "control: without the guard the helper's credentials are sent");
    } finally { await new Promise((r) => srv.close(r)); }
  } finally { rmSync(repo, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); }
});

