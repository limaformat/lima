import { expect, test } from "bun:test";
import { yamlSyntaxCases } from "../../fixtures/yaml-syntax/cases.ts";
import { check } from "./diagnostics.js";
import { limaDocumentText } from "./document-text.js";
import { frontMatterPage } from "./test-fixtures/readers.js";

test.each(yamlSyntaxCases)("YAML syntax diagnostics for %s", (_name, text, rejected) => {
  for (const configuredReader of ["yaml", "lima"] as const) {
    const target = limaDocumentText("markdown", frontMatterPage(text + "\n"), "file:///page.md", { configuredReader, strict: true });
    if (target?.kind !== "lima") throw new Error("expected front matter");
    const errors = check(target).filter(({ code }) => code === "yaml/syntax");
    expect(errors.length > 0).toBe(configuredReader === "yaml" && rejected);
    for (const { severity } of errors) expect(severity).toBe("error");
  }
});

test("closed skill front matter uses the YAML parser under the Lima setting", () => {
  const settings = { configuredReader: "lima", strict: true } as const;
  const skill = "file:///demo/SKILL.md";
  const text = "title: \"unclosed";
  const closed = limaDocumentText("markdown", frontMatterPage(text + "\n"), skill, settings);
  if (closed?.kind !== "lima") throw new Error("expected front matter");
  expect(check(closed).map(({ code, severity }) => [code, severity])).toEqual([
    ["INVALID_QUOTE", "warning"], ["yaml/syntax", "error"],
  ]);
  expect(limaDocumentText("markdown", `---\n${text}`, skill, settings)).toMatchObject({
    kind: "malformed", finding: { code: "frontmatter/unclosed", severity: "error" },
  });
});
