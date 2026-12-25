// test/gitlab-remote.test.mjs — GitLab remote identity: host, nested namespaces, MR/issue web URLs, sub-path installs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GITLAB_HOST, isGitlabHost, parseGitlabProjectPath, gitlabMrUrl, parseGitlabMrUrl, parseGitlabIssueUrl,
} from '../src/shared/gitlab-remote.mjs';
import { checkRows } from './helpers/rows.mjs';

const ID = { host: 'gitlab.com', owner: 'group/sub', repo: 'project' };

test('gitlab-remote: host, project path, MR and issue URLs', async () => {
  await checkRows([
    { name: 'GITLAB_HOST and isGitlabHost', run: () => {
      assert.equal(GITLAB_HOST, 'gitlab.com');
      for (const h of ['gitlab.com', 'GitLab.com', 'GITLAB.COM']) assert.ok(isGitlabHost(h), h);
      for (const h of ['gitlab.example.com', 'api.gitlab.com', 'www.gitlab.com', 'gitlab.com.evil.io', 'github.com', undefined, 42]) {
        assert.ok(!isGitlabHost(h), String(h));
      }
      // Never coerces: an array or an object that stringifies to the host is still not a host string.
      assert.equal(isGitlabHost(['gitlab.com']), false, 'an array is not a host');
      assert.equal(isGitlabHost({ toString: () => 'gitlab.com' }), false, 'a non-string is false, never coerced');
      assert.equal(isGitlabHost(Object.create(null)), false, 'a null-prototype object never throws');
    } },
    { name: 'parseGitlabProjectPath keeps the whole namespace', run: () => {
      assert.deepEqual(parseGitlabProjectPath('gitlab.com', ['group', 'sub', 'project']), {
        host: 'gitlab.com', owner: 'group/sub', repo: 'project',
      });
      assert.deepEqual(parseGitlabProjectPath('GitLab.com', ['group', 'project']), {
        host: 'gitlab.com', owner: 'group', repo: 'project',
      });
      assert.deepEqual(parseGitlabProjectPath('gitlab.example.com', ['a', 'b', 'c', 'd']), {
        host: 'gitlab.example.com', owner: 'a/b/c', repo: 'd',
      });
      // GitLab allows a namespace segment starting with '_' (and forbids a leading '-'), so it keeps its identity.
      assert.deepEqual(parseGitlabProjectPath('gitlab.com', ['_ops', 'sub', 'project']), {
        host: 'gitlab.com', owner: '_ops/sub', repo: 'project',
      });
      for (const bad of [
        ['project'],
        [],
        ['group', 'my repo'],
        ['group', '-x'],
        ['group', ''],
        ['group', 'bad/segment'],
      ]) assert.equal(parseGitlabProjectPath('gitlab.com', bad), null, JSON.stringify(bad));
      assert.equal(parseGitlabProjectPath(undefined, ['group', 'project']), null);
      assert.equal(parseGitlabProjectPath('gitlab.com', 'group/project'), null);
    } },
    { name: 'gitlabMrUrl: canonical URL keeps the namespace', run: () => {
      assert.equal(gitlabMrUrl(ID, 12), 'https://gitlab.com/group/sub/project/-/merge_requests/12');
      assert.equal(
        gitlabMrUrl({ host: 'gitlab.example.com', owner: 'group/sub', repo: 'project' }, 12, 'https://gitlab.example.com/gitlab'),
        'https://gitlab.example.com/gitlab/group/sub/project/-/merge_requests/12',
      );
    } },
    { name: 'parseGitlabMrUrl reads the identity back', run: () => {
      const url = 'https://gitlab.com/group/sub/project/-/merge_requests/12';
      assert.deepEqual(parseGitlabMrUrl(url), { ...ID, number: 12, url });
      assert.deepEqual(parseGitlabMrUrl(gitlabMrUrl(ID, 7)), { ...ID, number: 7, url: gitlabMrUrl(ID, 7) });
      assert.equal(parseGitlabMrUrl('https://GitLab.com/group/sub/project/-/merge_requests/12').host, 'gitlab.com');
    } },
    { name: 'parseGitlabMrUrl: trailing slash, tail, query and fragment drop from the canonical url', run: () => {
      const canonical = 'https://gitlab.com/group/sub/project/-/merge_requests/12';
      const result = { ...ID, number: 12, url: canonical };
      assert.deepEqual(parseGitlabMrUrl(canonical + '/'), result);
      assert.deepEqual(parseGitlabMrUrl(canonical + '/diffs'), result);
      assert.deepEqual(parseGitlabMrUrl(canonical + '/files?x=1#note'), result);
      assert.deepEqual(parseGitlabMrUrl(canonical + '?foo=1'), result);
      assert.deepEqual(parseGitlabMrUrl(canonical + '#note_1'), result);
      assert.deepEqual(parseGitlabMrUrl(canonical + '/?x=1#c'), result);
    } },
    { name: 'parseGitlabMrUrl: unusable shapes are null', run: () => {
      for (const bad of [
        'https://gitlab.com/group/sub/project/-/merge_requests/0',
        'https://gitlab.com/group/sub/project/-/merge_requests/abc',
        'https://gitlab.com/group/sub/project/-/merge_requests/',
        'https://gitlab.com/group/sub/project/merge_requests/12',
        'https://gitlab.com/project/-/merge_requests/12',
        'https://github.com/o/r/pull/1',
        'http://gitlab.com/group/sub/project/-/merge_requests/12',
        'not a url',
        undefined,
      ]) assert.equal(parseGitlabMrUrl(bad), null, String(bad));
    } },
    { name: 'parseGitlabIssueUrl: /-/issues/<n>', run: () => {
      assert.deepEqual(parseGitlabIssueUrl('https://gitlab.com/group/sub/project/-/issues/7'), {
        host: 'gitlab.com', owner: 'group/sub', repo: 'project', number: 7,
      });
      assert.deepEqual(parseGitlabIssueUrl('https://gitlab.com/group/sub/project/-/issues/7/?x=1#c'), {
        host: 'gitlab.com', owner: 'group/sub', repo: 'project', number: 7,
      });
      for (const bad of [
        'https://gitlab.com/group/sub/project/-/issues/abc',
        'https://gitlab.com/group/sub/project/-/issues/0',
        'https://gitlab.com/group/sub/project/-/merge_requests/7',
        'https://github.com/o/r/issues/7',
      ]) assert.equal(parseGitlabIssueUrl(bad), null, bad);
    } },
    { name: 'sub-path web base round trips and is enforced', run: () => {
      const coords = { host: 'gitlab.example.com', owner: 'group/sub', repo: 'project' };
      const base = 'https://gitlab.example.com/gitlab';
      const url = gitlabMrUrl(coords, 12, base);
      assert.deepEqual(parseGitlabMrUrl(url, base), { ...coords, number: 12, url });
      assert.deepEqual(parseGitlabIssueUrl('https://gitlab.example.com/gitlab/group/sub/project/-/issues/9', base), {
        ...coords, number: 9,
      });
      assert.equal(parseGitlabMrUrl(url, 'https://gitlab.example.com/other'), null);
      assert.equal(parseGitlabMrUrl(url, 'https://other.example.com/gitlab'), null);
      assert.equal(parseGitlabIssueUrl('https://gitlab.example.com/gitlab/group/sub/project/-/issues/9', 'https://gitlab.example.com/other'), null);
    } },
  ]);
});
