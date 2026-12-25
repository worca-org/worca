// test/error-text.test.mjs — the one way server and browser code turn a thrown value into text.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { crashLine, errText, firstLine, gitReasonLine, lastWords, unreadableFile } from '../src/shared/error-text.mjs';

test('errText: the message when it is a non-empty string, else String(value), and nothing for null or undefined', () => {
  const rows = [
    ['an Error', new Error('boom'), 'boom'],
    ['an Error with an empty message', new Error(''), 'Error'],
    ['a TypeError with no message', new TypeError(), 'TypeError'],
    ['a thrown string', 'plain text', 'plain text'],
    ['null', null, ''],
    ['undefined', undefined, ''],
    ['an object without a message', { code: 'X' }, '[object Object]'],
    ['an object whose message is not a string', { message: 5 }, '[object Object]'],
    ['an object with a string message', { message: 'from a plain object' }, 'from a plain object'],
    ['a number', 0, '0'],
    ['an object that has no text form', Object.create(null), 'unknown error'],
  ];
  for (const [name, input, want] of rows) assert.equal(errText(input), want, name);
});

test('firstLine: the first non-blank line of errText, trimmed and cut to max', () => {
  const rows = [
    ['one line', new Error('boom'), 80, 'boom'],
    ['a stack-like message keeps only its head', new Error('head line\n    at x (y.mjs:1:1)'), 80, 'head line'],
    ['leading blank lines are skipped', new Error('\n  \r\n  second\nthird'), 80, 'second'],
    ['cut to max', new Error('abcdefghij'), 4, 'abcd'],
    ['a thrown string', 'text\nmore', 80, 'text'],
    ['null', null, 80, ''],
    ['only blank lines', new Error(' \n \n'), 80, ''],
  ];
  for (const [name, input, max, want] of rows) assert.equal(firstLine(input, max), want, name);
});

test('gitReasonLine: the line of a failed git command that says why, not the ones around it', () => {
  const rows = [
    ['a push the branch has moved past', 'To github.com:acme/shop.git\n ! [rejected]        feat -> feat (fetch first)\nerror: failed to push some refs to \'github.com:acme/shop.git\'\nhint: Updates were rejected because\n',
      '! [rejected]        feat -> feat (fetch first)'],
    ['a push a rule refused, behind progress and empty lines', 'remote: Resolving deltas: 100% (1/1), completed with 1 local object.\nremote: \nremote: ====================\nremote: error: GH006: Protected branch update failed.\nTo https://github.com/acme/shop.git\n',
      'remote: error: GH006: Protected branch update failed.'],
    ['a worktree', 'Preparing worktree (detached HEAD 1234567)\r\nfatal: could not create leading directories\r\n', 'fatal: could not create leading directories'],
    ['a clone over ssh', "Cloning into 'x'...\ngit@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n",
      'git@github.com: Permission denied (publickey).'],
    ['a host key and a warning first', "Warning: Permanently added 'github.com' (ED25519) to the list of known hosts.\nwarning: redirecting to https://x/\nfatal: repository not found", 'fatal: repository not found'],
    ['a hook that reports its progress first', 'remote: Checking commit policy\nremote: commit 2 is fine\nremote: ERROR: commit 3 names no ticket\nTo /srv/shop.git\n ! [remote rejected] feat -> feat (pre-receive hook declined)\nerror: failed to push some refs\n', 'remote: ERROR: commit 3 names no ticket'],
    ['a server that greets before git refuses', 'remote: This repository moved. Please use the new location:\nremote:   https://github.com/acme/shop2.git\nTo https://github.com/acme/shop.git\n ! [rejected]        feat -> feat (fetch first)\nerror: failed to push some refs\n', '! [rejected]        feat -> feat (fetch first)'],
    ['a server whose own words say more than the refusal', 'remote: GitLab: You are not allowed to push code to this project.\nTo https://gitlab.com/acme/shop.git\n ! [remote rejected] feat -> feat (pre-receive hook declined)\nerror: failed to push some refs\n', 'remote: GitLab: You are not allowed to push code to this project.'],
    ['a server that names its reason in the refusal, behind its progress', 'remote: Analyzing objects... (3/3) (5 ms)\nTo https://dev.azure.com/acme/shop/_git/shop\n ! [remote rejected] feat -> feat (TF402455: Pushes to this branch are not permitted)\nerror: failed to push some refs\n', '! [remote rejected] feat -> feat (TF402455: Pushes to this branch are not permitted)'],
    ['an update hook, whose refusal git repeats in its own words', 'remote: FATAL: W refs/heads/feat shop alice DENIED by refs/.*\nremote: error: hook declined to update refs/heads/feat\nTo host:shop\n ! [remote rejected] feat -> feat (hook declined)\nerror: failed to push some refs\n', 'remote: FATAL: W refs/heads/feat shop alice DENIED by refs/.*'],
    ['a hook that speaks another language', 'remote: \nremote: Няма права за този клон\nTo host:shop\n ! [remote rejected] feat -> feat (pre-receive hook declined)\n', 'remote: Няма права за този клон'],
    ['a banner of the ssh server', '##########\n# Authorized use only #\n##########\ngit@host.test: Permission denied (publickey).\nfatal: Could not read from remote repository.\n', 'git@host.test: Permission denied (publickey).'],
    ['a banner before git\'s own word', 'Authorized use only. Activity is monitored.\nfatal: couldn\'t find remote ref nope\n', 'fatal: couldn\'t find remote ref nope'],
    ['a server that only greets before git fails', 'Cloning into \'x\'...\nremote: Azure Repos        \nremote: Found 512 objects to send. (12 ms)        \nfatal: early EOF\nfatal: fetch-pack: invalid index-pack output\n', 'fatal: early EOF'],
    ['a server that greets and then breaks', 'remote: Welcome to Acme git\nfatal: unable to access \'https://h/x.git/\': The requested URL returned error: 500\n', 'fatal: unable to access \'https://h/x.git/\': The requested URL returned error: 500'],
    ['a server that says why it lets nobody in', 'remote: The \'acme\' organization has enabled SAML SSO.\nfatal: unable to access \'https://github.com/acme/shop.git/\': The requested URL returned error: 403\n', 'remote: The \'acme\' organization has enabled SAML SSO.'],
    ['a server that says why a sign-in failed', 'remote: Password authentication is not supported.\nfatal: Authentication failed for \'https://github.com/acme/shop.git/\'\n', 'remote: Password authentication is not supported.'],
    ['a server\'s hook that says nothing', 'remote: \nTo host:shop\n ! [remote rejected] feat -> feat (pre-receive hook declined)\nerror: failed to push some refs to \'host:shop\'\n', '! [remote rejected] feat -> feat (pre-receive hook declined)'],
    ['a hook of this machine', '3 lint errors in a.js\nerror: failed to push some refs to \'host:shop\'\n', '3 lint errors in a.js'],
    ['a file over the limit of GitHub', 'remote: error: Trace: 0a1b\nremote: error: See https://gh.io/lfs for more information.\nremote: error: File big.bin is 120.00 MB; this exceeds the limit of 100.00 MB\nTo https://github.com/acme/shop.git\n ! [remote rejected] feat -> feat (pre-receive hook declined)\n', 'remote: error: File big.bin is 120.00 MB; this exceeds the limit of 100.00 MB'],
    ['a push the server could not unpack', 'remote: fatal: pack exceeds maximum allowed size\nerror: remote unpack failed: unpack-objects abnormal exit\nTo host:shop\n ! [remote rejected] feat -> feat (unpacker error)\n', 'remote: fatal: pack exceeds maximum allowed size'],
    ['a changed host key', '@@@@@@@@@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\n@@@@@@@@@@@@@\nIT IS POSSIBLE THAT SOMEONE IS DOING SOMETHING NASTY!\nHost key verification failed.\nfatal: Could not read from remote repository.\n', 'Host key verification failed.'],
    ['nothing but what stands around it', 'fatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\n', 'fatal: Could not read from remote repository.'],
    ['one line', 'the disk is full', 'the disk is full'],
    ['nothing', '', ''],
    ['null', null, ''],
  ];
  for (const [name, input, want] of rows) assert.equal(gitReasonLine(input), want, name);
});

test('unreadableFile: the file git add may not read, its reason and the way out; nothing for another failure', () => {
  const text = 'error: open("a "b.txt"): Permission denied. Make this file readable or delete it in /co, then try again.';
  const git = 'warning: LF will be replaced by CRLF\nerror: open("a "b.txt"): Permission denied\nerror: unable to index file \'a "b.txt\'\nfatal: adding files failed\n';
  for (const said of [git, text]) assert.deepEqual(unreadableFile(said, '/co'), { file: 'a "b.txt', text });   // its own words too, as a record keeps them
  for (const said of ['fatal: Unable to create \'/co/.git/index.lock\': Permission denied', 'error: open("a"): Input/output error', '', null]) assert.equal(unreadableFile(said, '/co'), null);
});

test('crashLine: the error of a Node crash, not its stack or the version line behind it; else the last line', () => {
  const rows = [
    ['an uncaught error', "file:///x.mjs:2\nthrow new Error('no');\n      ^\n\nError: the token was refused\n    at file:///x.mjs:2:7\n    at run (node:internal:1:1) {\n  code: 'E_TOKEN'\n}\n\nNode.js v24.1.0\n", 'Error: the token was refused'],
    ['a thrown text', 'node:internal/run_main:111\n    triggerUncaught(\n    ^\nboom\n(Use `node --trace-uncaught ...` to show where the exception was thrown)\n\nNode.js v24.1.0', 'boom'],
    ['an error with fields of its own, which Node prints behind the stack', "file:///x.mjs:4\nthrow e;\n^\n\nAxiosError: Request failed with status code 401: the API token has expired\n    at file:///x.mjs:2:25 {\n  response: { status: 401, data: { error: 'x' } },\n  isAxiosError: true\n}\n\nNode.js v24.1.0\n",
      'AxiosError: Request failed with status code 401: the API token has expired'],
    ['an error with a cause', "node:internal/process/promises:394\n      triggerUncaughtException(err, true /* fromPromise */);\n      ^\n\nError: Could not load tickets\n    at file:///x.mjs:1:7 {\n  [cause]: Error: getaddrinfo ENOTFOUND jira.x\n      at file:///x.mjs:1:50 {\n    code: 'ENOTFOUND'\n  }\n}\n\nNode.js v24.1.0\n", 'Error: Could not load tickets: Error: getaddrinfo ENOTFOUND jira.x'],
    ['an error without a stack of its own, and its cause', "node:internal/modules/run_main:107\n    triggerUncaughtException(\n    ^\n\n[TypeError: fetch failed] {\n  [cause]: Error: getaddrinfo ENOTFOUND jira.x\n      at a (node:dns:1:1) {\n    code: 'ENOTFOUND'\n  }\n}\n\nNode.js v24.1.0\n", 'TypeError: fetch failed: Error: getaddrinfo ENOTFOUND jira.x'],
    ['several errors in one', "x.mjs:1\nthrow e;\n^\n\n[AggregateError: All promises were rejected] {\n  [errors]: [\n    Error: a refused\n        at x.mjs:1:1,\n    Error: b refused\n        at x.mjs:1:2\n  ]\n}\n\nNode.js v24.1.0\n", 'AggregateError: All promises were rejected: Error: a refused'],
    ['a message of two lines, after an error the program had logged', "Error: a warning\n    at a (x.mjs:1:1)\nfile:///x.mjs:2\nthrow e;\n^\n\nError: Setting is wrong:\n  - no error page is set\n    at file:///x.mjs:2:7\n\nNode.js v24.1.0\n", 'Error: Setting is wrong: - no error page is set'],
    ['a git command that failed inside the program, printed by itself', "Error: slow\n    at a (x.mjs:1:1)\nretrying\nError: Command failed: git fetch\nfatal: '/r.git' does not appear to be a git repository\n\nPlease check\n    at b (x.mjs:2:1) {\n  code: 128,\n  cmd: 'git fetch'\n}\n", "Error: Command failed: git fetch fatal: '/r.git' does not appear to be a git repository Please check"],
    ['an answer as the message', 'x.mjs:1\nthrow e;\n^\n\nError: {\n  "message": "invalid key"\n}\n    at x.mjs:1:1\n\nNode.js v24.1.0\n', 'Error: { "message": "invalid key" }'],
    ['an error without a stack of its own that the program printed', '[TypeError: fetch failed] {\n  [cause]: HTTPParserError: Response does not match\n      at Parser.createError (node:internal:1:1) {\n    data: 5\n  }\n}\n', 'TypeError: fetch failed: HTTPParserError: Response does not match'],
    ['no error among the frames', 'starting\n    at onError (x.mjs:1:1)\n', 'starting'],
    ['a stack the program printed itself', "starting\nRefused: the site says no\n    at run (x.mjs:1:1) {\n  errno: 1\n}\n", 'Refused: the site says no'],
    ['a message that ends with a mark of its own', "/m/composer.js:70\n    this.errors.push(e);\n                ^\n\nYAMLParseError: Nested mappings are not allowed at line 1, column 4:\n\na: b: c\n   ^\n\n    at Composer.onError (/m/composer.js:70:34)\n    at load (/m/x.js:7:8) {\n  code: 'BLOCK_AS_IMPLICIT_KEY'\n}\n\nNode.js v24.1.0\n", 'YAMLParseError: Nested mappings are not allowed at line 1, column 4: a: b: c ^'],
    ['the same, printed by the program', "reading\nTomlError: Invalid TOML document\n\n1:  a = = 1\n        ^\n\n    at parse (/m/error.js:65:15) {\n  line: 1\n}\n", 'TomlError: Invalid TOML document 1:  a = = 1 ^'],
    ['a mark in the middle of a message', 'x.mjs:1\nthrow e;\n^\n\nError: Unexpected token\n foo\n ^\nexpected a comma\n    at x.mjs:1:1\n\nNode.js v24.1.0\n', 'Error: Unexpected token foo ^ expected a comma'],
    ['a stack that Node shortens', "Error: No API token\n    at cfg (x.mjs:2:75)\n    at main (x.mjs:3:18)\n    ... 3 lines matching cause stack trace ...\n    at async run (node:internal:1:1) {\n  [cause]: Error: ENOENT: no such file\n      at cfg (x.mjs:2:40) {\n    errno: -2\n  }\n}\n", 'Error: No API token: Error: ENOENT: no such file'],
    ['an error without a stack, behind a text of the program', "Cannot sign in to Jira: [TypeError: fetch failed] {\n  [cause]: Error: bad port\n      at makeNetworkError (node:internal:1:1)\n}\n", 'Cannot sign in to Jira: TypeError: fetch failed: Error: bad port'],
    ['causes below causes', "x.mjs:1\nthrow e;\n^\n\nError: Jira login failed\n    at login (x.mjs:1:89) {\n  [cause]: [TypeError: fetch failed] {\n    [cause]: AggregateError [ECONNREFUSED]: \n        at connect (node:net:1:1) {\n      code: 'ECONNREFUSED',\n      [errors]: [\n        Error: connect ECONNREFUSED ::1:59999\n            at a (node:net:1:1) {\n          errno: -61\n        },\n        Error: connect ECONNREFUSED 127.0.0.1:59999\n            at a (node:net:1:1)\n      ]\n    }\n  }\n}\n\nNode.js v24.1.0\n",
      'Error: Jira login failed: TypeError: fetch failed: AggregateError [ECONNREFUSED]: Error: connect ECONNREFUSED ::1:59999'],
    ['a .NET crash', 'starting\nUnhandled exception. System.InvalidOperationException: no token\n   at Acme.Client.Open(String url)\n   at Acme.Program.Main(String[] args) in /src/Program.cs:line 5\n', 'Unhandled exception. System.InvalidOperationException: no token'],
    ['a Java crash', 'Exception in thread "main" java.lang.IllegalStateException: login failed\n\tat com.acme.Main.main(Main.java:5)\nCaused by: java.io.IOException: refused\n\tat com.acme.Net.go(Net.java:9)\n\t... 1 more\n', 'Caused by: java.io.IOException: refused'],
    ['sentences that only open like a stack', 'checking\nat least one token is needed (see the guide)\n', 'at least one token is needed (see the guide)'],
    ['an error the program logged on its way, and its own reason behind it', "Error: could not read the optional cache\n    at x.mjs:1:1\n    at y.mjs:1:1 {\n  code: 5\n}\nERROR: missing environment variable API_KEY\n", 'ERROR: missing environment variable API_KEY'],
    ['a warning with a trace, and the reason behind it', "(node:1) DeprecationWarning: old\n    at x.mjs:1:1\nError: Missing required argument --root\nUsage: serve --root DIR\n", 'Error: Missing required argument --root'],
    ['an error it survived, and the reason as an answer of several lines', 'Error: retry 1\n    at x.mjs:1:1 {\n  code: 5\n}\n{\n  "error": "giving up"\n}\n', '"error": "giving up"'],
    ['a Python crash, with its own marks', 'Traceback (most recent call last):\n  File "/a.py", line 3, in <module>\n    go()\n    ^^^^\n  File "/a.py", line 2, in go\nValueError: no such board\n', 'ValueError: no such board'],
    ['a failure that ends with its usage', 'error: missing --root\nUsage: serve --root DIR\n  --on-error <mode>  stop or go on\n  -e, --error-log <file>\n', 'error: missing --root'],
    ['a dash that opens no option', '-bash: error while loading shared libraries\nbye\n', '-bash: error while loading shared libraries'],
    ['a code that opens with a dash', '-32001: token error from server\nclosing\n', '-32001: token error from server'],
    ['no crash', 'starting\nno such command: serve\n', 'no such command: serve'],
    ['nothing', '', ''],
  ];
  for (const [name, input, want] of rows) assert.equal(crashLine(input), want, name);
});

test('lastWords: the last line, and the error itself only for a Node crash', () => {
  const rows = [
    ['a program that ends by itself', 'error: not this one\r\nno input file: a.html\r\n', 'no input file: a.html'],
    ['a Node crash', 'building\nx.mjs:1\nthrow e;\n^\n\nError: no memory left\n    at x.mjs:1:1\n\nNode.js v24.1.0\n', 'Error: no memory left'],
    ['a crash the program printed itself, its fields last', 'worker crashed: Error: the token is missing\n    at x.mjs:1:1\n    at y.mjs:1:1 {\n  code: 5\n}\n', 'worker crashed: Error: the token is missing'],
    ['a crash that has no stack at all', '[TypeError: fetch failed] {\n  [cause]: [Error: wrong version number] {\n    code: 5\n  }\n}\n', 'TypeError: fetch failed: Error: wrong version number'],
    ['an error it had survived, and its own last line', 'Error: slow\n    at x.mjs:1:1\nno input file\n', 'no input file'],
    ['a last line that only opens like a stack', 'reading the list\nat least one file is needed\n', 'at least one file is needed'],
    ['nothing', ' \n', ''],
  ];
  for (const [name, input, want] of rows) assert.equal(lastWords(input), want, name);
});
