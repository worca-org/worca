import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { parseSummary } from '../src/core/ask/command-summary.mjs';
import { htmlToText } from '../src/core/ask/html-text.mjs';
import { namedRunIds } from '../src/core/ask/overview.mjs';
import { sanitizeSuggestion } from '../src/core/ask/suggest.mjs';
import { sniffMime } from '../src/core/ask-files.mjs';
import { fingerprintProject } from '../src/core/auto/fingerprint.mjs';
import { htmlText } from '../src/core/automation-azure.mjs';
import { sanitizeTitle } from '../src/core/title.mjs';
import { parseTriage, parseTriageOutput } from '../src/core/automations.mjs';
import { cleanSummary, planGoal } from '../src/core/commit-message.mjs';
import { parseFrontmatter } from '../src/core/frontmatter.mjs';
import { isPermissionRule } from '../src/core/guardrails.mjs';
import { findCredentialLeaks } from '../src/core/marketplace-publish.mjs';
import { parseGroupName, parseSuggestion } from '../src/core/naming.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { parseAlternatives } from '../src/core/pinpoint.mjs';
import { commentText } from '../src/core/pr-comment-triage.mjs';
import { enforceTemplate } from '../src/core/pr-template.mjs';
import { fencedBlocks, safeParseJson } from '../src/core/protocol.mjs';
import { fenceTrackerText } from '../src/core/requirements/attachments.mjs';
import { authorLabel, splitCriteria } from '../src/core/requirements/ticket-import.mjs';
import { shellKind } from '../src/core/telemetry/recorder.mjs';
import { crashLine } from '../src/shared/error-text.mjs';
import { checkIconFile, checkPastedMarkup, ICON_SOURCE_MAX_BYTES } from '../src/shared/graph/agent-icon.mjs';
import { sanitizeIcon } from '../src/shared/graph/icon-sanitize.mjs';
import { extractChecklist } from '../src/shared/review/checklist.mjs';
import { criteriaList } from '../src/shared/review/coverage.mjs';
import { splitSections } from '../src/shared/review/perspectives.mjs';
import { redactCredentialShapes } from '../src/shared/secret-redact.mjs';
import { linksIn, numbersCheck, personalCheck } from '../src/shared/workflow-tests/exact-checks.mjs';

const LIMIT_MS = 1000;
const FENCE = '```';
const run = (s, n) => s.repeat(n);
const graphifyCount = (command) => {
  const orch = createOrchestrator({ projectDir: '/tmp/proj' });
  orch.state.steps.push({ key: '2:n1', nodeId: 'n1', cycle: 1, status: 'running' });
  orch._onAgentEvent('planner', { type: 'assistant', raw: { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b', name: 'Bash', input: { command } }] } } },
    { nodeId: 'n1', stepIndex: 2, cycle: 1, stepKey: '2:n1' });
  return orch.state.steps[0].graphifyCount ?? 0;
};
const SVG = '<svg xmlns="http://www.w3.org/2000/svg">';
const iconFile = (inner, maxBytes) => checkIconFile({ bytes: new TextEncoder().encode(`${SVG}${inner}</svg>`), maxBytes });
const manifest = (name, text) => { const dir = tmpDir('worca-cc-linear-'); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), text); return dir; };

const ROWS = [
  ['command summary: a run of quotes', () => parseSummary(`a${run('"', 60_000)}b`), (r) => assert.equal(typeof r, 'string')],
  ['web page: spaces in a <pre>', () => htmlToText(`<pre>a${run(' ', 99_000)}b</pre>`), (r) => assert.ok(/a +b/.test(r.text))],
  ['overview: "[" that starts no link', () => namedRunIds([{ role: 'assistant', text: run('[', 60_000) }]), (r) => assert.deepEqual(r, [])],
  ['overview: a history link with a long run of dots inside', () => namedRunIds([{ role: 'assistant', text: `#history/p/${run('.', 100_000)}x` }]), (r) => assert.deepEqual(r, [])],
  ['overview: links whose target never ends', () => namedRunIds([{ role: 'assistant', text: run('[](a', 60_000) }]), (r) => assert.deepEqual(r, [])],
  ['title reply: a run of quotes', () => sanitizeTitle(`a${run('"', 100_000)}b`), (r) => assert.equal(typeof r, 'string')],
  ['title reply: a run of dots', () => sanitizeTitle(`a${run('.', 100_000)}b`), (r) => assert.equal(typeof r, 'string')],
  ['links: closing punctuation inside one', () => linksIn(`https://a.test/${run('!', 200_000)}b`), (r) => assert.equal(r.length, 1)],
  ['personal data: one very long word', () => personalCheck(run('a', 100_000)), (r) => assert.equal(r.met, true)],
  ['numbers: closing marks inside a word', () => numbersCheck(`a${run('!', 100_000)}b`, ''), (r) => assert.equal(r.met, true)],
  ['npm logins: "//" that starts none', () => redactCredentialShapes(run('//a', 60_000)), (r) => assert.ok(r.startsWith('//a'))],
  ['suggestion: a run of dots', () => sanitizeSuggestion(`a${run('.', 60_000)}b`), (r) => assert.equal(typeof r, 'string')],
  ['uploaded file: a DOCTYPE that never closes', () => sniffMime(Buffer.from(`<!DOCTYPE ${run('a', 60_000)}`)), (r) => assert.notEqual(r, 'image/svg+xml')],
  ['fingerprint: blank lines in go.mod', () => fingerprintProject(manifest('go.mod', `module x\n${run('\n', 60_000)}x`)), (r) => assert.ok(r)],
  ['fingerprint: blank lines in a Gemfile', () => fingerprintProject(manifest('Gemfile', `${run('\n', 100_000)}x`)), (r) => assert.ok(r)],
  ['fingerprint: spaces in build.gradle', () => fingerprintProject(manifest('build.gradle', `api${run(' ', 60_000)}x`)), (r) => assert.ok(r)],
  ['Azure work item: "<" that opens no tag', () => htmlText(run('<', 150_000)), (r) => assert.ok(r.startsWith('<'))],
  ['Azure work item: "<" that opens no tag, after a <br>', () => htmlText(`${run('<', 150_000)}<br>`), (r) => assert.ok(r.startsWith('<'))],
  ['triage reply: "{" that never closes', () => parseTriage(run('{', 100_000)), (r) => assert.equal(r, null)],
  ['triage block: spaces before a value', () => parseTriageOutput(`${FENCE}worca-triage\na: b\n${run(' ', 800)}\nc: d\n${FENCE}`), (r) => assert.deepEqual(r.values, [{ field: 'a', value: 'b' }, { field: 'c', value: 'd' }])],
  ['triage block: many that never close', () => parseTriageOutput(run(`${FENCE}worca-triage\n~~~\n`, 20_000)), (r) => assert.deepEqual(r.values, [])],
  ['commit summary: "[" that starts no link', () => cleanSummary(run('[', 131_072)), (r) => assert.equal(typeof r, 'string')],
  ['commit summary: "**" that closes nowhere', () => cleanSummary(run(' **a', 65_536)), (r) => assert.equal(typeof r, 'string')],
  ['plan goal: spaces before a list item', () => planGoal(`# Goal\n\n- ${run(' ', 100_000)}a\u2028b\n`), (r) => assert.equal(typeof r, 'string')],
  ['frontmatter: spaces before a value', () => parseFrontmatter(`---\nname: ${run(' ', 60_000)}a\u2028b\n---\nx`), (r) => assert.ok(r)],
  ['permission rule: "__" parts', () => isPermissionRule(`mcp__a${run('__a', 28)}!`), (r) => assert.equal(r, false)],
  ['publish check: words joined by dashes', () => findCredentialLeaks([{ rel: 'a', text: run('a-', 60_000) }]), (r) => assert.deepEqual(r, [])],
  ['naming reply: "{" that never closes', () => [parseSuggestion(run('{', 100_000), ['feat']), parseGroupName(run('{', 100_000))], (r) => assert.deepEqual(r, [null, ''])],
  ['alternatives: "{" that never closes', () => { try { return parseAlternatives(run('{', 100_000)); } catch { return 'refused'; } }, () => {}],
  ['review comment: "<a" that never closes', () => commentText(run('<a', 75_000)), (r) => assert.equal(typeof r, 'string')],
  ['review comment: "<!--" that never closes', () => commentText(run('<!--', 60_000)), (r) => assert.equal(typeof r, 'string')],
  ['PR template: spaces in a heading', () => enforceTemplate(`## ${run(' ', 4000)}\u2028b\n`, `## ${run(' ', 4000)}\u2028b\n`), (r) => assert.ok(r)],
  ['a fenced reply: line breaks after an open fence', () => safeParseJson(`${FENCE}${run('\n', 300_000)}x`), (r) => assert.equal(r, null)],
  ['fencedBlocks: line breaks after an open fence', () => fencedBlocks(`x ${FENCE}${run('\n', 300_000)}x`), (r) => assert.deepEqual(r, [])],
  ['tracker text: line breaks before its end', () => fenceTrackerText(`a${run('\r\n', 28)}x`, { tracker: 'Jira', key: 'A-1' }), (r) => assert.match(r, /x/)],
  ['ticket author: a long word without "@"', () => authorLabel(run('a', 60_000)), (r) => assert.equal(typeof r, 'string')],
  ['ticket criteria: spaces in a list item', () => splitCriteria(`## Acceptance criteria\n\n- ${run(' ', 60_000)}a\u2028b\n`), (r) => assert.ok(r)],
  ['ticket criteria: spaces in a heading', () => splitCriteria(`## a${run(' ', 60_000)}b\n\n- a\n`), (r) => assert.ok(r)],
  ['shell kind: node flags', () => shellKind('Bash', { command: `node ${run('--node ', 20_000)}` }), (r) => assert.equal(r, 'other')],
  ['agent icon: spaces in url()', () => checkIconFile({ bytes: new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg">url(${run(' ', 4000)}</svg>`) }), (r) => assert.equal(r.ok, true)],
  ['agent icon: a tag name that never ends', () => checkPastedMarkup(`<svg xmlns="http://www.w3.org/2000/svg"><${run('a', 90_000)}`), (r) => assert.ok(r)],
  ['agent icon: spaces after "<"', () => checkPastedMarkup(`<svg xmlns="http://www.w3.org/2000/svg"><${run(' ', 98_000)}`), (r) => assert.ok(r)],
  ['agent icon: an attribute name that never gets its "="', () => iconFile(`<path ${run('a', 90_000)}/>`), (r) => assert.equal(r.ok, true)],
  ['agent icon: "<!DOCTYPE" that never closes', () => iconFile(run('<!DOCTYPE', 40_000), ICON_SOURCE_MAX_BYTES), (r) => assert.equal(r.ok, true)],
  ['agent icon: "<!--" that never closes, in a big picture', () => iconFile(run('<!--', 60_000), ICON_SOURCE_MAX_BYTES), (r) => assert.equal(r.ok, true)],
  ['icon of a plugin: quote pairs in a tag that never closes', () => sanitizeIcon(`<path ${run('""', 18)}`), (r) => assert.equal(r, '')],
  ['last words of a dead program: "[Error" that never closes', () => crashLine(`${run('[Error ', 28_000)} {\n}`), (r) => assert.ok(r.startsWith('[Error'))],
  ['checklist: spaces in an item', () => extractChecklist(`### Checklist\n- [ ] R-qa-1 ${run(' ', 4000)}a\u2028b\n`), (r) => assert.ok(r)],
  ['criteria: spaces in an item', () => criteriaList(`- **R-qa-1** ${run(' ', 60_000)}a\u2028b\n`), (r) => assert.ok(Array.isArray(r))],
  ['plan sections: spaces in a heading', () => splitSections(`## ${run(' ', 4000)}\u2028b\nx\n`), (r) => assert.ok(r)],
  ['graphify count: line breaks in a command', () => graphifyCount(`a${run('\n', 60_000)}b`), (r) => assert.equal(r, 0)],
  ['graphify count: VAR=val words', () => graphifyCount(run('A=b; ', 30_000)), (r) => assert.equal(r, 0)],
];

test('text from a model, an agent, a ticket or a code host is parsed in linear time', async () => {
  await checkRows(ROWS.map(([name, call, check]) => ({ name, run: async () => {
    const at = process.cpuUsage();
    const answer = await call();
    const used = process.cpuUsage(at);
    const ms = Math.round((used.user + used.system) / 1000);
    check(answer);
    assert.ok(ms < LIMIT_MS, `${ms} ms of CPU time`);
  } })));
});
