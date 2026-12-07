/**
 * Pure diagnostic computation — no `vscode` dependency, so it can be unit
 * tested directly. `src/extension.ts` wires the results into the editor.
 *
 * The Lima parser (`@limaformat/lima`) is bundled from the monorepo source
 * so the checker and the published package never drift.
 */

import { parse, LimaError, type LimaDiagnostic } from "../../js/src/index.ts";

export type Severity = "error" | "warning";

export interface LimaFinding {
  severity: Severity;
  /** 1-based line within the parsed text. */
  line: number;
  /** 1-based column within the line. `1` when the parser gave no column. */
  column: number;
  /** Length of the offending token in UTF-16 code units, when known. */
  length?: number;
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
 * Parse `text` as Lima and return every finding. Never throws.
 */
export function check(text: string, options: CheckOptions = {}): LimaFinding[] {
  const ignoreRefs = options.ignoreUnresolvedReferences ?? true;
  const findings: LimaFinding[] = [];

  try {
    parse(text, {
      strict: options.strict ?? true,
      onWarning: (d) => findings.push(toFinding("warning", d)),
    });
  } catch (e) {
    if (e instanceof LimaError) {
      findings.push(toFinding("error", e));
    } else {
      // A non-Lima error (e.g. a TypeError from a bad option) — surface it
      // rather than swallow it, but without a position.
      findings.push({
        severity: "error",
        line: 1,
        column: 1,
        code: "INTERNAL",
        message: e instanceof Error ? e.message : String(e),
      });
    }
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
