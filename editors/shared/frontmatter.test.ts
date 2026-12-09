/** Tests shared Markdown / MDX frontmatter extraction. */

import { expect, test } from "bun:test";
import { check } from "./diagnostics.js";
import { limaDocumentText } from "./document-text.js";
import { extractFrontmatter } from "./frontmatter.js";

test("extractFrontmatter pulls the leading --- block", () => {
  const md = "---\ntitle: Hi\ndraft: true\n---\n\n# Body\n";
  const fm = extractFrontmatter(md);
  expect(fm).not.toBeNull();
  expect(fm!.text).toBe("title: Hi\ndraft: true\n");
  expect(fm!.startLine).toBe(1);
});

test("extractFrontmatter returns null without a leading fence", () => {
  expect(extractFrontmatter("# Just a heading\n\n---\n")).toBeNull();
  expect(extractFrontmatter("\n---\ntitle: x\n---\n")).toBeNull();
});

test("a frontmatter error is found in the extracted text, with the right line", () => {
  const md = "---\ntitle: ok\nwhen: 2024-13-99\n---\n# body\n";
  const fm = extractFrontmatter(md);
  const f = check(fm!.text);
  expect(f.some((d) => d.severity === "error")).toBe(true);
  // "when:" is line 2 within the body; integrations add fm.startLine (1)
  // to land it on document line 3.
  expect(f[0].line).toBe(2);
});

test("adjacent fences hold empty front matter, and a later --- is Markdown's", () => {
  const md = "---\n---\nBody text\n---\n";
  expect(extractFrontmatter(md)).toEqual({ text: "", startLine: 1 });
  for (const strict of [true, false]) {
    expect(check(limaDocumentText("markdown", md)!.text, { strict })).toEqual([]);
  }
  expect(extractFrontmatter("---\n---")).toEqual({ text: "", startLine: 1 });
  expect(extractFrontmatter("--- \t\r\n---\t\r\n# Body\r\n")).toEqual({ text: "", startLine: 1 });
});

test("a line ends at CRLF, CR or LF, as Lima counts lines", () => {
  expect(extractFrontmatter("---\rtitle: ok\r---\r")).toEqual({ text: "title: ok\r", startLine: 1 });
  expect(extractFrontmatter("---\r\ntitle: ok\r\n---\r\nbody")).toEqual({
    text: "title: ok\r\n",
    startLine: 1,
  });
  // The second line of the body is line 3 of the document, whatever ends a line.
  for (const lineBreak of ["\n", "\r", "\r\n"]) {
    const md = ["---", "title: ok", "when: 2024-13-99", "---", ""].join(lineBreak);
    const [finding] = check(extractFrontmatter(md)!.text);
    expect([finding.code, finding.line]).toEqual(["INVALID_DATE", 2]);
  }
});

test("a fence is three dashes and padding alone, and the opening one needs a closing one", () => {
  for (const md of ["---", "---\n", "---\ntitle: x\n", "---\ntitle: x\n----\n", "---\ntitle: x\n--- #\n", "----\n---\n", "\uFEFF---\n---\n"]) {
    expect(extractFrontmatter(md), JSON.stringify(md)).toBeNull();
  }
  expect(extractFrontmatter("---\ntitle: x\n---")).toEqual({ text: "title: x\n", startLine: 1 });
});
