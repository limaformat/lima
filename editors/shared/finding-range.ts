import type { LimaFinding } from "./diagnostics.js";

export interface RangeLike {
  start: { line: number; character: number };
  end: { line: number; character: number };
}

/**
 * Maps each Lima finding's 1-based codepoint position to a 0-based UTF-16
 * range, in the order of the findings. The caller supplies the source line
 * because editor document APIs expose it differently. A line is fetched once
 * and read once from its start, whatever the number of findings on it: their
 * columns are converted in ascending order.
 */
export function findingRanges(
  findings: readonly Pick<LimaFinding, "line" | "column" | "length">[],
  lineOffset: number,
  lineText: (line: number) => string,
): RangeLike[] {
  const onLine = new Map<number, number[]>();
  findings.forEach((finding, index) => {
    const line = Math.max(0, finding.line - 1 + lineOffset);
    const indexes = onLine.get(line);
    if (indexes) indexes.push(index);
    else onLine.set(line, [index]);
  });

  const ranges = new Array<RangeLike>(findings.length);
  for (const [line, indexes] of onLine) {
    const text = lineText(line);
    indexes.sort((a, b) => findings[a].column - findings[b].column);
    let character = 0;
    let codepoints = 0;
    for (const index of indexes) {
      const { column, length } = findings[index];
      while (codepoints < column - 1 && character < text.length) {
        character += text.codePointAt(character)! > 0xffff ? 2 : 1;
        codepoints++;
      }
      const end = length === undefined
        ? text.length : Math.min(text.length, character + length);
      ranges[index] = {
        start: { line, character },
        end: { line, character: end },
      };
    }
  }
  return ranges;
}

/**
 * Maps the spans of edits, given by offsets in UTF-16 code units of the Lima text, to ranges of the document. The
 * edits are in the order of the text and `lineStarts` holds the offset at which each line of that text starts, so the
 * lines are passed once.
 */
export function editRanges(
  edits: readonly { start: number; end: number }[],
  lineOffset: number,
  lineStarts: readonly number[],
): RangeLike[] {
  let line = 0;
  const position = (offset: number) => {
    while (line + 1 < lineStarts.length && lineStarts[line + 1] <= offset) line++;
    return { line: line + lineOffset, character: offset - lineStarts[line] };
  };
  return edits.map(({ start, end }) => ({ start: position(start), end: position(end) }));
}
