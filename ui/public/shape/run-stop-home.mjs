// ui/public/shape/run-stop-home.mjs — Shaper small runs, run 10 (D6): a stopped run's page and its side panel name the
// stop and link to where it is answered ("The four places", docs/shape-it-first.md). One line: the stop's title from
// the shared description (stoppedRunStop: a failed run counts as stopped) and one link, to the feature's card in Chat
// or, with no chat, to the feature page. It has no button: the stop is answered there. A run that asks keeps its own
// answer buttons on the page, so this line is only for a stopped run. Pure: DOM only through the host's document.
import { describeStop, stoppedRunStop } from '../../../src/shared/shape/stop-description.mjs';

const STOPPED = new Set(['stopped', 'error', 'failed']);

/** The line for a pipeline's `/slice` answer `info`: {title, href, link}, or null unless it is a stopped run of a
 *  marked (flag-started) feature. `plain`: the lead's plain wording. */
export function runStopHomeModel(info, { plain = false } = {}) {
  if (!info || typeof info !== 'object' || !Array.isArray(info.owns) || !Number.isInteger(info.index) || !STOPPED.has(info.state)) return null;
  const d = describeStop(stoppedRunStop({ index: info.index, state: info.state }), { plain: plain === true, runTitle: info.sliceTitle || '' });
  if (!d) return null;
  return info.threadId
    ? { title: d.title, href: `#chat/${encodeURIComponent(info.threadId)}`, link: 'Answer it on the feature\'s card in Chat' }
    : { title: d.title, href: `#feature/${encodeURIComponent(info.featureId)}`, link: 'Answer it on the feature page' };
}

/** Empty `host`, then draw the line for `model` (none for null). The host never takes the line's class, so a page with
 *  no stopped run holds no `.stop-home`. */
export function mountRunStopHome(host, model) {
  if (!host) return;
  host.replaceChildren();
  if (!model) return;
  const doc = host.ownerDocument;
  const line = doc.createElement('div');
  line.className = 'stop-home';
  const title = doc.createElement('span');
  title.className = 'stop-home-title';
  title.textContent = model.title;
  const a = doc.createElement('a');
  a.className = 'rd-fact-link';
  a.href = model.href;
  a.textContent = model.link;
  line.append(title, a);
  host.appendChild(line);
}
