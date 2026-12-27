import { expect, spyOn, test } from "bun:test";
import * as lima from "../../js/src/index.ts";
import { limaDocumentText } from "./document-text.js";
import { ReferenceResolver, type PositionLike } from "./references.js";
import { frontMatterPage, standaloneLima } from "./test-fixtures/readers.js";

function referenceAtPosition(text: string, position: PositionLike, strict: boolean) {
  const document = { uri: "file:///test.lima", languageId: "lima", version: 1 };
  return new ReferenceResolver().referenceAt(document, position, standaloneLima(text, strict));
}

const DOCUMENT = [
  "title: Hello",
  "site:",
  "  default:",
  "    claim: Software, Tools, AI",
  "summary: ${title} / ${site.default.claim}",
  "missing: ${nonexistent}",
  "quoted: \"${title}\" # ${title}",
  "emoji: 😀 ${title}",
  "",
].join("\n");

test("finds and resolves an active document reference", () => {
  const reference = referenceAtPosition(DOCUMENT, { line: 4, character: 12 }, true);
  expect(reference).toMatchObject({
    kind: "document",
    path: "title",
    token: "${title}",
    range: {
      start: { line: 4, character: 9 },
      end: { line: 4, character: 17 },
    },
    definition: {
      start: { line: 0, character: 0 },
      end: { line: 0, character: 0 },
    },
  });
  expect(reference?.hover).toContain("defined on line 1");
});

test("resolves a dotted document path to its nested value line", () => {
  const reference = referenceAtPosition(DOCUMENT, { line: 4, character: 25 }, true);
  expect(reference).toMatchObject({
    kind: "document",
    path: "site.default.claim",
    definition: {
      start: { line: 3, character: 0 },
      end: { line: 3, character: 0 },
    },
  });
});

test("locates a reference at its real position inside a nested block mapping", () => {
  const text = [
    "title: Hello",
    "site:",
    "  default:",
    "    claim: ${title}",
    "",
  ].join("\n");

  expect(referenceAtPosition(text, { line: 0, character: 7 }, true)).toBeNull();
  expect(
    referenceAtPosition(text, { line: 3, character: 14 }, true),
  ).toMatchObject({
    path: "title",
    range: {
      start: { line: 3, character: 11 },
      end: { line: 3, character: 19 },
    },
    definition: {
      start: { line: 0, character: 0 },
      end: { line: 0, character: 0 },
    },
  });
});

test("describes an unresolved document reference without a definition", () => {
  const reference = referenceAtPosition(DOCUMENT, { line: 5, character: 12 }, true);
  expect(reference).toMatchObject({
    kind: "document",
    path: "nonexistent",
  });
  expect(reference?.definition).toBeUndefined();
  expect(reference?.hover).toContain("No matching resolvable document path");
});

test("explains partial references but never gives them a definition", () => {
  const reference = referenceAtPosition("author: $(people/alice.name)\n", {
    line: 0,
    character: 14,
  }, true);
  expect(reference).toMatchObject({
    kind: "partial",
    path: "people/alice.name",
  });
  expect(reference?.definition).toBeUndefined();
  expect(reference?.hover).toContain("supplied by the caller");
});

test("does not confidently resolve a document path when any partial is present", () => {
  const text = "big: $(giant)\nsafe: value\nprobe: ${safe}\n";
  const reference = referenceAtPosition(text, { line: 2, character: 10 }, true);
  expect(reference?.path).toBe("safe");
  expect(reference?.definition).toBeUndefined();
  expect(reference?.hover).toContain("partial values supplied by the caller");
});

test("explains when a document reference target chains through a partial", () => {
  const text = "source: $(giant)\nprobe: ${source}\nmissing: ${nowhere}\n";
  const reference = referenceAtPosition(text, { line: 1, character: 10 }, true);
  expect(reference?.path).toBe("source");
  expect(reference?.definition).toBeUndefined();
  expect(reference?.hover).toContain("partial values supplied by the caller");

  const missing = referenceAtPosition(text, { line: 2, character: 12 }, true);
  expect(missing?.path).toBe("nowhere");
  expect(missing?.hover).toContain("No matching resolvable document path");
});

test("navigates a quoted reference and ignores the comment beside it", () => {
  expect(referenceAtPosition(DOCUMENT, { line: 6, character: 10 }, true)?.kind).toBe("document");
  expect(referenceAtPosition(DOCUMENT, { line: 6, character: 24 }, true)).toBeNull();
});

test("uses the token's UTF-16 editor position after an emoji", () => {
  const reference = referenceAtPosition(DOCUMENT, { line: 7, character: 12 }, true);
  expect(reference?.range).toEqual({
    start: { line: 7, character: 10 },
    end: { line: 7, character: 18 },
  });
});

test("finds a later token without rescanning each earlier UTF-16 prefix", () => {
  const text = "title: first\nsecond: next\nrefs: 😀 ${title} / ${second}\n";
  const reference = referenceAtPosition(text, { line: 2, character: 23 }, true);
  expect(reference).toMatchObject({
    path: "second",
    range: {
      start: { line: 2, character: 20 },
      end: { line: 2, character: 29 },
    },
    definition: {
      start: { line: 1, character: 0 },
      end: { line: 1, character: 0 },
    },
  });
});

test("offsets token and definition lines for an extracted frontmatter body", () => {
  const body = "title: Hello\nsummary: ${title}\n";
  const document = { uri: "file:///test.md", languageId: "markdown", version: 1 };
  const target = limaDocumentText(document.languageId, frontMatterPage(body), document.uri, { configuredReader: "yaml", strict: true });
  const reference = new ReferenceResolver().referenceAt(document, { line: 2, character: 12 }, target);
  expect(reference).toMatchObject({
    range: {
      start: { line: 2, character: 9 },
      end: { line: 2, character: 17 },
    },
    definition: {
      start: { line: 1, character: 0 },
      end: { line: 1, character: 0 },
    },
  });
});

test("uses the configured strict mode when duplicate keys invalidate a document", () => {
  const text = "title: first\ntitle: second\nref: ${title}\n";

  const strictReference = referenceAtPosition(text, {
    line: 2,
    character: 8,
  }, true);
  expect(strictReference?.definition).toBeUndefined();
  expect(strictReference?.hover).toContain("configured strict mode");
  expect(
    referenceAtPosition(
      text,
      { line: 2, character: 8 },
      false,
    )?.definition,
  ).toEqual({
    start: { line: 1, character: 0 },
    end: { line: 1, character: 0 },
  });
});

test("a pure alias leads to the copied value's definition and type", () => {
  const text = "value: true\nalias: ${value}\nref: ${alias}";
  const reference = referenceAtPosition(text, { line: 2, character: 9 }, true);
  expect(reference?.hover).toContain("(boolean), defined on line 1");
  expect(reference?.definition?.start.line).toBe(0);
});

test("matches the real resolver for a two-alias path", () => {
  const text = [
    "c:",
    "  x: 5",
    "b: ${c}",
    "a: ${b}",
    "ref: ${a.x}",
    "",
  ].join("\n");

  expect(lima.parse(text).ref).toBe(5);
  expect(
    referenceAtPosition(text, { line: 4, character: 9 }, true)?.definition,
  ).toEqual({
    start: { line: 1, character: 0 },
    end: { line: 1, character: 0 },
  });
});

test("matches the real resolver's unresolved result past the edge limit", () => {
  const text = [
    "d:",
    "  x: 5",
    "i: ${d}", "h: ${i}", "g: ${h}", "f: ${g}", "e: ${f}",
    "c: ${e}",
    "b: ${c}",
    "a: ${b}",
    "ref: ${a.x}",
    "",
  ].join("\n");

  expect(lima.parse(text, { strict: false }).ref).toBe("${a.x}");
  const reference = referenceAtPosition(text, { line: 10, character: 9 }, true);
  expect(reference?.definition).toBeUndefined();
  expect(reference?.hover).toContain("No matching resolvable document path");
});

test("does not resolve a safe path when resolution exceeds a document limit elsewhere", () => {
  const text = [
    "safe: value",
    "probe: ${safe}",
    "middle: ${base}",
    "base:",
    "  n0:",
    "    n1:",
    "      n2:",
    "        n3:",
    "          v: x",
    "outer:",
    "  n0:",
    "    n1:",
    "      n2:",
    "        n3:",
    "          n4:",
    "            n5:",
    "              n6:",
    "                n7:",
    "                  n8:",
    "                    n9:",
    "                      n10:",
    "                        v: ${middle}",
    "",
  ].join("\n");

  try {
    lima.parse(text);
    throw new Error("expected the document to exceed a resource limit");
  } catch (error) {
    expect(error).toBeInstanceOf(lima.LimaError);
    expect((error as lima.LimaError).code).toBe("RESOURCE_LIMIT");
  }
  const reference = referenceAtPosition(text, { line: 1, character: 10 }, true);
  expect(reference?.path).toBe("safe");
  expect(reference?.definition).toBeUndefined();
  expect(reference?.hover).toContain("No matching resolvable document path");
});

test("locates a reference in an earlier shadowed duplicate value", () => {
  const text = [
    "title: destination",
    "shadow: ${title}",
    "shadow: replacement",
    "",
  ].join("\n");

  const strictReference = referenceAtPosition(text, {
    line: 1,
    character: 12,
  }, true);
  expect(strictReference?.definition).toBeUndefined();
  expect(strictReference?.hover).toContain("configured strict mode");

  const reference = referenceAtPosition(
    text,
    { line: 1, character: 12 },
    false,
  );
  expect(reference).toMatchObject({
    path: "title",
    range: {
      start: { line: 1, character: 8 },
      end: { line: 1, character: 16 },
    },
    definition: {
      start: { line: 0, character: 0 },
      end: { line: 0, character: 0 },
    },
  });
});

test("the document cache reuses the outline for the same version and strictness", () => {
  const resolver = new ReferenceResolver();
  const document = { uri: "file:///cache.md", languageId: "markdown", version: 1 };
  const text = "title: first\nref: ${title}\n";
  const page = frontMatterPage(text);
  const yaml = limaDocumentText(document.languageId, page, document.uri, { configuredReader: "yaml", strict: true });
  const nonStrictLima = limaDocumentText(document.languageId, page, document.uri, { configuredReader: "lima", strict: false });
  const position = { line: 2, character: 8 };
  const outline = spyOn(lima, "outline");
  try {
    const reference = resolver.referenceAt(document, position, yaml);
    expect(reference?.definition?.start).toEqual({ line: 1, character: 0 });
    expect(resolver.referenceAt(document, position, yaml)).toEqual(reference);
    expect(outline.mock.calls).toEqual([[text]]);

    expect(resolver.referenceAt(document, position, nonStrictLima)).toEqual(reference);
    expect(outline.mock.calls).toEqual([[text]]);
  } finally {
    outline.mockRestore();
  }
});

test("the document cache invalidates on version and strictness", () => {
  const resolver = new ReferenceResolver();
  let text = "title: first\nref: ${title}\n";
  const document = {
    uri: "file:///cache.lima",
    languageId: "lima",
    version: 1,
  };

  expect(
    resolver.referenceAt(document, { line: 1, character: 8 }, standaloneLima(text, true))?.definition,
  ).toEqual({
    start: { line: 0, character: 0 },
    end: { line: 0, character: 0 },
  });

  text = "other: value\ntitle: second\nref: ${title}\n";
  document.version = 2;
  expect(
    resolver.referenceAt(document, { line: 2, character: 8 }, standaloneLima(text, true))?.definition,
  ).toEqual({
    start: { line: 1, character: 0 },
    end: { line: 1, character: 0 },
  });

  text = "title: first\ntitle: second\nref: ${title}\n";
  document.version = 3;
  expect(
    resolver.referenceAt(document, { line: 2, character: 8 }, standaloneLima(text, true))?.definition,
  ).toBeUndefined();
  expect(
    resolver.referenceAt(document, { line: 2, character: 8 }, standaloneLima(text, false))?.definition,
  ).toEqual({
    start: { line: 1, character: 0 },
    end: { line: 1, character: 0 },
  });
});

test("hover shows the value kind after clipping or stripping a single reference", () => {
  const text = [
    "count: 2", "clip: |", "  ${count}", "strip: |-", "  ${count}",
    "a: ${clip}", "b: ${strip}",
  ].join("\n");
  expect(referenceAtPosition(text, { line: 5, character: 5 }, true)?.hover).toContain("Target `clip` (string)");
  expect(referenceAtPosition(text, { line: 6, character: 5 }, true)?.hover).toContain("Target `strip` (integer)");
});

test("escape hover covers both dollars and leaves the following braces literal", () => {
  const text = "body: |\n  echo $${home}";
  for (const character of [7, 8]) {
    const ref = referenceAtPosition(text, { line: 1, character }, true);
    expect(ref?.kind).toBe("escape");
    expect(ref?.hover).toContain("one literal dollar");
    expect(ref?.definition).toBeUndefined();
  }
  expect(referenceAtPosition(text, { line: 1, character: 9 }, true)).toBeNull();
});
