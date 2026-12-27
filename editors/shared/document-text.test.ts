/**
 * Tests the Lima text an editor checks: a `.lima` document, or the front
 * matter of a Markdown / MDX document. The corpus of the front matter fences
 * companion tests the splitting itself.
 */

import { expect, test } from "bun:test";
import { check } from "./diagnostics.js";
import { limaDocumentText } from "./document-text.js";
import { findingRanges } from "./finding-range.js";
import { quickFixes } from "./quick-fixes.js";
import { ReferenceResolver } from "./references.js";
import { documentSemanticTokens } from "./semantic-tokens.js";

const yaml = { configuredReader: "yaml", strict: true } as const;

// Typecheck these calls without running them.
if (false) {
  const point = { line: 0, character: 0 };
  const document = { uri: "file:///page.md", languageId: "markdown", version: 1 };
  // @ts-expect-error Document selection needs explicit settings.
  limaDocumentText("markdown", "", document.uri);
  // @ts-expect-error The reader setting is required.
  limaDocumentText("markdown", "", document.uri, { strict: true });
  // @ts-expect-error The strict setting is required.
  limaDocumentText("markdown", "", document.uri, { configuredReader: "yaml" });
  // @ts-expect-error A diagnostic check needs the effective reader.
  check({ text: "", strict: true });
  // @ts-expect-error A diagnostic check needs effective strictness.
  check({ text: "", reader: "lima" });
  // @ts-expect-error A quick fix needs the selected document.
  quickFixes(undefined, { start: point, end: point }, () => "");
  // @ts-expect-error Reference navigation needs the selected document.
  new ReferenceResolver().referenceAt(document, point);
  // @ts-expect-error Semantic tokens need the selected document.
  documentSemanticTokens();
}

test("the front matter of a Markdown document is its Lima text, from document line 2", () => {
  const md = "---\ntitle: Hi\ndraft: true\n---\n\n# Body\n";
  expect(limaDocumentText("markdown", md, undefined, yaml)).toEqual({
    kind: "lima",
    text: "title: Hi\ndraft: true\n",
    lineOffset: 1,
    reader: "yaml",
    strict: false,
  });
  expect(limaDocumentText("lima", md, undefined, yaml)).toEqual({ kind: "lima", text: md, lineOffset: 0, reader: "lima", strict: true });
  expect(limaDocumentText("plaintext", md, undefined, yaml)).toBeNull();
});

test("a Markdown document without front matter has no Lima text", () => {
  expect(limaDocumentText("markdown", "# Just a heading\n\n---\n", undefined, yaml)).toBeNull();
  expect(limaDocumentText("mdx", "\n---\ntitle: x\n---\n", undefined, yaml)).toBeNull();
  expect(limaDocumentText("markdown", "---lima\ntitle: x\n---\n", undefined, yaml)).toBeNull();
});

test.each([
  [undefined, "lima"],
  ["page.md", "lima"],
  ["file://SKILL.md", "lima"],
  ["file://server.1/share/notes.md", "lima"],
  ["file://server.1/share/SKILL.md", "yaml"],
  ["file://srv.2024/share/SKILL.md", "yaml"],
  ["file://srv.2024/share/notes.md", "lima"],
  ["file:///dir/100%.md", "lima"],
  ["file:///dir/SKILL.md%", "lima"],
  ["file:///dir/SKILL.md%FF", "lima"],
  ["myfs://workspace:main/SKILL.md", "yaml"],
  ["untitled:Untitled-1", "lima"],
  ["untitled:SKILL.md", "yaml"],
  [String.raw`untitled:C:\work\SKILL.md`, "lima"],
  ["vscode-vfs://workspace/dir/SKILL.md", "yaml"],
  ["vscode-remote://ssh-remote+host/dir/SKILL.md", "yaml"],
  ["file:///c%3A/dir/SKILL.md", "yaml"],
  [String.raw`file:///C:\dir\SKILL.md`, "lima"],
  [String.raw`file:///skills/x/a\SKILL.md`, "lima"],
  ["file:///skills/x/a%5CSKILL.md", "lima"],
  ["file://wsl%24/distribution/dir/SKILL.md", "yaml"],
  ["file:///dir/SKILL.md?view=1#heading", "yaml"],
  ["file:///dir/page.md?file=SKILL.md#SKILL.md", "lima"],
  ["file:///dir/notes.md#/SKILL.md", "lima"],
  ["file:///dir/%53kIlL.md", "yaml"],
  ["file:///dir/a%2FSKILL.md", "lima"],
  ["file:///dir/SKILL.mdx", "lima"],
  ["file:///dir/ſkill.md", "lima"],
] as const)("the Markdown URI %s selects the %s reader when configured for Lima", (uri, reader) => {
  const page = "---\ntitle: Hi\n---\n";
  expect(limaDocumentText("markdown", page, uri, { configuredReader: "lima", strict: true }))
    .toMatchObject({ reader, strict: reader === "lima" });
  expect(limaDocumentText("markdown", page, uri, yaml)).toMatchObject({ reader: "yaml", strict: false });
});

test("the strict setting applies when the selected reader is Lima", () => {
  const text = "title: Hi\n";
  const page = "---\ntitle: Hi\n---\n";
  expect(limaDocumentText("lima", text, undefined, { configuredReader: "lima", strict: false }))
    .toMatchObject({ reader: "lima", strict: false });
  expect(limaDocumentText("mdx", page, undefined, { configuredReader: "lima", strict: true }))
    .toMatchObject({ reader: "lima", strict: true });
  expect(limaDocumentText("mdx", page, undefined, { configuredReader: "lima", strict: false }))
    .toMatchObject({ reader: "lima", strict: false });
});

test("a diagnostic in the front matter has the right line", () => {
  const md = "---\ntitle: ok\nwhen: 2024-13-99\n---\n# body\n";
  const target = limaDocumentText("markdown", md, undefined, yaml);
  if (target?.kind !== "lima") throw new Error("expected Lima text");
  const f = check(target);
  expect(f).toMatchObject([{ code: "INVALID_DATE", severity: "warning" }]);
  // "when:" is line 2 of the front matter; the editors add the line offset
  // (1) to land it on document line 3.
  expect(f[0].line).toBe(2);
  expect(target.lineOffset).toBe(1);
});

test("adjacent fences hold empty front matter, and a later --- is Markdown's", () => {
  const md = "---\n---\nBody text\n---\n";
  for (const strict of [true, false]) {
    const target = limaDocumentText("markdown", md, undefined, { ...yaml, strict });
    expect(target).toEqual({ kind: "lima", text: "", lineOffset: 1, reader: "yaml", strict: false });
    if (target?.kind !== "lima") throw new Error("expected front matter");
    expect(check(target)).toEqual([]);
  }
});

test("a line ends at CRLF, CR or LF, as Lima counts lines", () => {
  // The second line of the front matter is line 3 of the document, whatever ends a line.
  for (const lineBreak of ["\n", "\r", "\r\n"]) {
    const md = ["---", "title: ok", "when: 2024-13-99", "---", ""].join(lineBreak);
    const target = limaDocumentText("markdown", md, undefined, yaml);
    if (target?.kind !== "lima") throw new Error("expected Lima text");
    expect(target.text).toBe(["title: ok", "when: 2024-13-99", ""].join(lineBreak));
    const [finding] = check(target);
    expect([finding.code, finding.line + target.lineOffset]).toEqual(["INVALID_DATE", 3]);
  }
});

test("a byte order mark before the opening fence leaves the front matter to Lima", () => {
  const md = "\uFEFF---\ntitle: ok\nwhen: 2024-13-99\n---\n";
  expect(limaDocumentText("markdown", md, undefined, yaml)).toEqual({
    kind: "lima",
    text: "title: ok\nwhen: 2024-13-99\n",
    lineOffset: 1,
    reader: "yaml",
    strict: false,
  });
});

test("front matter that opens and never closes has no Lima text, and its finding is at the opening fence", () => {
  // The decision of docs/front-matter-fences.md: such a document is
  // malformed, not one without front matter.
  const cases: [string, number][] = [["---", 1], ["---\n", 1], ["---\ntitle: x\n----\n--- #\n", 1], ["\uFEFF---\ntitle: x\n", 2]];
  for (const [md, column] of cases) {
    expect(limaDocumentText("markdown", md, undefined, yaml)).toEqual({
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
  const target = limaDocumentText("mdx", md, undefined, yaml);
  if (target?.kind !== "malformed") throw new Error("expected a malformed front matter");
  expect(findingRanges([target.finding], target.lineOffset, (line) => md.split("\n")[line])).toEqual([
    { start: { line: 0, character: 1 }, end: { line: 0, character: 4 } },
  ]);
});
