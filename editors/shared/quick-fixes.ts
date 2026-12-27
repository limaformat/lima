// Recompute the finding and its edit from the current text. The client's diagnostic may predate an edit.
import { inspectForms, strictCoreError, type InspectedDiagnostic } from "../../js/src/inspect.ts";
import { DOCUMENT_BYTES, STRING_LENGTH } from "../../js/src/limits.ts";
import { applyEdits, lineStarts, throughEdits } from "../../js/tooling/text-edits.ts";
import { fixKeepsValue, FixVerification, separateYamlFixes, type YamlFix } from "../../js/tooling/yaml-fixes.ts";
import { check, type LimaFinding } from "./diagnostics.js";
import type { LimaDocumentText } from "./document-text.js";
import { editRanges, findingRanges, type RangeLike } from "./finding-range.js";

function compare(a: RangeLike["start"], b: RangeLike["start"]): number {
  return a.line - b.line || a.character - b.character;
}

/** One action for one finding. Its edits are against the current text, in the order of that text, none inside another. */
interface QuickFix {
  finding: LimaFinding;
  range: RangeLike;
  title: string;
  edits: { range: RangeLike; newText: string }[];
}

export function quickFixes(target: LimaDocumentText | null, selection: RangeLike,
  lineText: (line: number) => string, ignoreUnresolvedReferences?: boolean): QuickFix[] {
  if (target?.kind !== "lima") return [];
  // The request starts with a Core inspection and one diagnostic parse before trying any edits.
  const verification = new FixVerification();
  const inspection = verification.read(() => inspectForms(target.text))!;
  const findings = verification.read(() => check(target, ignoreUnresolvedReferences, inspection))!;
  const ranges = findingRanges(findings, target.lineOffset, lineText);
  const actions: QuickFix[] = [];
  const selected = new Map<InspectedDiagnostic, { finding: LimaFinding; range: RangeLike }>();
  // In quotes a float is the string of its spelling wherever it stands: digits, a sign, a point and an exponent are
  // text there, and nothing else. The document is two bytes longer, and the limits of a document and of a string are
  // all that the change can cross, so they are checked here, without a read.
  const room = DOCUMENT_BYTES - Buffer.byteLength(target.text);
  const quotable = (quoted: string) => room >= 2 && quoted.length - 2 <= STRING_LENGTH;
  findings.forEach((finding, i) => {
    const range = ranges[i];
    // Include a cursor at the start of the diagnostic and exclude one at its end.
    const intersects = compare(selection.start, range.end) < 0 &&
      (compare(range.start, selection.end) < 0 || compare(range.start, selection.start) === 0);
    if (!intersects) return;
    if (finding.replacement !== undefined) {
      if (quotable(finding.replacement))
        actions.push({ finding, range, title: "Quote the value", edits: [{ range, newText: finding.replacement }] });
    } else if (finding.yamlDiagnostic) {
      selected.set(finding.yamlDiagnostic, { finding, range });
    }
  });

  if (selected.size === 0) return actions;
  // The client applies one action, so each is read back by itself: an edit that keeps the reading only together
  // with another is no action. The reads of the request are shared, and a fix that they do not reach is not offered.
  const fixes = separateYamlFixes(target.text, {
    select: (fix, text) => selected.has(fix.diagnostic) && fixKeepsValue(fix, text, target.reader),
    verification,
    reading: { inspection },
  });
  // The action at the error of strict mode ends that error: with it made, strict mode reads the document, or its
  // first error has another code or another place. What lies behind the first error is not promised. One more read
  // tells, and where none is left there is no action.
  const ends = ({ diagnostic, edits }: YamlFix) => {
    const error = selected.get(diagnostic)!.finding.strictError;
    if (!error) return true;
    const after = verification.read(() => ({ error: strictCoreError(applyEdits(target.text, edits)) }));
    if (!after) return false;
    const place = after.error?.position;
    return after.error?.code !== error.code || place === "document" || place?.offset !== throughEdits(error.offset, edits);
  };
  const starts = lineStarts(target.text);
  for (const fix of fixes.filter(ends)) {
    const spans = editRanges(fix.edits, target.lineOffset, starts);
    actions.push({ ...selected.get(fix.diagnostic)!, title: fix.title,
      edits: fix.edits.map((edit, i) => ({ range: spans[i], newText: edit.replacement })) });
  }
  return actions;
}
