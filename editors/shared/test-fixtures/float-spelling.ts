import { deepStrictEqual, ok } from "node:assert/strict";
import { checkText } from "../../../cli/src/check.ts";
import { parseCore, splitFrontMatter } from "../../../js/src/index.ts";
import type { RangeLike } from "../finding-range.js";

export const FLOAT_SPELLING_CODE = "lint/float-spelling";

const lima = [
  "version: 1.10",
  'flow: ["😀", .50, .5, 1.0000000000000001]',
  "mapping: {k: -2.50}",
  "items:",
  "  - 1.20e3",
  'quoted: "3.00"',
  '"4.00": key',
  "# 5.00",
  "literal: |",
  "  6.00",
  "expression: 1e03",
].join("\n") + "\n";
const quotedValue = {
  version: "1.10",
  flow: ["😀", ".50", 0.5, "1.0000000000000001"],
  mapping: { k: "-2.50" },
  items: ["1.20e3"],
  quoted: "3.00",
  "4.00": "key",
  literal: "6.00\n",
  expression: 1000,
};

interface FloatDocument {
  uri: string;
  languageId: string;
  text: string;
  quotedValue?: Record<string, unknown>;
  coreCode?: string;
}

export const floatDocuments: readonly FloatDocument[] = [
  { uri: "file:///numbers.lima", languageId: "lima", text: lima, quotedValue },
  {
    uri: "file:///numbers.md", languageId: "markdown", quotedValue,
    text: `\uFEFF---\n${lima}---\noutside: 7.00\n`.replaceAll("\n", "\r\n"),
  },
  {
    uri: "file:///duplicates.mdx", languageId: "mdx", coreCode: "DUPLICATE_KEY",
    text: "---\nversion: 9.00\nversion: 1.10\nafter: 2.50\n---\n",
    quotedValue: { version: "1.10", after: "2.50" },
  },
  {
    uri: "file:///broken.lima", languageId: "lima", coreCode: "INVALID_FLOW_SYNTAX",
    text: "version: 1.10\nbroken: [1, [2]]\n",
  },
  {
    uri: "file:///unclosed.mdx", languageId: "mdx", coreCode: "frontmatter/unclosed",
    text: "---\nversion: 1.10\n",
  },
];

export function cliFloatWarnings(document: FloatDocument, text = document.text) {
  // The CLI checks front matter. Give standalone Lima the same contents between fences.
  const standalone = document.languageId === "lima";
  const source = standalone ? `---\n${text}---\n` : text;
  const lines = text.split(/\r\n|\r|\n/);
  return checkText(source, undefined, standalone ? "lima" : "yaml").filter(({ ruleId }) => ruleId === FLOAT_SPELLING_CODE)
    .map(({ line, column, message, hint, ruleId, severity }) => {
      deepStrictEqual(severity, "warning");
      ok(column !== undefined && hint !== undefined);
      const row = line - (standalone ? 2 : 1);
      const character = [...lines[row]].slice(0, column - 1).join("").length;
      const spelling = message.split(" ", 1)[0];
      deepStrictEqual(lines[row].slice(character, character + spelling.length), spelling);
      return {
        code: ruleId, spelling, message: `${message}. ${hint}`,
        range: { start: { line: row, character }, end: { line: row, character: character + spelling.length } },
      };
    });
}

export function wholeDocument(text: string): RangeLike {
  const lines = text.split(/\r\n|\r|\n/);
  return {
    start: { line: 0, character: 0 },
    end: { line: lines.length - 1, character: lines.at(-1)!.length },
  };
}

export function assertQuotedFloats(
  document: FloatDocument,
  edits: readonly { range: RangeLike; newText: string }[],
): string {
  const lines = document.text.split(/(\r\n|\r|\n)/);
  for (const { range: { start, end }, newText } of edits.toReversed()) {
    deepStrictEqual(start.line, end.line);
    const index = start.line * 2;
    lines[index] = lines[index].slice(0, start.character) + newText + lines[index].slice(end.character);
  }
  const text = lines.join("");
  deepStrictEqual(cliFloatWarnings(document, text), []);
  if (document.quotedValue) {
    const split = splitFrontMatter(text);
    const lima = split.kind === "present" ? split.document : text;
    deepStrictEqual(JSON.parse(JSON.stringify(parseCore(lima, { strict: false }))), document.quotedValue);
  }
  return text;
}
