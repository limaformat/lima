import { outline, type LimaOutlineReference } from "../../js/src/index.ts";
import type { LimaDocumentText, LimaText } from "./document-text.js";
import type { RangeLike } from "./finding-range.js";

export interface PositionLike {
  line: number;
  character: number;
}

export interface LimaReference {
  kind: "document" | "partial" | "escape";
  path: string;
  token: string;
  range: RangeLike;
  hover: string;
  /** Present only for document references whose path resolves. */
  definition?: RangeLike;
}

export interface ReferenceDocument {
  uri: string | { toString(): string };
  languageId: string;
  version: number;
}

const valueKinds = { array: "sequence", bool: "boolean", int: "integer", float: "float",
  string: "string", mapping: "mapping", null: "null", instant: "instant" };

type ReferenceIndex = {
  byLine: Map<number, LimaOutlineReference[]>;
  strictInvalid: boolean;
  firstLineColumns: number;
};

type CachedDocument = {
  version: number;
  languageId: string;
  strict: boolean;
  index: ReferenceIndex;
};

/**
 * Version-keyed navigation cache shared by direct and LSP editor adapters.
 * Hover and definition reuse the outline for the same version and strictness.
 */
export class ReferenceResolver {
  private readonly documents = new Map<string, CachedDocument>();

  referenceAt(
    document: ReferenceDocument,
    position: PositionLike,
    target: LimaDocumentText | null,
  ): LimaReference | null {
    if (target?.kind !== "lima") return null;
    return referenceFromIndex(this.indexFor(document, target), position, target.lineOffset);
  }

  delete(uri: string): void {
    this.documents.delete(uri);
  }

  clear(): void {
    this.documents.clear();
  }

  private indexFor(
    document: ReferenceDocument,
    { strict, text }: LimaText,
  ): ReferenceIndex {
    const uri = document.uri.toString();
    const cached = this.documents.get(uri);
    if (
      cached?.version === document.version &&
      cached.languageId === document.languageId &&
      cached.strict === strict
    ) {
      return cached.index;
    }

    const index = createReferenceIndex(text, strict);
    this.documents.set(uri, {
      version: document.version,
      languageId: document.languageId,
      strict,
      index,
    });
    return index;
  }
}

function createReferenceIndex(
  text: string,
  strict: boolean,
): ReferenceIndex {
  const { references, diagnostics } = outline(text);
  const byLine = new Map<number, LimaOutlineReference[]>();
  for (const reference of references) {
    const line = reference.span.start.line - 1;
    const entries = byLine.get(line);
    if (entries) entries.push(reference);
    else byLine.set(line, [reference]);
  }
  // Errors from reference evaluation carry their token. A strict Core
  // error prevents navigation even if the recovering reader found the key.
  const first = diagnostics[0];
  return {
    byLine,
    strictInvalid: strict && first !== undefined && first.token === undefined,
    firstLineColumns: text.startsWith("\uFEFF") ? 1 : 0,
  };
}

function referenceFromIndex(
  index: ReferenceIndex,
  position: PositionLike,
  lineOffset: number,
): LimaReference | null {
  const line = position.line - lineOffset;
  const prefix = line === 0 ? index.firstLineColumns : 0;
  const column = position.character - prefix + 1;
  const ref = index.byLine.get(line)?.find(({ span }) =>
    span.start.column <= column && column < span.end.column
  );
  if (!ref) return null;
  const { kind, token, span, target } = ref;
  const path = token.slice(2, -1);
  const range = lineRange(position.line, span.start.column - 1 + prefix, span.end.column - 1 + prefix);
  if (kind === "escape") return { kind, token, path, range, hover: "`$$` inserts one literal dollar sign." };
  const heading = `**Lima ${kind} reference** \`${token}\`\n\n`;
  let detail: string;
  let definition: RangeLike | undefined;
  if (kind === "partial") {
    detail = "Value supplied by the caller; not resolvable in this document.";
  } else if (index.strictInvalid) {
    detail = "Target resolution is unavailable because this document does not parse in the configured strict mode.";
  } else if (target === "needs-partials") {
    detail = `Target \`${path}\` exists, but resolution cannot be verified because this document contains partial values supplied by the caller.`;
  } else if (target) {
    const line = target.key.span.start.line - 1 + lineOffset;
    definition = lineRange(line, 0, 0);
    const label = valueKinds[target.kind];
    detail = `Target \`${path}\` (${label}), defined on line ${line + 1}.`;
  } else {
    detail = `No matching resolvable document path \`${path}\` was found.`;
  }
  return { kind, token, path, range, hover: heading + detail, definition };
}

function lineRange(
  line: number,
  startCharacter: number,
  endCharacter: number,
): RangeLike {
  return {
    start: { line, character: startCharacter },
    end: { line, character: endCharacter },
  };
}
