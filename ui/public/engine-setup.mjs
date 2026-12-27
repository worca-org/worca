import { engineSetup, engineSetupDocs } from '../../src/shared/engine-setup.mjs';
import { findingText } from '../../src/shared/cli-finding.mjs';
import { pickerEngineLabel } from './ask-engine.mjs';
import { h as el } from './dom.mjs';
import { markTile } from './models/brand-marks.mjs';
import { copyButton, copyFromButton } from './copy-button.mjs';

const INLINE = /`([^`]+)`|\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g;
export function inlineParts(text) {
  const out = [];
  const s = String(text || '');
  let at = 0;
  for (const m of s.matchAll(INLINE)) {
    if (m.index > at) out.push({ text: s.slice(at, m.index) });
    out.push(m[1] !== undefined ? { code: m[1] } : { link: m[2], href: m[3] });
    at = m.index + m[0].length;
  }
  if (at < s.length) out.push({ text: s.slice(at) });
  return out;
}

function link(doc, href, text) {
  const a = el(doc, 'a', null, text);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}
export function appendInline(doc, parent, text) {
  for (const p of inlineParts(text)) {
    if (p.code !== undefined) parent.appendChild(el(doc, 'code', null, p.code));
    else if (p.link !== undefined) parent.appendChild(link(doc, p.href, p.link));
    else parent.appendChild(doc.createTextNode(p.text));
  }
  return parent;
}
const para = (doc, cls, text) => appendInline(doc, el(doc, 'p', cls), text);

const SIGN_IN_UNVERIFIABLE = new Set(['copilot', 'goose', 'qwen']);
const listOf = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
const ticks = (names) => listOf(names.map((n) => `\`${n}\``));

function problemsOf(engine, status, label, command) {
  const found = status.finding || (status.installed === false ? { engine, state: 'missing', reason: 'not-found' } : null);
  const out = [];
  if (found) out.push({ ...findingText(found, { label, command, surface: 'page' }), finding: found });
  const shell = status.shell;
  if (shell?.tested && shell.fails?.length) {
    for (const c of shell.fails) {
      if (found?.state === 'shell' && found.command === c) continue;
      const f = { engine, state: 'shell', reason: 'shell-file', command: c, file: shell.file };
      out.push({ ...findingText(f, { label, command, surface: 'page' }), finding: f });
    }
  }
  return out.sort((a, b) => (b.tone === 'fail') - (a.tone === 'fail'));
}

function checkedLineOf(status, lines, checked) {
  if (!checked) return '';
  if (!checked.ok) return `Couldn't check just now: ${checked.error}`;
  const first = lines[0];
  if (first) {
    if (first.state === 'shell') return `Checked just now: ${first.finding.command} still fails.`;
    if (first.state === 'missing') return 'Checked just now: still not found.';
    if (first.state === 'cli') return "Checked just now: still can't run.";
    if (first.state === 'signin') return 'Checked just now: still not signed in.';
    return 'Checked just now: still not ready.';
  }
  const shell = status.shell;
  if (shell?.tested && !shell.fails.length && shell.replaces?.length) return `Checked just now: ${ticks(shell.replaces)} starts.`;
  return 'Checked just now: ready.';
}

export function withSignInAnswer(status, onboarding) {
  if (!status || !status.installed || status.broker) return status;
  const f = status.finding;
  if (f && (f.state === 'cli' || f.state === 'missing')) return status;
  const auth = onboarding?.claude?.auth;
  if (auth === 'signed-out') return { ...status, ready: false, finding: { engine: 'claude', state: 'signin', reason: 'signed-out' } };
  if (auth === 'signed-in' && f?.state === 'signin') return { ...status, ready: true, finding: null, reason: null };
  return status;
}

export function setupDialogModel(engine, status, { checked = null } = {}) {
  const setup = engineSetup(engine);
  const label = pickerEngineLabel(engine);
  const command = status?.bin || engine;
  const base = { label, command, word: 'Checking…', tone: 'off', lines: [], commands: [], hint: '', readyLine: '', notes: [], checkedLine: '',
    showCheck: true, checkPrimary: false };
  if (!status) return checked && !checked.ok ? { ...base, word: 'Not ready', checkedLine: checkedLineOf(null, [], checked) } : base;
  const problems = problemsOf(engine, status, label, command);
  const lines = problems.map((p) => ({ cause: p.cause, fix: p.fix, restart: p.restart, tone: p.tone, state: p.state, word: p.word, finding: p.finding }));
  let word = 'Ready';
  let tone = 'ok';
  let cmds = [];
  let hint = '';
  let readyLine = '';
  const notes = [];
  if (problems.length) {
    word = problems[0].word;
    tone = problems[0].tone;
    const first = problems[0];
    if (first.commands === 'install') cmds = [...(setup?.install || []), ...(setup?.signIn.commands || [])];
    else if (first.commands === 'signin') cmds = [...(setup?.signIn.commands || [])];
    hint = first.hint || '';
  } else if (status.installed && status.ready === false) {
    word = status.broker ? 'Locked' : 'Not ready';
    tone = status.broker ? 'off' : 'need';
    lines.push({ cause: status.reason || '', fix: '', restart: !!status.broker, tone, state: 'other', word, finding: null });
  } else {
    const unverifiable = SIGN_IN_UNVERIFIABLE.has(engine);
    const reason = String(status.reason || '').trim().replace(/\.+$/, '');
    const confirmed = status.ready === true && !reason && !unverifiable;
    readyLine = confirmed ? `\`${command}\` is installed and signed in.` : `\`${command}\` is installed.`;
    if (unverifiable) cmds = [...(setup?.signIn.commands || [])];
    if (reason) notes.push(`${reason[0].toUpperCase()}${reason.slice(1)}.`);
    if (status.uses?.length) notes.push(`Uses ${ticks(status.uses)}.`);
    const shell = status.shell;
    if (shell && !shell.tested && shell.replaces?.length) notes.push(`\`${shell.file}\` has its own ${ticks(shell.replaces)}. Check again tests it.`);
  }
  const broker = !!status.broker && !problems.length && status.ready === false;
  return {
    label, command, word, tone, lines, commands: cmds, hint, readyLine, notes,
    checkedLine: checkedLineOf(status, lines, checked),
    showCheck: !broker && (!lines.length || lines.some((l) => !l.restart)),
    checkPrimary: lines.length > 0,
  };
}

function commandBlock(doc, text) {
  const box = el(doc, 'div', 'md-code');
  const pre = el(doc, 'pre', 'ob-setup-cmd');
  pre.appendChild(el(doc, 'code', null, text));
  const btn = copyButton(doc, { name: 'Copy command', cls: 'md-code-copy' });
  btn.addEventListener('click', () => { void copyFromButton(btn, text); });
  box.append(pre, btn);
  return box;
}

export function renderEngineSetup(doc, { mark, title, state, guide, status, check, close }, engine, model, { checkHadFocus = false } = {}) {
  if (!engineSetup(engine) || !model) return false;
  if (mark) mark.replaceChildren(markTile(doc, { kind: 'harness', key: engine }));
  if (title) title.textContent = model.label;
  if (state) {
    state.className = `mdl-st ${model.tone}`;
    state.textContent = model.word;
  }
  if (guide) {
    const parts = [];
    for (const l of model.lines) {
      const pair = el(doc, 'div', 'ob-setup-pair');
      if (l.cause) pair.appendChild(para(doc, 'ob-setup-cause', l.cause));
      if (l.fix) pair.appendChild(para(doc, 'ob-setup-fix', l.fix));
      parts.push(pair);
    }
    for (const c of model.commands) parts.push(commandBlock(doc, c));
    if (model.hint) parts.push(para(doc, 'ob-setup-note', model.hint));
    if (model.readyLine) parts.push(para(doc, 'ob-setup-note', model.readyLine));
    for (const n of model.notes) parts.push(para(doc, 'ob-setup-note', n));
    guide.replaceChildren(...parts);
  }
  if (status) {
    status.replaceChildren();
    if (model.checkedLine) status.appendChild(para(doc, 'ob-setup-checked', model.checkedLine));
  }
  if (check) {
    const had = checkHadFocus || doc.activeElement === check;
    check.hidden = !model.showCheck;
    check.classList.toggle('btn-primary', model.checkPrimary);
    if (check.hidden && had && close && close.closest('.hidden,[hidden]') == null) close.focus();
  }
  return true;
}

export function paintSetupDocsLink(a, engine) {
  if (!a || !engineSetup(engine)) return false;
  const name = `${pickerEngineLabel(engine)} setup in the docs`;
  a.href = engineSetupDocs(engine);
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.title = name;
  a.setAttribute('aria-label', name);
  return true;
}
