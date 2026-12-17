// Recompute the finding and its edit from the current text. The client's diagnostic may predate an edit.
import { inspectCore, type InspectedDiagnostic } from "../../js/src/inspect.ts";
import { applyEdits, FixVerification, yamlFixes } from "../../js/tooling/yaml-fixes.ts";
import { check, type LimaFinding, type CheckOptions } from "./diagnostics.js";
import { limaDocumentText } from "./document-text.js";
import { findingRanges, type RangeLike } from "./finding-range.js";

function compare(a: RangeLike["start"], b: RangeLike["start"]): number {
  return a.line - b.line || a.character - b.character;
}

interface QuickFix {
  finding: LimaFinding;
  range: RangeLike;
  editRange: RangeLike;
  replacement: string;
  title: string;
}

export function quickFixes(languageId: string, text: string, selection: RangeLike,
  lineText: (line: number) => string, config: CheckOptions): QuickFix[] {
  const target = limaDocumentText(languageId, text);
  if (target?.kind !== "lima") return [];
  // The request starts with a Core inspection and one diagnostic parse before trying any edits.
  const verification = new FixVerification();
  const inspection = verification.read(() => inspectCore(target.text))!;
  const findings = verification.read(() => check(target.text, config, inspection))!;
  const ranges = findingRanges(findings, target.lineOffset, lineText);
  const actions: QuickFix[] = [];
  const selected = new Map<InspectedDiagnostic, { finding: LimaFinding; range: RangeLike }>();
  findings.forEach((finding, i) => {
    const range = ranges[i];
    // Include a cursor at the start of the diagnostic and exclude one at its end.
    const intersects = compare(selection.start, range.end) < 0 &&
      (compare(range.start, selection.end) < 0 || compare(range.start, selection.start) === 0);
    if (!intersects) return;
    if (finding.replacement !== undefined) {
      actions.push({ finding, range, title: "Quote the value", editRange: range, replacement: finding.replacement });
    } else if (finding.yamlDiagnostic) {
      selected.set(finding.yamlDiagnostic, { finding, range });
    }
  });

  if (selected.size === 0) return actions;
  const fixes = yamlFixes(target.text, { select: fix => selected.has(fix.diagnostic), verification, inspection });
  const ends = findingRanges(fixes.map(fix => fix.span.end), target.lineOffset, lineText);
  fixes.forEach(({ diagnostic, title, span, edits }, i) => {
    const replacement = applyEdits(target.text, edits, span.start.offset, span.end.offset);
    const { finding, range } = selected.get(diagnostic)!;
    actions.push({ finding, range, title, replacement, editRange: { start: range.start, end: ends[i].start } });
  });
  return actions;
}
