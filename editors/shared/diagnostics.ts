/**
 * Pure diagnostic computation — no `vscode` dependency, so it can be unit
 * tested directly. `src/extension.ts` wires the results into the editor.
 *
 * The Lima parser (`@limaformat/lima`) is bundled from the monorepo source
 * so the checker and the published package never drift.
 */

import { inspectCore, parse, LimaError, type LimaDiagnostic, type InspectedDiagnostic, type CoreInspection } from "../../js/src/index.ts";
import { yamlForm } from "../../js/tooling/yaml-fixes.ts";
import { floatSpellingFindings } from "./float-spelling.js";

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
  yamlDiagnostic?: InspectedDiagnostic;
  code: string;
  message: string;
}

export interface CheckOptions {
  /** Default `true` — an editor wants strict feedback, not runtime coercion. */
  strict?: boolean;
  /**
   * Suppress `UNRESOLVED_REFERENCE` and partial-related findings — the
   * editor has no cross-file document or `partials` context, so these are
   * usually false positives. Default `true`.
   */
  ignoreUnresolvedReferences?: boolean;
}

const REFERENCE_CODES = new Set(["UNRESOLVED_REFERENCE", "INVALID_PARTIAL"]);

/**
 * Check Lima syntax, references and float spellings. Never throws.
 */
export function check(text: string, options: CheckOptions = {}, inspection?: CoreInspection): LimaFinding[] {
  const ignoreRefs = options.ignoreUnresolvedReferences ?? true;
  const findings: LimaFinding[] = [];

  try {
    try {
      parse(text, {
        strict: options.strict ?? true,
        onWarning: (d) => findings.push(toFinding("warning", d)),
      });
    } catch (e) {
      if (!(e instanceof LimaError)) throw e;
      findings.push(toFinding("error", e));
    }
    inspection ??= inspectCore(text);
    if (inspection.diagnostics.some(yamlForm)) locateYamlFindings(text, inspection, findings);
    for (const finding of floatSpellingFindings(inspection)) findings.push(finding);
  } catch (e) {
    findings.push({
      severity: "error",
      line: 1,
      column: 1,
      code: "INTERNAL",
      message: e instanceof Error ? e.message : String(e),
    });
  }

  return findings.filter((f) => !(ignoreRefs && REFERENCE_CODES.has(f.code)));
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

function locateYamlFindings(text: string, inspection: CoreInspection, findings: LimaFinding[]) {
  // A syntax diagnostic has a line. Locate the YAML forms at their inspected occurrence so two pairs on one
  // line have separate actions. Identical messages occur in delivery order, including in strict mode's prefix.
  const spans = new Map(inspection.keys.map(({ span }) => [span.start.offset, span]));
  // A quoted value over several lines is marked on its opening line, from the quote to the end of its text there.
  for (const { span, lines } of inspection.scalars) {
    spans.set(span.start.offset, lines ? { start: span.start, end: lines[0].span.end } : span);
  }
  const sites = new Map<string, InspectedDiagnostic[]>();
  // Strict mode reads the opening line of a quoted value over several lines by itself, so its error is not the
  // inspection's warning. An error that the inspection does not have belongs to the value that opens on its line.
  const quoted = new Map<number, InspectedDiagnostic>();
  const inspected = new Set(inspection.diagnostics.map(d => d.message));
  for (let i = inspection.diagnostics.length - 1; i >= 0; i--) {
    const d = inspection.diagnostics[i];
    if (!yamlForm(d) || d.position === "document") continue;
    if (yamlForm(d) === "quoted") quoted.set(d.line, d);
    const queue = sites.get(d.message);
    if (queue) queue.push(d);
    else sites.set(d.message, [d]);
  }
  for (const finding of findings) {
    const diagnostic = sites.get(finding.message)?.pop() ??
      (finding.severity === "error" && !inspected.has(finding.message) ? quoted.get(finding.line) : undefined);
    const site = diagnostic?.position;
    if (site && site !== "document") {
      const span = spans.get(site.offset);
      finding.yamlDiagnostic = diagnostic;
      finding.column = site.column;
      finding.length = span && span.end.line === site.line ? span.end.offset - site.offset
        : text.startsWith(">-", site.offset) ? 2 : 1;
    }
  }
}
