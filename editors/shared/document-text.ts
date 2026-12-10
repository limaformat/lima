import { splitFrontMatter } from "../../js/src/index.ts";
import { MARKDOWN_LANGS } from "./constants.js";
import type { LimaFinding } from "./diagnostics.js";

/**
 * The Lima text of a document and the 0-based document line of its first
 * line, or, for front matter that opens and never closes, no Lima text and
 * the finding at its opening fence.
 */
export type LimaDocumentText =
  | { kind: "lima"; text: string; lineOffset: number }
  | { kind: "malformed"; finding: LimaFinding; lineOffset: 0 };

/**
 * Selects standalone Lima text or the front matter of a Markdown/MDX
 * document, split as `docs/front-matter-fences.md` specifies.
 */
export function limaDocumentText(
  languageId: string,
  text: string,
): LimaDocumentText | null {
  if (languageId === "lima") return { kind: "lima", text, lineOffset: 0 };
  if (!MARKDOWN_LANGS.has(languageId)) return null;
  const split = splitFrontMatter(text);
  switch (split.kind) {
    case "none":
      return null;
    case "present":
      // A finding on line `line` of the front matter is on document line
      // `documentStartLine + line - 1`, 1-based.
      return {
        kind: "lima",
        text: split.document,
        lineOffset: split.documentStartLine - 1,
      };
    case "malformed": {
      const { id, line, column, hint } = split.finding;
      return {
        kind: "malformed",
        lineOffset: 0,
        finding: {
          severity: "error",
          line,
          column,
          length: "---".length,
          code: id,
          message: `Lima: the front matter that opens at line ${line} has no closing fence. ${hint}`,
        },
      };
    }
  }
}
