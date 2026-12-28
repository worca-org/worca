import { widgetError } from '../../shared/chat-widgets/check.mjs';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function checkWidgetTargets(threadId, widgets, readers, { stored = [] } = {}) {
  const errors = [];
  const byId = new Map((Array.isArray(stored) ? stored : []).filter((r) => r && typeof r === 'object').map((r) => [r.id, r]));
  const proposals = [];
  for (const widget of widgets) {
    const before = byId.get(widget.id);
    if (before && same(widget, before)) continue;
    const { id } = widget;
    for (const [i, row] of widget.rows.entries()) {
      const n = i + 1;
      if (row.bind) {
        const kind = Object.keys(row.bind).find((k) => k !== 'each');
        const target = row.bind[kind];
        const there = kind === 'group' ? await readers.sequence(target) : await readers.run(target);
        if (!there) errors.push(widgetError('bind_missing', { n, id, kind, target }));
      } else if (row.open?.artifact) {
        const { run, path } = row.open.artifact;
        if (!(await readers.artifact(run, path))) errors.push(widgetError('open_missing', { n, id, run, path }));
      } else if (row.open?.attachment) {
        const { attachment } = row.open;
        if (!(await readers.attachment(threadId, attachment))) errors.push(widgetError('open_missing', { n, id, attachment }));
      }
    }
    if (widget.about) {
      const there = widget.about.group ? await readers.sequence(widget.about.group) : await readers.run(widget.about.run);
      if (!there) errors.push(widgetError('about_missing', { id }));
    }
    const kept = Array.isArray(before?.buttons) ? before.buttons : [];
    for (const button of widget.buttons) {
      const old = kept.find((b) => b && b.id === button.id);
      if (!old || !same(old.propose, button.propose)) proposals.push({ id, button });
    }
  }
  for (const { id, button } of proposals) {
    const { tool, input } = button.propose;
    const answer = await readers.proposal(threadId, tool, input);
    if (!answer?.ok) errors.push(widgetError('proposal_refused', { bid: button.id, id, reason: answer?.errors ?? [] }));
  }
  return errors;
}
