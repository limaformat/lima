import { deepStrictEqual } from "node:assert/strict";
import { inspectCore, LimaError, parse, splitFrontMatter } from "../../../js/src/index.ts";
import type { RangeLike } from "../finding-range.js";

interface Edit {
  range: RangeLike;
  newText: string;
}

const edit = (line: number, character: number, endLine: number, endCharacter: number, newText: string): Edit =>
  ({ range: { start: { line, character }, end: { line: endLine, character: endCharacter } }, newText });

// UTF-16 columns in the Markdown file. The astral character and CRLF distinguish them from code points and offsets.
// The first pair keeps the finding of its value inside its braces.
const yamlPage = [
  "\uFEFF---", "summary: >-", "  red  ", "  kite",
  'list: ["😀", a: 007, part: "two"]',
  "date: 2024-01-01 10:00:00 +0100", "---", "body: [k: v]",
].join("\r\n");

const yamlEdits = [
  { code: "UNSUPPORTED_YAML", title: "Use a literal block scalar", line: 1, character: 9, diagnosticEnd: 11,
    edits: [edit(1, 9, 1, 11, "|-"), edit(3, 2, 3, 2, "^^")] },
  { code: "INVALID_FLOW_SYNTAX", title: "Write the item as a flow mapping", line: 4, character: 13, diagnosticEnd: 14,
    edits: [edit(4, 13, 4, 13, "{"), edit(4, 19, 4, 19, "}")] },
  { code: "INVALID_FLOW_SYNTAX", title: "Write the item as a flow mapping", line: 4, character: 21, diagnosticEnd: 25,
    edits: [edit(4, 21, 4, 21, "{"), edit(4, 32, 4, 32, "}")] },
  { code: "INVALID_DATE", title: "Use the ISO date-time", line: 5, character: 6, diagnosticEnd: 31,
    edits: [edit(5, 6, 5, 31, "2024-01-01T10:00:00+01:00")] },
];

// A quoted value over several lines. Strict mode refuses the first with its own message and offers the same fix,
// which writes between the texts of the lines alone: a space, or \n for an empty line. A multiline mapping value
// takes a body and keeps the closing padding on its header. A sequence item takes quotes.
const quotedPage = [
  "---", 'title: "😀 one', '  two"  ', "text: 'one", "", "  it''s two'  ", "items:", '  - "one\\ttab', "", '    two"',
  "---", "body",
].join("\r\n");

const quotedEdits = [
  { code: "INVALID_QUOTE", title: "Write the value on one line", line: 1, character: 7, diagnosticEnd: 14,
    edits: [edit(1, 14, 2, 2, " ")] },
  { code: "INVALID_QUOTE", title: "Use a literal block scalar", line: 3, character: 6, diagnosticEnd: 10,
    edits: [edit(3, 6, 5, 14, "|-  \r\n  one\r\n  it's two")] },
  { code: "INVALID_QUOTE", title: "Write the value on one line", line: 7, character: 4, diagnosticEnd: 13,
    edits: [edit(7, 13, 9, 4, "\\n")] },
];

// A scalar of YAML that non-strict Core reads with YAML's value takes Lima's spelling, and a plain key of a mapping
// its quotes. The first key of a sequence item has its diagnostic and no action: its author chooses. A pair with a
// plain key has two diagnostics where it starts, and each of them its own action: the braces and the quotes.
const sharedPage = [
  "---", "draft: True", 'list: ["😀", +3, 0x10]', "long name: 1.", "steps:", "  - Step one: mix", "    Step two: bake",
  "m: {a b: NULL}", "pair: [c d: 1]", "---", "body",
].join("\r\n");

const sharedEdits = [
  { code: "UNSUPPORTED_YAML", title: "Use Lima's spelling", line: 1, character: 7, diagnosticEnd: 11,
    edits: [edit(1, 7, 1, 11, "true")] },
  { code: "UNSUPPORTED_YAML", title: "Use Lima's spelling", line: 2, character: 13, diagnosticEnd: 15,
    edits: [edit(2, 13, 2, 15, "3")] },
  { code: "UNSUPPORTED_YAML", title: "Use Lima's spelling", line: 2, character: 17, diagnosticEnd: 21,
    edits: [edit(2, 17, 2, 21, "16")] },
  { code: "UNSUPPORTED_YAML", title: "Quote the key", line: 3, character: 0, diagnosticEnd: 9,
    edits: [edit(3, 0, 3, 9, '"long name"')] },
  { code: "UNSUPPORTED_YAML", title: "Use Lima's spelling", line: 3, character: 11, diagnosticEnd: 13,
    edits: [edit(3, 11, 3, 13, "1.0")] },
  { code: "UNSUPPORTED_YAML", title: "Quote the key", line: 6, character: 4, diagnosticEnd: 12,
    edits: [edit(6, 4, 6, 12, '"Step two"')] },
  { code: "UNSUPPORTED_YAML", title: "Quote the key", line: 7, character: 4, diagnosticEnd: 7,
    edits: [edit(7, 4, 7, 7, '"a b"')] },
  { code: "UNSUPPORTED_YAML", title: "Use Lima's spelling", line: 7, character: 9, diagnosticEnd: 13,
    edits: [edit(7, 9, 7, 13, "null")] },
  { code: "INVALID_FLOW_SYNTAX", title: "Write the item as a flow mapping", line: 8, character: 7, diagnosticEnd: 10,
    edits: [edit(8, 7, 8, 7, "{"), edit(8, 13, 8, 13, "}")] },
  { code: "UNSUPPORTED_YAML", title: "Quote the key", line: 8, character: 7, diagnosticEnd: 10,
    edits: [edit(8, 7, 8, 10, '"c d"')] },
];

/** Pages with the actions of a request for the whole page in non-strict mode. Strict mode has the first of them. */
export const yamlPages = [{ page: yamlPage, edits: yamlEdits }, { page: quotedPage, edits: quotedEdits },
  { page: sharedPage, edits: sharedEdits }];

/** The document once a client has made the edits of one action. Each range is of the document before any of them. */
export function clientApplies(text: string, edits: readonly Edit[]): string {
  const starts = [0, ...Array.from(text.matchAll(/\r\n|\r|\n/g), ({ 0: lineBreak, index }) => index + lineBreak.length)];
  const offset = ({ line, character }: RangeLike["start"]) => starts[line] + character;
  let result = text;
  let from = text.length;
  for (const { range, newText } of edits.toReversed()) {
    const start = offset(range.start), end = offset(range.end);
    deepStrictEqual(start <= end && end <= from, true, "the edits of an action stand in the order of the text, none inside another");
    result = result.slice(0, start) + newText + result.slice(end);
    from = start;
  }
  return result;
}

const frontMatter = (text: string) => {
  const split = splitFrontMatter(text);
  return split.kind === "present" ? split.document : text;
};

// What a page reads as: the value of Core with the kind of each scalar and the order of its keys, and what References
// makes of it without a partial and with one.
function reading(text: string) {
  const lima = frontMatter(text);
  const { value, keys, scalars } = inspectCore(lima);
  const references = [undefined, { p: "supplied" }].map(partials => {
    try {
      return parse(lima, { strict: false, partials });
    } catch (error) {
      if (!(error instanceof LimaError)) throw error;
      return error.code;
    }
  });
  return { value, keys: keys.map(key => key.path), kinds: scalars.map(scalar => [scalar.path, scalar.kind]), references };
}

/**
 * An action keeps the reading of its page: `after` is the page with the edits of that action alone. The one action
 * that changes a value says so in its title, and makes of one float the string of its spelling.
 */
export function assertKeepsReading(before: string, after: string, title: string): void {
  if (title !== "Quote the value") return deepStrictEqual(reading(after), reading(before), title);
  const was = inspectCore(frontMatter(before)).scalars, is = inspectCore(frontMatter(after)).scalars;
  const quoted = is.findIndex((scalar, i) => scalar.spelling !== was[i].spelling);
  deepStrictEqual([was[quoted].kind, is[quoted].kind, is[quoted].spelling], ["float", "string", `"${was[quoted].spelling}"`], title);
  deepStrictEqual(is.toSpliced(quoted, 1).map(({ kind, spelling }) => [kind, spelling]),
    was.toSpliced(quoted, 1).map(({ kind, spelling }) => [kind, spelling]), title);
}

const page = (...lines: string[]) => ["---", ...lines, "---", "body"].join("\n");
const many = (spelling: string) => `ignored: [${Array<string>(100).fill(spelling).join(", ")}]`;
const BRACES = "Write the item as a flow mapping", KEY = "Quote the key", SPELLING = "Use Lima's spelling";

// The front matter of a page, and what a request for the whole page offers in strict mode and in non-strict mode: the
// title of each action and the front matter that the action alone leaves. One list is that of both modes.
type Offer = [title: string, ...frontMatter: string[]];
const documents: [frontMatter: string[], strict: Offer[], nonStrict?: Offer[]][] = [
  // Strict mode shows the pair, whose action is its braces. Non-strict mode shows the key and the value as well.
  [["x: [a b: True]"], [[BRACES, "x: [{a b: True}]"]],
    [[BRACES, "x: [{a b: True}]"], [KEY, 'x: ["a b": True]'], [SPELLING, "x: [a b: true]"]]],
  [["x: [a: 1.]"], [[BRACES, "x: [{a: 1.}]"]], [[BRACES, "x: [{a: 1.}]"], [SPELLING, "x: [a: 1.0]"]]],
  // The float rule withholds the spelling of a float that it flags, and offers its quotes: a change to a string.
  [["x: [a: +1.50]"], [["Quote the value", 'x: [a: "+1.50"]'], [BRACES, "x: [{a: +1.50}]"]]],
  // Only the member that the reader recovered is a pair. The other two items are strings.
  [["x: [a: , bare:, c: [v]]"], [[BRACES, "x: [{a: null} , bare:, c: [v]]"]]],
  // Strict mode has another error on this line than the pair: it stops at the bracket in the quotes, which closes
  // the collection for it. That error names no form, and so it has no action, whatever stands before the pair.
  [['x: [a: "]"]'], [], [[BRACES, 'x: [{a: "]"}]']]],
  [['x: [True, a: "]"]'], [], [[SPELLING, 'x: [true, a: "]"]'], [BRACES, 'x: [True, {a: "]"}]']]],
  [['x: [007, a: "]"]'], [], [[BRACES, 'x: [007, {a: "]"}]']]],
  // The text of a reference to a list with a missing partial is not known, so the boolean keeps its spelling. A null
  // inserts nothing, however it is spelled.
  [["v: [True, $(p)]", "show: got ${v}"], []],
  [["v: [Null, $(p)]", "show: got ${v}"], [[SPELLING, "v: [null, $(p)]", "show: got ${v}"]]],
  // A reference that is a whole value copies the boolean. One inside a text inserts its spelling, also through the copy.
  [["flag: True", "copy: ${flag}"], [[SPELLING, "flag: true", "copy: ${flag}"]]],
  [["flag: True", "copy: ${flag}", "says: is ${copy}"], []],
  // A number keeps its digits and its sign on a zero.
  [["x: [+0.0000001, 1000000000000000000000., -0.]"], [[SPELLING, "x: [0.0000001, 1000000000000000000000., -0.]"]], [
    [SPELLING, "x: [0.0000001, 1000000000000000000000., -0.]"], [SPELLING, "x: [+0.0000001, 1000000000000000000000.0, -0.]"],
    [SPELLING, "x: [+0.0000001, 1000000000000000000000., -0.0]"]]],
  // A spelling that stays a string has no action: its author decides. It is the first error of strict mode, which
  // shows no other, so the action of the flag comes once the errors before it are gone. Non-strict mode has it at once.
  [[many("007"), "flag: True"], [], [[SPELLING, many("007"), "flag: true"]]],
  [[many("0x20000000000000"), "flag: True"], [], [[SPELLING, many("0x20000000000000"), "flag: true"]]],
  [[many('"007"'), "flag: True"], [[SPELLING, many('"007"'), "flag: true"]]],
  // On one line the quote would hold another reference, whatever the value is today. In the first document the plus
  // of the number stands in the text of k, and its edit is no action either.
  [["n: +3", 'x: "\\u0024{x}+"', 'k: "$\\', "  {x}${n}\""], []],
  [['x: "\\u0024{x}$"', 'k: "$\\', "  $$(p) | $\\", "  {x}$\\", '  $(p)"'], []],
];

/** The documents that the design of the fixer is held to, each with the actions of a request for the whole page. */
export const acceptancePages = documents.map(([lines, strict, nonStrict = strict]) => {
  const offers = (offers: Offer[]) => offers.map(([title, ...lines]) => [title, page(...lines)]);
  return { page: page(...lines), strict: offers(strict), nonStrict: offers(nonStrict) };
});

/** The actions of a request by title, each with the page that its edits alone leave, which reads as the page did. */
export function offered(page: string, actions: readonly { title: string; edits: readonly Edit[] }[]): string[][] {
  return actions.map(({ title, edits }) => {
    const after = clientApplies(page, edits);
    assertKeepsReading(page, after, title);
    return [title, after];
  });
}
