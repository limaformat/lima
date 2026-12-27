import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { loadSuite } from "../../corpus/runner/src/lima-2/suite.ts";
import { outline } from "../../js/src/index.ts";
import { limaDocumentText } from "./document-text.js";
import {
  SemanticTokenCache,
  documentSemanticTokens,
  outlineTokens,
  type SemanticToken,
} from "./semantic-tokens.js";
import { standaloneLima } from "./test-fixtures/readers.js";

const CORPUS = resolve(__dirname, "../..", "corpus");

const cases = loadSuite(CORPUS).cases;

const key = (token: SemanticToken) => `${token.line}:${token.character}:${token.length}:${token.type}`;

test("every key, comment and reference span of outline() is a token, and none overlaps", () => {
  expect(cases.length).toBeGreaterThan(500);
  let spans = 0;
  for (const { id, input } of cases) {
    if (typeof input !== "string") continue;
    const limaOutline = outline(input);
    const tokens = outlineTokens(limaOutline);
    // outline() counts from the input without its byte order mark
    const source = input.replace(/^\uFEFF/, "");
    const lines = source.split(/\r\n|\r|\n/);
    const expected = [
      ...limaOutline.keys.map(({ span }) => ({ span, type: "property" as const })),
      ...limaOutline.references.map(({ span, kind }) => ({ span, type: kind === "escape" ? "operator" as const : "variable" as const })),
      ...limaOutline.comments.map((span) => ({ span, type: "comment" as const })),
    ];
    spans += expected.length;
    expect(tokens.length, id).toBe(expected.length);
    const found = new Set(tokens.map(key));
    for (const { span, type } of expected) {
      const token: SemanticToken = {
        line: span.start.line - 1,
        character: span.start.column - 1,
        length: span.end.offset - span.start.offset,
        type,
      };
      expect(found.has(key(token)), `${id}: ${type} at ${JSON.stringify(span.start)}`).toBe(true);
      // the token covers the span's text on its line
      expect(
        lines[token.line].slice(token.character, token.character + token.length),
        id,
      ).toBe(source.slice(span.start.offset, span.end.offset));
    }
    for (let index = 1; index < tokens.length; index++) {
      const [previous, next] = [tokens[index - 1], tokens[index]];
      const ordered =
        previous.line < next.line ||
        (previous.line === next.line && previous.character + previous.length <= next.character);
      expect(ordered, `${id}: ${key(previous)} before ${key(next)}`).toBe(true);
    }
  }
  expect(spans).toBeGreaterThan(1000);
});

test("tokens of a key and a comment, in UTF-16 code units", () => {
  expect(documentSemanticTokens(standaloneLima("größe: 1 # 😀 note\n𝒳: 2\n", true))).toEqual([
    { line: 0, character: 0, length: 5, type: "property" },
    { line: 0, character: 9, length: 9, type: "comment" },
    { line: 1, character: 0, length: 2, type: "property" },
  ]);
  // §5.1: a comment after the separator leaves the key bare; its block follows
  expect(documentSemanticTokens(standaloneLima("author: # who\n  name: Alice\nlink: x#top\n", true))).toEqual([
    { line: 0, character: 0, length: 6, type: "property" },
    { line: 0, character: 8, length: 5, type: "comment" },
    { line: 1, character: 2, length: 4, type: "property" },
    { line: 2, character: 0, length: 4, type: "property" },
  ]);
  // a # line inside a block scalar is content, not a comment
  expect(documentSemanticTokens(standaloneLima("body: |\n  # text\n# note\n", true))).toEqual([
    { line: 0, character: 0, length: 4, type: "property" },
    { line: 2, character: 0, length: 6, type: "comment" },
  ]);
});

test("front matter tokens count from the start of the Markdown document", () => {
  const markdown = "---\r\ntitle: Hello # greeting\r\n---\r\n# Heading\r\n";
  const settings = { configuredReader: "yaml", strict: true } as const;
  expect(documentSemanticTokens(limaDocumentText("markdown", markdown, undefined, settings))).toEqual([
    { line: 1, character: 0, length: 5, type: "property" },
    { line: 1, character: 13, length: 10, type: "comment" },
  ]);
  expect(documentSemanticTokens(limaDocumentText("mdx", "# no front matter\n", undefined, settings))).toEqual([]);
  expect(documentSemanticTokens(limaDocumentText("plaintext", "title: Hello\n", undefined, settings))).toEqual([]);
});

test("a leading byte order mark belongs to the first key but shifts its token and comment", () => {
  expect(documentSemanticTokens(standaloneLima("\uFEFFa: 1 # c\nb: 2\n", true))).toEqual([
    { line: 0, character: 1, length: 1, type: "property" },
    { line: 0, character: 6, length: 3, type: "comment" },
    { line: 1, character: 0, length: 1, type: "property" },
  ]);
});

test("a document over a resource limit has no tokens", () => {
  const keys = Array.from({ length: 129 }, (_, index) => `k${index}: v`).join("\n");
  expect(documentSemanticTokens(standaloneLima(keys, true))).toEqual([]);
});

test("the cache reads a document once per version", () => {
  const cache = new SemanticTokenCache();
  let reads = 0;
  const select = () => {
    reads++;
    return standaloneLima(reads === 1 ? "a: 1\n" : "a: 1\nb: 2\n", true);
  };
  expect(cache.tokens("file:///a.lima", 1, select)).toHaveLength(1);
  expect(cache.tokens("file:///a.lima", 1, select)).toHaveLength(1);
  expect(reads).toBe(1);
  expect(cache.tokens("file:///a.lima", 2, select)).toHaveLength(2);
  expect(reads).toBe(2);
  cache.delete("file:///a.lima");
  cache.tokens("file:///a.lima", 2, select);
  expect(reads).toBe(3);
});
