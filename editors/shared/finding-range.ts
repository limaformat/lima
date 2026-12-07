import type { LimaFinding } from "./diagnostics.js";

export interface RangeLike {
  start: { line: number; character: number };
  end: { line: number; character: number };
}

/**
 * Maps a Lima finding's 1-based codepoint position to a 0-based UTF-16 range.
 * The caller supplies the source line because editor document APIs expose it
 * differently.
 */
export function findingRange(
  finding: LimaFinding,
  lineOffset: number,
  lineText: (line: number) => string,
): RangeLike {
  const line = Math.max(0, finding.line - 1 + lineOffset);
  const text = lineText(line);
  const startCodepoint = finding.column - 1;
  let startCharacter = 0;
  let codepoints = 0;
  for (const character of text) {
    if (codepoints === startCodepoint) break;
    startCharacter += character.length;
    codepoints++;
  }
  const endCharacter = finding.length === undefined
    ? text.length : Math.min(text.length, startCharacter + finding.length);

  return {
    start: { line, character: startCharacter },
    end: { line, character: endCharacter },
  };
}
