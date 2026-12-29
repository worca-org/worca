import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';

const REVIEWS = ['security', 'core', 'tests', 'design', 'update'];
const ISSUE_LINE = /^[\s>*_-]*Severity[\s*_]*:|^\s*#{3,}\s/mi;
const NO_ISSUE = 'No issues in this lens.';
const JOIN_TEXT = /^# [A-Za-z]+ review\n\n(?:Joined|Not needed): [^\n]*\n(?:\nNo issues in this lens\.\n)?$/;
const isQuiet = (text) => text !== null && text.trim() !== '' && !ISSUE_LINE.test(text)
  && (text.split('\n').some((line) => line.trim() === NO_ISSUE) || JOIN_TEXT.test(text));

export default async function ({ inputs, outputs }) {
  copyFileSync(inputs.scan.path, outputs.scan.path);
  const texts = {};
  const asks = [];
  for (const lens of REVIEWS) {
    let text = null;
    try { text = readFileSync(inputs[lens].path, 'utf8'); } catch {}
    texts[lens] = text ?? '';
    if (!isQuiet(text)) asks.push(lens);
  }
  writeFileSync(outputs.core.path, `${texts.core.trimEnd()}\n\n${texts.update}`, 'utf8');
  if (asks.length) {
    writeFileSync(outputs.none.path, '# Challenge\n\nThe challenge was started.\n', 'utf8');
    const summary = `New issues to check: ${asks.join(', ')}`;
    return { summary, verdict: { summary, issues: [] } };
  }
  const summary = 'No new issue to check, so the challenge was not started.';
  writeFileSync(outputs.none.path, `# Challenge\n\n${summary}\n`, 'utf8');
  return { summary, verdict: { summary, issues: [{ severity: 'major', title: 'No new issue to check', detail: summary, location: '' }] } };
}
