/**
 * Extracts the Lima frontmatter block from a Markdown / MDX document:
 * a `---` fence on the very first line, its content, and a closing `---`
 * fence alone on a line. Pure — no `vscode` dependency.
 */

export interface Frontmatter {
  /** The frontmatter body, without the fences. */
  text: string;
  /** 0-based line index of the first body line (for offsetting findings). */
  startLine: number;
}

const FENCE = /^-{3}[ \t]*$/;

/**
 * Reads the document by physical lines as Lima counts them (§1): a line ends
 * at CRLF, CR, LF or the end of the document. The first fence after the
 * opening one closes the block, also on the very next line, where the front
 * matter is empty.
 */
export function extractFrontmatter(document: string): Frontmatter | null {
  const line = /([^\r\n]*)(?:\r\n|\r|\n|$)/y;
  const opening = line.exec(document)!;
  if (!FENCE.test(opening[1])) return null;
  const bodyStart = line.lastIndex;
  for (let start = bodyStart; start < document.length; start = line.lastIndex) {
    if (FENCE.test(line.exec(document)![1])) {
      // line 0 is the opening fence; the body starts at line 1
      return { text: document.slice(bodyStart, start), startLine: 1 };
    }
  }
  return null;
}
