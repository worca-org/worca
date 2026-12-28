const EMPTY_PAIRS = new Set(['{}', '()', '[]']);
const WORDS_AFTER_BLOCK = new Set(['else', 'catch', 'finally']);

const textOf = (source, range) => (range ? source.slice(range.start, range.end) : '');

function spacesBetween(source, start, comments, end) {
  const starts = [start, ...comments.map((comment) => comment.end)];
  const ends = [...comments.map((comment) => comment.start), end];
  return starts.map((from, index) => source.slice(from, ends[index]));
}

export function* gapsBetween(source, anchors, comments) {
  let position = 0;
  let previous = null;
  for (const next of [...anchors, null]) {
    const start = previous?.end ?? 0;
    const end = next?.start ?? source.length;
    const first = position;
    while (position < comments.length && comments[position].start < end) position += 1;
    const inside = comments.slice(first, position);
    yield {
      previous,
      next,
      comments: inside,
      before: textOf(source, previous),
      after: textOf(source, next),
      text: source.slice(start, end),
      spaces: spacesBetween(source, start, inside, end),
    };
    previous = next;
  }
}

export const isEmptyPair = ({ before, after }) => EMPTY_PAIRS.has(before + after);

export const isAfterBlock = ({ before, after }) => before === '}' && WORDS_AFTER_BLOCK.has(after);
