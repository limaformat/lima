import { splitFrontMatter } from "../../js/src/index.ts";
import { SKILL_FILE } from "../../js/tooling/front-matter-check.ts";
import { DEFAULT_FRONT_MATTER_READER, type FrontMatterReader } from "../../js/tooling/yaml-fixes.ts";
import { MARKDOWN_LANGS } from "./constants.js";
import type { LimaFinding } from "./diagnostics.js";

/** Editor settings before a document chooses its reader and strictness. */
export interface DiagnosticSettings {
  configuredReader: FrontMatterReader;
  strict: boolean;
  ignoreUnresolvedReferences?: boolean;
}

export const DEFAULT_DIAGNOSTIC_SETTINGS: Readonly<DiagnosticSettings> = {
  configuredReader: DEFAULT_FRONT_MATTER_READER,
  strict: true,
};

function isSkillUri(uri: string | undefined): boolean {
  if (uri === undefined) return false;
  // RFC 3986 Appendix B's generic split through the path. The authority is opaque.
  const [, path] = /^(?:[^:/?#]+:)?(?:\/\/[^/?#]*)?([^?#]*)/.exec(uri)!;
  const fileName = path.slice(path.lastIndexOf("/") + 1);
  // A malformed escape or an encoded non-ASCII byte rules out the ASCII skill name.
  if (/%(?![0-7][0-9a-f])/i.test(fileName)) return false;
  return SKILL_FILE.test(decodeURIComponent(fileName));
}

export interface LimaText {
  kind: "lima";
  text: string;
  lineOffset: number;
  reader: FrontMatterReader;
  strict: boolean;
}

/**
 * The Lima text of a document and the 0-based document line of its first
 * line, or, for front matter that opens and never closes, no Lima text and
 * the finding at its opening fence.
 */
export type LimaDocumentText =
  | LimaText
  | { kind: "malformed"; finding: LimaFinding; lineOffset: 0 };

/**
 * Selects standalone Lima text or the front matter of a Markdown/MDX
 * document, split as `docs/front-matter-fences.md` specifies, with its reader and strictness.
 */
export function limaDocumentText(
  languageId: string,
  text: string,
  uri: string | undefined,
  settings: DiagnosticSettings,
): LimaDocumentText | null {
  if (languageId === "lima") return selectedText(text, 0, "lima", settings.strict);
  if (!MARKDOWN_LANGS.has(languageId)) return null;
  const split = splitFrontMatter(text);
  switch (split.kind) {
    case "none":
      return null;
    case "present": {
      const reader = isSkillUri(uri) ? "yaml" : settings.configuredReader;
      // A finding on line `line` of the front matter is on document line
      // `documentStartLine + line - 1`, 1-based.
      return selectedText(split.document, split.documentStartLine - 1, reader, settings.strict);
    }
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

function selectedText(text: string, lineOffset: number, reader: FrontMatterReader, configuredStrict: boolean): LimaText {
  return { kind: "lima", text, lineOffset, reader, strict: reader !== "yaml" && configuredStrict };
}
