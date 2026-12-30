/**
 * Pure diagnostic computation — no `vscode` dependency, so it can be unit
 * tested directly. `src/extension.ts` wires the results into the editor.
 *
 * The Lima parser (`@limaformat/lima`) is bundled from the monorepo source
 * so the checker and the published package never drift.
 */

import { parse, LimaError, type LimaDiagnostic, type InspectedDiagnostic, type SourcePosition } from "../../js/src/index.ts";
import { lineMessage } from "../../js/src/errors.ts";
import { inspectForms, strictCoreError, type FormedDiagnostic, type FormedInspection } from "../../js/src/inspect.ts";
import { frontMatterHint, frontMatterLintFindings } from "../../js/tooling/front-matter-check.ts";
import type { FrontMatterReader } from "../../js/tooling/yaml-fixes.ts";
import { yamlSyntaxFindings } from "../../js/tooling/yaml-syntax.ts";
import type { LimaText } from "./document-text.js";

export type Severity = "error" | "warning";

export interface LimaFinding {
  severity: Severity;
  /** 1-based line within the parsed text. */
  line: number;
  /** 1-based column within the line. `1` when the parser gave no column. */
  column: number;
  /** Length of the offending token in UTF-16 code units, when known. */
  length?: number;
  replacement?: string;
  /** The recovery of a YAML form whose repair is the repair of this finding. */
  yamlDiagnostic?: InspectedDiagnostic;
  /** On the error of strict mode that has such a repair: its code and its offset in the text. An action has to end it. */
  strictError?: { code: string; offset: number };
  code: string;
  message: string;
}

const REFERENCE_CODES = new Set(["UNRESOLVED_REFERENCE", "INVALID_PARTIAL"]);

/**
 * Check Lima syntax, references and the front matter rules for the selected reading. Never throws.
 */
export function check({ text, reader, strict }: Pick<LimaText, "text" | "reader" | "strict">,
  ignoreUnresolvedReferences = true, inspection?: FormedInspection): LimaFinding[] {
  const findings: LimaFinding[] = [];

  try {
    inspection ??= inspectForms(text);
    // Strict Core stops where non-strict Core has its first diagnostic, or before it. So the inspection tells that
    // strict mode has a Core error, and a strict reading of Core where: the error is the one that `parse` throws.
    const stopped = strict && inspection.diagnostics.length ? strictCoreError(text) : undefined;
    if (stopped) {
      findings.push(toFinding("error", stopped));
    } else {
      try {
        parse(text, {
          strict,
          onWarning: (d) => findings.push(toFinding("warning", d)),
        });
      } catch (e) {
        if (!(e instanceof LimaError)) throw e;
        findings.push(toFinding("error", e));
      }
    }
    locateYamlFindings(text, inspection, findings, reader, stopped);
    for (const { position, finding, scalar } of frontMatterLintFindings(inspection, text, reader)) {
      findings.push({
        severity: finding.severity,
        code: finding.ruleId,
        message: `${finding.message}. ${finding.hint}`,
        line: position.line,
        column: position.column,
        ...(scalar && {
          length: scalar.span.end.offset - position.offset,
          replacement: `"${scalar.spelling}"`,
        }),
      });
    }
    for (const { ruleId, ...finding } of yamlSyntaxFindings(text, reader)) {
      findings.push({ code: ruleId, ...finding });
    }
  } catch (e) {
    findings.push({
      severity: "error",
      line: 1,
      column: 1,
      code: "INTERNAL",
      message: e instanceof Error ? e.message : String(e),
    });
  }

  return findings.filter((f) => !(ignoreUnresolvedReferences && REFERENCE_CODES.has(f.code)));
}

function toFinding(
  severity: Severity,
  d: LimaDiagnostic,
): LimaFinding {
  return {
    severity,
    line: d.line ?? 1,
    column: d.column ?? 1,
    length: d.token?.length,
    code: d.code,
    message: d.message,
  };
}

// A finding of the reader has a line, and the inspection has its place. Non-strict Core delivers the diagnostics that
// the inspection lists, in that order, before any of References: a finding of a YAML form is the recovery of its turn,
// shown at that occurrence, so that two pairs on one line have separate actions.
//
// The error at which strict Core stops is such a recovery where the reader names its form: the one recovery of that
// form that starts where the error stands. An error without a form is none, whatever stands at its place: a place
// tells where the strict reading stopped, and not what it stopped in. Two recoveries where the rule expects one are
// none either. A request reads the repair back: it has to end `strictError`.
function locateYamlFindings(text: string, inspection: FormedInspection, findings: LimaFinding[],
  reader: FrontMatterReader, stopped?: FormedDiagnostic) {
  const spans = new Map(inspection.keys.map(({ span }) => [span.start.offset, span]));
  // A quoted value over several lines is marked on its opening line, from the quote to the end of its text there.
  for (const { span, lines } of inspection.scalars) {
    spans.set(span.start.offset, lines ? { start: span.start, end: lines[0].span.end } : span);
  }
  const show = (finding: LimaFinding, diagnostic: InspectedDiagnostic, site: SourcePosition) => {
    const span = spans.get(site.offset);
    finding.yamlDiagnostic = diagnostic;
    finding.column = site.column;
    // Without a span that ends on its line, as where a later member of the same name replaced the key at the site,
    // the finding covers the header `>-` of a folded scalar or the one character there. That character is whole: one
    // outside the Basic Multilingual Plane has two UTF-16 code units.
    finding.length = span && span.end.line === site.line ? span.end.offset - site.offset
      : text.startsWith(">-", site.offset) ? 2 : text.codePointAt(site.offset)! > 0xffff ? 2 : 1;
  };
  if (!stopped) {
    inspection.diagnostics.forEach((diagnostic, i) => {
      const finding = findings.at(i);
      if (!finding) return;
      const { position, hint } = diagnostic;
      const readerHint = frontMatterHint(diagnostic, text, reader);
      if (readerHint !== hint) finding.message = lineMessage(diagnostic.line, diagnostic.detail, readerHint);
      if (finding.line === diagnostic.line && diagnostic.form && position !== "document") show(finding, diagnostic, position);
    });
    return;
  }
  const site = stopped.position;
  if (site === "document" || !stopped.form) return;
  const [owner, second] = inspection.diagnostics.filter(({ form, position }) =>
    form === stopped.form && position !== "document" && position.offset === site.offset);
  if (!owner || second) return;
  show(findings[0], owner, site);
  findings[0].strictError = { code: stopped.code, offset: site.offset };
}
