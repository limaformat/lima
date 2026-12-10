/**
 * Tests the Lima text an editor checks: a `.lima` document, or the front
 * matter of a Markdown / MDX document. The corpus of the front matter fences
 * companion tests the splitting itself.
 */

import { expect, test } from "bun:test";
import { check } from "./diagnostics.js";
import { limaDocumentText } from "./document-text.js";
import { findingRanges } from "./finding-range.js";

test("the front matter of a Markdown document is its Lima text, from document line 2", () => {
  const md = "---\ntitle: Hi\ndraft: true\n---\n\n# Body\n";
  expect(limaDocumentText("markdown", md)).toEqual({
    kind: "lima",
    text: "title: Hi\ndraft: true\n",
    lineOffset: 1,
  });
  expect(limaDocumentText("lima", md)).toEqual({ kind: "lima", text: md, lineOffset: 0 });
  expect(limaDocumentText("plaintext", md)).toBeNull();
});

test("a Markdown document without front matter has no Lima text", () => {
  expect(limaDocumentText("markdown", "# Just a heading\n\n---\n")).toBeNull();
  expect(limaDocumentText("mdx", "\n---\ntitle: x\n---\n")).toBeNull();
  expect(limaDocumentText("markdown", "---lima\ntitle: x\n---\n")).toBeNull();
});

test("a frontmatter error is found in the front matter, with the right line", () => {
  const md = "---\ntitle: ok\nwhen: 2024-13-99\n---\n# body\n";
  const target = limaDocumentText("markdown", md);
  if (target?.kind !== "lima") throw new Error("expected Lima text");
  const f = check(target.text);
  expect(f.some((d) => d.severity === "error")).toBe(true);
  // "when:" is line 2 of the front matter; the editors add the line offset
  // (1) to land it on document line 3.
  expect(f[0].line).toBe(2);
  expect(target.lineOffset).toBe(1);
});

test("adjacent fences hold empty front matter, and a later --- is Markdown's", () => {
  const md = "---\n---\nBody text\n---\n";
  const target = limaDocumentText("markdown", md);
  expect(target).toEqual({ kind: "lima", text: "", lineOffset: 1 });
  for (const strict of [true, false]) {
    expect(check(target?.kind === "lima" ? target.text : "-", { strict })).toEqual([]);
  }
});

test("a line ends at CRLF, CR or LF, as Lima counts lines", () => {
  // The second line of the front matter is line 3 of the document, whatever ends a line.
  for (const lineBreak of ["\n", "\r", "\r\n"]) {
    const md = ["---", "title: ok", "when: 2024-13-99", "---", ""].join(lineBreak);
    const target = limaDocumentText("markdown", md);
    if (target?.kind !== "lima") throw new Error("expected Lima text");
    expect(target.text).toBe(["title: ok", "when: 2024-13-99", ""].join(lineBreak));
    const [finding] = check(target.text);
    expect([finding.code, finding.line + target.lineOffset]).toEqual(["INVALID_DATE", 3]);
  }
});

test("a byte order mark before the opening fence leaves the front matter to Lima", () => {
  const md = "\uFEFF---\ntitle: ok\nwhen: 2024-13-99\n---\n";
  expect(limaDocumentText("markdown", md)).toEqual({
    kind: "lima",
    text: "title: ok\nwhen: 2024-13-99\n",
    lineOffset: 1,
  });
});

test("front matter that opens and never closes has no Lima text, and its finding is at the opening fence", () => {
  // The decision of docs/front-matter-fences.md: such a document is
  // malformed, not one without front matter.
  const cases: [string, number][] = [["---", 1], ["---\n", 1], ["---\ntitle: x\n----\n--- #\n", 1], ["\uFEFF---\ntitle: x\n", 2]];
  for (const [md, column] of cases) {
    expect(limaDocumentText("markdown", md)).toEqual({
      kind: "malformed",
      lineOffset: 0,
      finding: {
        severity: "error",
        line: 1,
        column,
        length: 3,
        code: "frontmatter/unclosed",
        message: expect.stringMatching(/^Lima: the front matter that opens at line 1 has no closing fence\. Close the front matter with a line ---/),
      },
    });
  }
  // The range covers the three hyphens, after a byte order mark.
  const md = "\uFEFF---\ntitle: x\n";
  const target = limaDocumentText("mdx", md);
  if (target?.kind !== "malformed") throw new Error("expected a malformed front matter");
  expect(findingRanges([target.finding], target.lineOffset, (line) => md.split("\n")[line])).toEqual([
    { start: { line: 0, character: 1 }, end: { line: 0, character: 4 } },
  ]);
});
