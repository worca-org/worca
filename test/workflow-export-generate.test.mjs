import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { applyExport, planExport, distinctAgents } from '../src/core/workflow-export.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { writeKeyGraph, writeLevelsGraph } from './helpers/export-fixtures.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

test('distinctAgents returns ordered unique node keys across steps', () => {
  assert.deepEqual(distinctAgents([]), []);
  assert.deepEqual(distinctAgents([[{ key: 'planner' }]]), ['planner']);
  assert.deepEqual(
    distinctAgents([[{ key: 'planner' }], [{ key: 'implementer' }, { key: 'implementer' }], [{ key: 'reviewer' }], [{ key: 'planner' }]]),
    ['planner', 'implementer', 'reviewer'],
  );
  assert.deepEqual(
    distinctAgents([[{ key: 'a' }, { key: 'b' }], [{ key: 'b' }, { key: 'a' }, { key: 'c' }]]),
    ['a', 'b', 'c'],
  );
});

const dirs = [];
const tmp = async () => { const d = tmpDir('wf-exp-'); dirs.push(d); return d; };
after(async () => { await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))); });

test('wf_default export: step order + gate names, ask hoist, feedback-loop dispatch names, branch isolation / never commits, clarify consumer reads the answers file', async () => {
  const dest = await tmp();
  await applyExport({ workflowId: 'wf_default', destination: 'project', projectDir: dest, onConflict: 'overwrite' });
  const skill = await readFile(join(dest, '.claude/skills/default/SKILL.md'), 'utf8');
  await checkRows([
    { name: 'default workflow → SKILL.md preserves step order, marks parallel groups, derives gate names on both sides', run: () => {
      assert.ok(skill.indexOf('## Step 1') < skill.indexOf('## Step 2'));
      assert.match(skill, /## Invariants/);
      assert.match(skill, /impl-review-cycle<N>\.json/);
      assert.match(skill, /\$RUN_DIR\/impl-review-cycle1\.json/);
      const implBlock = skill.slice(skill.indexOf('Dispatch `worca-cc-implementer`'));
      assert.match(implBlock.slice(0, 400), /Consumes:.*impl-review-cycle1\.json/);
      assert.match(skill, /refine-review-cycle<N>\.json/);
    } },
    { name: 'askQuestions node emits the emit-questions + body-asks pattern; fanOut adds Agent + clause', run: async () => {
      assert.match(skill, /YOU\*\* call\s+`AskUserQuestion`/s);
      const clarify = await readFile(join(dest, '.claude/agents/worca-cc-clarify.md'), 'utf8');
      assert.match(clarify, /\{"questions":\[\{"question"/);
    } },
    { name: 'feedback loops name the real dispatch agents, not raw node keys', run: () => {
      assert.match(skill, /## Feedback loop: worca-cc-plan-refiner → itself/);
      assert.match(skill, /## Feedback loop: worca-cc-code-reviewer → worca-cc-implementer/);
      assert.match(skill, /re-dispatch `worca-cc-plan-refiner`/);
      assert.doesNotMatch(skill, /## Feedback loop: refiner →/);
      assert.doesNotMatch(skill, /## Feedback loop: reviewer →/);
    } },
    { name: 'exported skill isolates the run on a branch and never commits', run: () => {
      assert.match(skill, /git rev-parse --is-inside-work-tree/);
      assert.match(skill, /git switch "\$BRANCH" 2>\/dev\/null \|\| git switch -c "\$BRANCH"/);
      assert.match(skill, /BRANCH="worca\/default-\$\(date/);
      assert.match(skill, /\.git\/info\/exclude/);
      assert.match(skill, /Never `git add`, `git commit`, or `git push`/);
      assert.match(skill, /uncommitted/);
    } },
    { name: 'clarify consumer reads clarify-answers.json; producer writes clarify.json', run: () => {
      const plannerBlock = skill.slice(skill.indexOf('Dispatch `worca-cc-planner`'));
      assert.match(plannerBlock.slice(0, 400), /Consumes:.*clarify-answers\.json/);
      assert.doesNotMatch(plannerBlock.slice(0, 400), /Consumes:.*[^-]clarify\.json/);
      assert.match(skill, /\$RUN_DIR\/clarify\.json/);
    } },
  ]);
});

test('parallel group in one step is marked "dispatch all nodes in parallel"', async () => {
  const dest = await tmp();
  const tpl = await writeLevelsGraph({
    name: 'Parallel Fixture',
    levels: [['clarify'], ['planner', 'reviewer'], ['implementer']],
  });
  await applyExport({ workflowId: tpl.id, destination: 'project', projectDir: dest, onConflict: 'overwrite' });
  const skill = await readFile(join(dest, `.claude/skills/parallel-fixture/SKILL.md`), 'utf8');
  assert.match(skill, /## Step 2 \(dispatch all nodes in parallel\)/);
});

test('a newline in the workflow name yields a single-line YAML description', async () => {
  const dest = await tmp();
  const wf = await writeKeyGraph({ name: 'My Flow\nv2', keys: ['planner', 'implementer', 'reviewer'] });
  await applyExport({ workflowId: wf.id, destination: 'project', projectDir: dest, slug: 'nl-test', onConflict: 'overwrite' });
  const skill = await readFile(join(dest, '.claude/skills/nl-test/SKILL.md'), 'utf8');
  assert.match(skill, /description: 'Run the "My Flow v2" workflow/);
  const fm = skill.slice(0, skill.indexOf('\n---', 4));
  assert.doesNotMatch(fm, /\nv2"/, 'name fragment must not leak onto its own frontmatter line');
});

test('a workflow name with YAML metacharacters yields a valid quoted description', async () => {
  const dest = await tmp();
  const name = 'Fix: login bug #123';
  const wf = await writeKeyGraph({ name, keys: ['planner', 'implementer', 'reviewer'] });
  await applyExport({ workflowId: wf.id, destination: 'project', projectDir: dest, slug: 'yaml-test', onConflict: 'overwrite' });
  const skill = await readFile(join(dest, '.claude/skills/yaml-test/SKILL.md'), 'utf8');
  const fm = skill.slice(3, skill.indexOf('\n---', 4));
  const descLine = fm.split('\n').find((l) => l.startsWith('description:'));
  assert.match(descLine, /^description: '.*'$/, 'description must be a single-quoted one-line scalar');
  assert.ok(descLine.includes(name), 'the full name (incl. ":" and "#") survives inside the quotes');
  for (const l of fm.split('\n')) {
    if (l === '' || l.startsWith(' ')) continue;
    assert.ok(/^(name|description): /.test(l), `unexpected frontmatter key from an unescaped scalar: ${l}`);
  }
});

test('includeAgents=false warns that dispatched agents are not exported', async () => {
  const dest = await tmp();
  const plan = await planExport({ workflowId: 'wf_default', destination: 'project', projectDir: dest, includeAgents: false });
  assert.ok(
    (plan.warnings || []).some((w) => /agents NOT exported/i.test(w) && /worca-cc-planner/.test(w)),
    'a loud warning must name the un-exported dispatched agents',
  );
  assert.equal([...plan.created, ...plan.updated].some((p) => p.includes(`${sep}agents${sep}`)), false);
});

test('ask forms are dropped from an export with a warning; a form-less workflow gets no forms warning', async () => {
  await checkRows([
    { name: 'an agent with ask forms exports without them, and the export says so', run: async () => {
      const { createAgent } = await import('../src/core/agent-store.mjs');
      await createAgent({
        meta: {
          key: 'formPicker', displayName: 'Form Picker', metaVersion: 2, description: 'exports without forms',
          uiPhase: 'implement', order: 51, runnerType: 'producer',
          asksQuestions: true, questionsDefault: true,
          inputs: [{ id: 'task', type: 'md', required: true }],
          outputs: [{ id: 'notes', type: 'md', filename: 'notes.md', store: 'run' }],
          tools: ['Read', 'Write', 'AskUserQuestion'],
          ask: { forms: { 'review-mockups': {
            version: 1, title: 'Review mockups',
            data: { type: 'object', properties: { summary: { type: 'string' } } },
            answer: { type: 'object', required: ['verdict'], properties: {
              verdict: { type: 'string', enum: ['approve', 'changes'], default: 'approve' } } },
            layout: [{ widget: 'select', field: 'verdict', label: 'Verdict' }],
            example: { summary: 'Two directions.' },
          } } },
        },
        markdown: '# Form Picker\n\nPick one.\n',
      });
      const tpl = await writeKeyGraph({ id: 'wf_exp_forms', name: 'Forms export', keys: ['formPicker'] });
      const dest = await tmp();
      const out = await applyExport({ workflowId: tpl.id, destination: 'project', projectDir: dest, onConflict: 'overwrite' });

      assert.ok(
        out.warnings.some((w) => /formPicker/.test(w) && /review-mockups/.test(w) && /not exported/.test(w)),
        JSON.stringify(out.warnings));

      const md = await readFile(join(dest, '.claude/agents/formPicker.md'), 'utf8');
      assert.equal(/review-mockups/.test(md), false, 'no form id reaches the exported agent');
      assert.equal(/answerSchema|"values"|ask-forms/.test(md), false, 'no form contract reaches the exported agent');
      assert.equal(/"ask"/.test(md), false, 'the sidecar ask block is never emitted');
      assert.match(md, /\{"questions":\[\{"question"/);

      const skill = await readFile(join(dest, '.claude/skills/forms-export/SKILL.md'), 'utf8');
      assert.equal(/review-mockups/.test(skill), false);
      assert.match(skill, /YOU\*\* call\s+`AskUserQuestion`/s, 'the hoist instruction is unchanged');
    } },
    { name: 'an agent WITHOUT forms produces no forms warning', run: async () => {
      const tpl = await writeKeyGraph({ id: 'wf_exp_noforms', name: 'No forms export', keys: ['planner'] });
      const dest = await tmp();
      const out = await applyExport({ workflowId: tpl.id, destination: 'project', projectDir: dest, onConflict: 'overwrite' });
      assert.equal(out.warnings.some((w) => /not exported/.test(w) && /form/.test(w)), false, JSON.stringify(out.warnings));
    } },
  ]);
});
