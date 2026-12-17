import type { CoreInspection } from "../../js/src/index.ts";
import { floatSpellingFinding } from "../../js/tooling/float-spelling.ts";
import type { LimaFinding } from "./diagnostics.js";

export function floatSpellingFindings(inspection: CoreInspection): (LimaFinding & { replacement: string })[] {
  return inspection.scalars.flatMap((scalar) => {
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
