import { inspectCore } from "../../js/src/index.ts";
import { floatSpellingFinding } from "../../js/tooling/float-spelling.ts";
import type { LimaFinding } from "./diagnostics.js";
import { limaDocumentText } from "./document-text.js";
import { findingRanges, type RangeLike } from "./finding-range.js";

export const QUOTE_FLOAT_TITLE = "Quote the value";

export function floatSpellingFindings(text: string): (LimaFinding & { replacement: string })[] {
  return inspectCore(text).scalars.flatMap((scalar) => {
    const warning = floatSpellingFinding(scalar);
    if (!warning) return [];
    const { start, end } = scalar.span;
    return [{
      severity: warning.severity,
      code: warning.ruleId,
      message: `${warning.message}. ${warning.hint}`,
      line: start.line,
      column: start.column,
      length: end.offset - start.offset,
      replacement: `"${scalar.spelling}"`,
    }];
  });
}

/** Use the current text since an editor's diagnostic can lag behind a change. */
export function floatSpellingFixes(
  languageId: string,
  text: string,
  selection: RangeLike,
  lineText: (line: number) => string,
) {
  const target = limaDocumentText(languageId, text);
  if (target?.kind !== "lima") return [];
  const findings = floatSpellingFindings(target.text);
  const ranges = findingRanges(findings, target.lineOffset, lineText);
  return findings.flatMap((finding, index) => {
    const range = ranges[index];
    // The span's start is included for a cursor, and its end is exclusive.
    const intersects = comparePositions(selection.start, range.end) < 0 &&
      (comparePositions(range.start, selection.end) < 0 ||
        comparePositions(range.start, selection.start) === 0);
    return intersects ? [{ finding, range }] : [];
  });
}

function comparePositions(a: RangeLike["start"], b: RangeLike["start"]): number {
  return a.line - b.line || a.character - b.character;
}
