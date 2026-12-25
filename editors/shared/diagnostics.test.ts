/** Tests the shared diagnostic layer against the real Lima parser. */

import { expect, spyOn, test } from "bun:test";
import * as core from "../../js/src/inspect.ts";
import * as api from "../../js/src/api.ts";
import { DOCUMENT_BYTES, STRING_LENGTH } from "../../js/src/limits.ts";
import * as referencesReading from "../../js/tooling/references-reading.ts";
import * as textEdits from "../../js/tooling/text-edits.ts";
import { FixVerification, MAX_FIX_READS } from "../../js/tooling/yaml-fixes.ts";
import { quickFixes } from "./quick-fixes.js";
import { check } from "./diagnostics.js";
import { wholeDocument } from "./test-fixtures/float-spelling.js";
import { acceptancePages, clientApplies, offered } from "./test-fixtures/yaml-fixes.js";

test("a clean document produces no findings", () => {
  expect(check("title: Hello\ntags: [a, b]\n")).toEqual([]);
});

test("invalid flow syntax is an error with a position", () => {
  const f = check("tags: [1, [2]]\n"); // nested flow sequence — invalid in Core
  expect(f.length).toBeGreaterThan(0);
  expect(f[0].severity).toBe("error");
  expect(f[0].code).toBe("INVALID_FLOW_SYNTAX");
  expect(f[0].line).toBe(1);
  expect(f[0].message).toBe('Lima: forbidden nested collection: "[2]" at line 1');
});

test("strict mode reports duplicate keys, non-strict warns", () => {
  const strict = check("a: 1\na: 2\n"); // strict defaults on
  expect(strict.find((d) => d.code === "DUPLICATE_KEY")?.severity).toBe("error");

  const lenient = check("a: 1\na: 2\n", { strict: false });
  expect(lenient.find((d) => d.code === "DUPLICATE_KEY")?.severity).toBe("warning");
});

test("strict mode catches invalid dates, escapes, unterminated strings", () => {
  expect(check("d: 2024-13-99\n").some((f) => f.code === "INVALID_DATE")).toBe(true);
  expect(check('s: "bad \\q"\n').some((f) => f.code === "INVALID_ESCAPE")).toBe(true);
  expect(check('q: "open\n').some((f) => f.code === "INVALID_QUOTE")).toBe(true);
});

test("Lima diagnostics include unrecognised lines and invalid documents", () => {
  const unrecognised = check("title: ok\nmissing separator\n");
  expect(unrecognised).toMatchObject([
    {
      code: "UNRECOGNIZED_LINE",
      severity: "error",
      message: 'Lima: unrecognised line: "missing separator" at line 2',
    },
  ]);
  expect(check("title: \ud800\n")).toMatchObject([
    { code: "INVALID_DOCUMENT", severity: "error", line: 1 },
  ]);
});

test("an apostrophe in an unquoted value is not a diagnostic", () => {
  expect(check("tagline: leaving out much of YAML's broader grammar.\n")).toEqual([]);
});

test("unresolved references are suppressed by default, surfaced when asked", () => {
  const doc = "a: 1\nb: ${nope}\n";
  expect(check(doc)).toEqual([]); // ignoreUnresolvedReferences defaults true
  const shown = check(doc, { ignoreUnresolvedReferences: false });
  expect(shown.some((d) => d.code === "UNRESOLVED_REFERENCE")).toBe(true);
});

test("YAML node properties and block scalar headers name their cure", () => {
  expect(check("note: *new*\n")).toMatchObject([
    {
      code: "UNSUPPORTED_YAML",
      severity: "error",
      line: 1,
      message: 'Lima: unsupported YAML spelling: "*new*" at line 1. Quote the value to keep its text',
    },
  ]);
  expect(check("list:\n  - &anchor x\n")).toMatchObject([
    { code: "UNSUPPORTED_YAML", line: 2, message: expect.stringContaining("Quote the value") },
  ]);
  // the header's own line, not its first indented line
  expect(check("body: >\n  folded\n")).toMatchObject([
    { code: "UNSUPPORTED_YAML", line: 1, message: expect.stringContaining("| or |- for multiline text and ^^") },
  ]);
  // non-strict mode reads the alias as a string and the folded body, and warns at each
  expect(check("note: *new*\nbody: >\n", { strict: false })).toMatchObject([
    { code: "UNSUPPORTED_YAML", severity: "warning", line: 1 },
    { code: "UNSUPPORTED_YAML", severity: "warning", line: 2 },
  ]);
});

test("Comments, separators and flow collections follow Lima 2.0", () => {
  expect(check("link: https://example.org/x#top\ntags: [a,#x]\n")).toEqual([]);
  expect(check("title:\tHello\n")).toEqual([]);
  expect(check("author: # who wrote it\n  name: Alice\n")).toEqual([]);
  expect(check("m: {k: }\n")).toEqual([]);
  expect(check("tags: [a, #x]\n")).toMatchObject([
    { code: "INVALID_FLOW_SYNTAX", line: 1, message: expect.stringContaining("unclosed or mismatched flow collection") },
  ]);
});

const BRACES = "Write the item as a flow mapping";

// A request for a whole text of Lima.
const request = (lines: string[], strict: boolean) =>
  quickFixes("lima", lines.join("\n"), wholeDocument(lines.join("\n")), line => lines[line], { strict });

test("the one-line quick fix fits when block indentation would exceed the document byte limit", () => {
  const text = 'k: "a\n\n  b"\n#'.padEnd(DOCUMENT_BYTES, " ");
  const lines = text.split("\n");
  const cursor = { line: 0, character: 3 };
  const actions = quickFixes("lima", text, { start: cursor, end: cursor }, line => lines[line], {});
  expect(offered(text, actions)).toEqual([["Write the value on one line", text.replace('"a\n\n  b"', '"a\\nb"')]]);
});

test("an action is read back by itself, and is none where it fits the document byte limit only with another", () => {
  // The patch of both fixes has the bytes of the limit: the plus sign that one drops makes room for one brace.
  const text = "n: +3\nx: [a: b]\n#".padEnd(DOCUMENT_BYTES - 1, " ");
  expect(offered(text, request(text.split("\n"), false))).toEqual([["Use Lima's spelling", text.replace("+3", "3")]]);
  expect(offered(text.slice(0, -1), request(text.slice(0, -1).split("\n"), false)).map(([title]) => title)).toEqual(["Use Lima's spelling", BRACES]);
});

test("a request for a long line builds a trial and merges its edits only while a read is left for it", () => {
  for (const pairs of [1000, 7000]) {
    const text = `x: [${Array(pairs).fill("a: True").join(", ")}]`;
    const merge = spyOn(textEdits, "mergeEdits"), apply = spyOn(textEdits, "applyEdits");
    try {
      // Two reads show the document, and each of the others reads one action back: 30 of the two for every pair.
      const actions = request([text], false);
      expect(actions).toHaveLength(MAX_FIX_READS - 2);
      expect(apply).toHaveBeenCalledTimes(MAX_FIX_READS - 2);
      // A merge takes one step for each offset of the text, and each trial has one merge.
      expect(merge.mock.calls.map(([fixes, length]) => [fixes.length, length])).toEqual(Array(MAX_FIX_READS - 2).fill([1, text.length]));
    } finally {
      merge.mockRestore();
      apply.mockRestore();
    }
  }
});

test("the quotes of the float rule are offered where the string of the spelling fits the limits of a document and of a string", () => {
  const quotes = (text: string) => offered(text, request(text.split("\n"), false)).filter(([title]) => title === "Quote the value");
  // The quotes are two bytes. An accent has two as well, and is one character.
  for (const comment of ["#", "# \u00e9"]) {
    const bytes = (length: number) => "x: 1.50\n" + comment.padEnd(length - 8 - (Buffer.byteLength(comment) - comment.length), " ");
    expect(Buffer.byteLength(bytes(DOCUMENT_BYTES))).toBe(DOCUMENT_BYTES);
    expect(quotes(bytes(DOCUMENT_BYTES - 2))).toEqual([["Quote the value", bytes(DOCUMENT_BYTES - 2).replace("1.50", '"1.50"')]]);
    expect(check(bytes(DOCUMENT_BYTES - 2).replace("1.50", '"1.50"'), { strict: false })).toEqual([]);
    expect(check(bytes(DOCUMENT_BYTES - 1), { strict: false })).toMatchObject([{ code: "lint/float-spelling" }]);
    expect(quotes(bytes(DOCUMENT_BYTES - 1))).toEqual([]);
    expect(quotes(bytes(DOCUMENT_BYTES))).toEqual([]);
  }
  const zeros = (length: number) => "n: 1." + "0".repeat(length - 2);
  expect(quotes(zeros(STRING_LENGTH))).toEqual([["Quote the value", `n: "${zeros(STRING_LENGTH).slice(3)}"`]]);
  expect(check(`n: "${zeros(STRING_LENGTH).slice(3)}"`)).toEqual([]);
  expect(check(zeros(STRING_LENGTH + 1)).map(finding => finding.code)).toEqual(["lint/float-spelling"]);
  expect(quotes(zeros(STRING_LENGTH + 1))).toEqual([]);
  // No read is spent on them: in quotes a float is the string of its spelling wherever it stands, which `offered` holds
  // every action to. Two reads show the document, and the third is that of the braces of the pair.
  const text = ["a: 1.50", "b: [2.50, {c: 3.50}, d: 4.50]", "e:", "  - 5.50 # five", "  - -0.0e0", "f: {g: 6.50e1}"].join("\n");
  const parse = spyOn(api, "parse"), inspect = spyOn(core, "inspectForms");
  try {
    const actions = request(text.split("\n"), false).filter(action => action.title === "Quote the value");
    expect(inspect.mock.calls.length + parse.mock.calls.length).toBe(3);
    expect(offered(text, actions).map(([, after]) => after)).toEqual(
      ["1.50", "2.50", "3.50", "4.50", "5.50", "-0.0e0", "6.50e1"].map(spelling => text.replace(spelling, `"${spelling}"`)));
  } finally {
    parse.mockRestore();
    inspect.mockRestore();
  }
});

test("one quick-fix request counts its diagnostic and verification reads together, and offers what they reach", () => {
  const dates = Array(500).fill("2024-01-01 10:00:00Z").join(", ");
  const lines = ["x: [a: b]", `dates: [${dates}]`, "s: on ${dates}", "tail: [p: q]"];
  const text = lines.join("\n");
  const inspect = spyOn(core, "inspectForms"), parse = spyOn(api, "parse"), references = spyOn(referencesReading, "readReferences");
  const reads = () => inspect.mock.calls.length + parse.mock.calls.length + references.mock.calls.length;
  try {
    // Each action is read back by itself, in Core and in References: the pair at the start, then one date after
    // another, none of which keeps the text that the reference inserts. No read is left for the pair at the end.
    const whole = request(lines, false);
    expect(reads()).toBe(MAX_FIX_READS);
    // A request at that pair reads the document three times for what it shows, and twice with its one action.
    const cursor = { line: 3, character: 7 };
    const atPair = quickFixes("lima", text, { start: cursor, end: cursor }, line => lines[line], { strict: false });
    expect(reads()).toBe(MAX_FIX_READS + 5);
    expect(offered(text, whole)).toEqual([[BRACES, text.replace("a: b", "{a: b}")]]);
    expect(offered(text, atPair)).toEqual([[BRACES, text.replace("p: q", "{p: q}")]]);
  } finally {
    inspect.mockRestore();
    parse.mockRestore();
    references.mockRestore();
  }
});

test.each([true, false])("each action of a request keeps the reading of its page by itself, strict = %s", strict => {
  for (const { page, ...expected } of acceptancePages) {
    const lines = page.split("\n");
    const actions = quickFixes("markdown", page, wholeDocument(page), line => lines[line], { strict });
    expect(offered(page, actions)).toEqual(strict ? expected.strict : expected.nonStrict);
  }
});

test("a scalar of YAML and a plain key have their place and their quick fix, and the first key of an item its place alone", () => {
  const lines = ["draft: True", "long name: x", "steps:", "  - Step one: mix", "    Step two: bake", "pair: [a b: 1]"];
  const fixesOf = (lines: string[], strict: boolean) => request(lines, strict)
    .map(action => [action.finding.line, action.title, ...action.edits.map(edit => edit.newText)]);
  // Strict mode stops at its first error, which is the diagnostic of the inspection and has its fix.
  expect(check(lines.join("\n")).map(f => [f.severity, f.code, f.line, f.column, f.length])).toEqual([
    ["error", "UNSUPPORTED_YAML", 1, 8, 4],
  ]);
  expect(fixesOf(lines, true)).toEqual([[1, "Use Lima's spelling", "true"]]);
  expect(check(lines.slice(1).join("\n"))).toMatchObject([{
    severity: "error", code: "UNSUPPORTED_YAML", line: 1, column: 1, length: 9,
    message: 'Lima: plain YAML key: "long name" at line 1. Quote the key to keep its spelling',
  }]);
  expect(fixesOf(lines.slice(1), true)).toEqual([[1, "Quote the key", '"long name"']]);
  // Non-strict mode marks each key and value. The pair and its key start at the same character.
  expect(check(lines.join("\n"), { strict: false }).map(f => [f.code, f.line, f.column, f.length])).toEqual([
    ["UNSUPPORTED_YAML", 1, 8, 4], ["UNSUPPORTED_YAML", 2, 1, 9], ["UNSUPPORTED_YAML", 4, 5, 8], ["UNSUPPORTED_YAML", 5, 5, 8],
    ["INVALID_FLOW_SYNTAX", 6, 8, 3], ["UNSUPPORTED_YAML", 6, 8, 3],
  ]);
  // The first key of the item has no action: its author chooses between a mapping and a string. The pair has its
  // braces and its key the quotes, each at its own diagnostic.
  expect(fixesOf(lines, false)).toEqual([
    [1, "Use Lima's spelling", "true"], [2, "Quote the key", '"long name"'], [5, "Quote the key", '"Step two"'],
    [6, BRACES, "{", "}"], [6, "Quote the key", '"a b"'],
  ]);
  expect(fixesOf(['pair: ["a b": 1]'], false)).toEqual([[1, BRACES, "{", "}"]]);
  // A float of YAML whose digits the number does not keep offers the quotes of the float rule alone.
  expect(fixesOf(["price: +1.50"], false)).toEqual([[1, "Quote the value", '"+1.50"']]);
});

test("strict mode shows an implicit pair alone with its braces, and then the error of its key and that of its value", () => {
  const fixesOf = (line: string, strict: boolean) => request([line], strict)
    .map(({ finding, title, range, edits }) => [finding.code, title, range.start.character, clientApplies(line, edits)]);
  // One action at the one error that strict mode shows, three times over.
  expect(check("x: [a b: True]")).toMatchObject([{ severity: "error", code: "INVALID_FLOW_SYNTAX", column: 5 }]);
  expect(fixesOf("x: [a b: True]", true)).toEqual([["INVALID_FLOW_SYNTAX", BRACES, 4, "x: [{a b: True}]"]]);
  expect(fixesOf("x: [{a b: True}]", true)).toEqual([["UNSUPPORTED_YAML", "Quote the key", 5, 'x: [{"a b": True}]']]);
  expect(fixesOf('x: [{"a b": True}]', true)).toEqual([["UNSUPPORTED_YAML", "Use Lima's spelling", 12, 'x: [{"a b": true}]']]);
  expect(check('x: [{"a b": true}]')).toEqual([]);
  // Non-strict mode shows the three at once, and each action belongs to its own finding.
  expect(fixesOf("x: [a b: True]", false)).toEqual([
    ["INVALID_FLOW_SYNTAX", BRACES, 4, "x: [{a b: True}]"], ["UNSUPPORTED_YAML", "Quote the key", 4, 'x: ["a b": True]'],
    ["UNSUPPORTED_YAML", "Use Lima's spelling", 9, "x: [a b: true]"],
  ]);
  // The pair that strict mode shows has the braces of its own item, and none of a later pair.
  expect(fixesOf("x: [a b: 1, c d: 2]", true)).toEqual([["INVALID_FLOW_SYNTAX", BRACES, 4, "x: [{a b: 1}, c d: 2]"]]);
  // The fix of 1. writes 1.0. Strict mode reads that, and the float rule warns there as at every 1.0.
  expect(fixesOf("x: [a: 1.]", true)).toEqual([["INVALID_FLOW_SYNTAX", BRACES, 4, "x: [{a: 1.}]"]]);
  expect(fixesOf("x: [{a: 1.}]", true)).toEqual([["UNSUPPORTED_YAML", "Use Lima's spelling", 8, "x: [{a: 1.0}]"]]);
  expect(check("x: [{a: 1.0}]").map(f => [f.severity, f.code])).toEqual([["warning", "lint/float-spelling"]]);
  // A float that the rule flags keeps its spelling inside the braces, with the error of strict mode and the warning
  // of the rule. The one action there is the quotes, which make it a string.
  expect(fixesOf("x: [a: +1.50]", true)).toEqual([
    ["lint/float-spelling", "Quote the value", 7, 'x: [a: "+1.50"]'], ["INVALID_FLOW_SYNTAX", BRACES, 4, "x: [{a: +1.50}]"],
  ]);
  expect(check("x: [{a: +1.50}]").map(f => [f.severity, f.code])).toEqual([["error", "UNSUPPORTED_YAML"], ["warning", "lint/float-spelling"]]);
  for (const strict of [true, false])
    expect(fixesOf("x: [{a: +1.50}]", strict)).toEqual([["lint/float-spelling", "Quote the value", 8, 'x: [{a: "+1.50"}]']]);
});

test("the error of strict mode has the action of the one recovery that has its form and its start", () => {
  const actions = (line: string, strict = true) => request([line], strict)
    .map(({ title, range, edits }) => [title, range.start.character, clientApplies(line, edits)]);
  // The reader names the pair at which strict mode stops, and non-strict mode recovers a pair at that start: the
  // error is that recovery as strict mode has it, and its action the braces of that pair and of no other.
  expect(check("x: [a: 1, b: 2]")).toMatchObject([{
    severity: "error", code: "INVALID_FLOW_SYNTAX", line: 1, column: 5, length: 1,
    yamlDiagnostic: { form: "pair" }, strictError: { code: "INVALID_FLOW_SYNTAX", offset: 4 },
  }]);
  expect(actions("x: [a: 1, b: 2]")).toEqual([[BRACES, 4, "x: [{a: 1}, b: 2]"]]);
  // Strict mode scans a flow sequence without the value of a pair, and stops at a closer inside its quotes: a bracket
  // ends the collection for it, and a brace does not match it. Such an error tells where the scan stopped, and the
  // reader names no form with it. It is no recovery, whatever holds its place: the pair alone, the pair with the
  // escape of its value, or the pair with a quote that has text after it. Nor is the error at a no-break space in
  // the quotes before a hash or a comma, where the scan takes it for padding. Non-strict mode has the braces of each.
  for (const [line, braced, code = "INVALID_FLOW_SYNTAX"] of [
    ['x: [a: "]"]', 'x: [{a: "]"}]'], ['x: [a: "}"]', 'x: [{a: "}"}]'], ['x: [a: "["]', 'x: [{a: "["}]'],
    ['x: [a: "\\}"]', 'x: [{a: "\\}"}]'], ['x: [a: "\\q}"]', 'x: [{a: "\\q}"}]'], ['x: [a: "}"z]', 'x: [{a: "}"z}]'],
    ['x: [a: "\u00a0#"]', 'x: [{a: "\u00a0#"}]', "UNSUPPORTED_YAML"], ['x: [a: "\u00a0,1"]', 'x: [{a: "\u00a0,1"}]', "UNSUPPORTED_YAML"],
  ]) {
    const [stopped, ...others] = check(line);
    expect([stopped.severity, stopped.code, stopped.column, stopped.length, others]).toEqual(["error", code, 1, undefined, []]);
    expect([stopped.yamlDiagnostic, stopped.strictError]).toEqual([undefined, undefined]);
    expect(actions(line)).toEqual([]);
    expect(actions(line, false)).toEqual([[BRACES, 4, braced]]);
  }
  expect(check('x: [a: "]"]')[0].message).toContain("text after closing flow collection");
  expect(check('x: [a: "\\}"]')[0].message).toContain("unclosed or mismatched flow collection");
  expect(check('x: [a: "\u00a0#"]')[0].message).toContain("U+00A0 in structural whitespace");
  // Non-strict mode shows the pair where it starts, and a diagnostic without a form on its line. With the braces
  // strict mode reads the pair, where its quote has no text after it.
  expect(check('x: [a: "]"]', { strict: false })).toMatchObject([{
    severity: "warning", code: "INVALID_FLOW_SYNTAX", line: 1, column: 5, length: 1,
    message: expect.stringContaining("implicit mapping in flow sequence"),
  }]);
  expect(request(['x: [a: "]"]'], false)).toMatchObject([{ title: BRACES, finding: { code: "INVALID_FLOW_SYNTAX" },
    range: { start: { line: 0, character: 4 }, end: { line: 0, character: 5 } }, edits: [{ newText: "{" }, { newText: "}" }] }]);
  expect(check('x: [a: "}"z]', { strict: false }).map(f => [f.code, f.column, f.length])).toEqual([
    ["INVALID_FLOW_SYNTAX", 5, 1], ["INVALID_QUOTE", 1, undefined],
  ]);
  for (const braced of ['x: [{a: "]"}]', 'x: [{a: "}"}]', 'x: [{a: "\u00a0#"}]', 'x: [{a: "\u00a0,1"}]']) expect(check(braced)).toEqual([]);
  expect(check('x: [{a: "}"z}]')).toMatchObject([{ severity: "error", code: "INVALID_QUOTE" }]);
  // Nor is it a recovery that stands before its place, or after it: the spelling and the pairs are for non-strict
  // mode. An item with an explicit key is no pair in either mode.
  expect(actions('x: [True, a: "]"]')).toEqual([]);
  expect(actions('x: [True, a: "]"]', false)).toEqual([["Use Lima's spelling", 4, 'x: [true, a: "]"]'], [BRACES, 10, 'x: [True, {a: "]"}]']]);
  expect(actions('x: [True, {a: "}"}]')).toEqual([["Use Lima's spelling", 4, 'x: [true, {a: "}"}]']]);
  expect(actions('x: [a: 1, b: "]"]')).toEqual([]);
  expect(actions('x: [a: ",", b: "]"]')).toEqual([]);
  expect(actions('x: [a: ",", b: "]"]', false)).toEqual([[BRACES, 4, 'x: [{a: ","}, b: "]"]'], [BRACES, 12, 'x: [a: ",", {b: "]"}]']]);
  expect(actions('x: [? a: "]", b: 1]')).toEqual([]);
  expect(actions('x: [? a: "]", b: 1]', false)).toEqual([[BRACES, 14, 'x: [? a: "]", {b: 1}]']]);
  // An error without a form is not the recovery without a form that starts where it stands: text after a closing
  // quote, which both modes have at the quote, and a duplicate key.
  for (const text of ['k: "a" b', "a: 1\na: 2"]) {
    const [stopped] = check(text);
    expect([stopped.column, stopped.length, stopped.yamlDiagnostic, stopped.strictError]).toEqual([1, undefined, undefined, undefined]);
  }
  // An error with a form, and no recovery of that form at its start: the quote that strict mode finds open on its
  // line is none over several lines, and recovery reads no pair in a collection that does not close.
  for (const line of ['k: "one', 'x: [a: "one]']) {
    expect(check(line)).toMatchObject([{ severity: "error", column: 1 }]);
    expect(check(line)[0].yamlDiagnostic).toBeUndefined();
    expect(actions(line)).toEqual([]);
  }
  // The recovery is there, and what it would repair is not: a duplicate key took the value, or the spelling stays
  // text. The error is shown at the recovery and has no action, and strict mode shows no error after its first.
  expect(check("a: True\na: 1")).toMatchObject([{ severity: "error", code: "UNSUPPORTED_YAML", line: 1, column: 4, yamlDiagnostic: { form: "scalar" } }]);
  expect(request(["a: True", "a: 1"], true)).toEqual([]);
  expect(check('x: [007, {a: "]"}, True]')).toMatchObject([{ severity: "error", code: "UNSUPPORTED_YAML", column: 5, length: 3 }]);
  expect(actions('x: [007, {a: "]"}, True]')).toEqual([]);
  expect(actions('x: [007, {a: "]"}, True]', false)).toEqual([["Use Lima's spelling", 19, 'x: [007, {a: "]"}, true]']]);
  // Two recoveries of the form at the start are none, and so is one of another form there, or one of the form
  // elsewhere. The reader gives no such inspection, so each is made here.
  const inspection = core.inspectForms("x: [a b: 1]");
  const [pair, key] = inspection.diagnostics;
  expect([pair.form, key.form, pair.position, key.position]).toMatchObject(["pair", "key", { offset: 4 }, { offset: 4 }]);
  const shown = (...diagnostics: typeof inspection.diagnostics) => check("x: [a b: 1]", {}, { ...inspection, diagnostics })[0].yamlDiagnostic;
  expect(shown(pair, key)).toBe(pair);
  expect(shown(key, pair)).toBe(pair);
  expect(shown(pair, key, pair)).toBeUndefined();
  expect(shown(key)).toBeUndefined();
  expect(shown({ ...pair, position: { line: 1, column: 6, offset: 5 } })).toBeUndefined();
  expect(shown({ ...pair, position: { line: 1, column: 4, offset: 3 } })).toBeUndefined();
  expect(shown({ ...pair, position: "document" })).toBeUndefined();
  // An error on a line before the first recovery is not that recovery's, and strict mode shows no other.
  expect(request(["a: 1", "a: 2", "x: [a: b]"], true)).toEqual([]);
  expect(request(["a: 1", "a: 2", "x: [a: b]"], false)).toMatchObject([{ title: BRACES }]);
});

test("a request reads the action of strict mode's error back: with it made, that error is gone or another", () => {
  const actions = (line: string, strict = true) => request([line], strict).map(({ title, edits }) => [title, clientApplies(line, edits)]);
  const braces = [[BRACES, "x: [{a: 1}]"]];
  const read = spyOn(core, "strictCoreError");
  try {
    // The read that tells so is one of the request's.
    expect(actions("x: [a: 1]")).toEqual(braces);
    expect(read.mock.calls).toEqual([["x: [a: 1]"], ["x: [{a: 1}]"]]);
    // No document is known whose action leaves its error, so the second reading is told here: the error stays
    // where its text went, has another place, or has another code. The first of them is no action.
    const stopped = core.strictCoreError("x: [a: 1]")!;
    const then = (code: typeof stopped.code, offset: number) => {
      read.mockImplementation(text => ({ ...stopped, ...(text === "x: [a: 1]" ? {} : { code, position: { line: 1, column: offset + 1, offset } }) }));
      return actions("x: [a: 1]");
    };
    expect(then("INVALID_FLOW_SYNTAX", 5)).toEqual([]);
    expect(then("INVALID_FLOW_SYNTAX", 4)).toEqual(braces);
    expect(then("UNSUPPORTED_YAML", 5)).toEqual(braces);
    read.mockImplementation(text => text === "x: [a: 1]" ? stopped : { ...stopped, position: "document" });
    expect(actions("x: [a: 1]")).toEqual(braces);
  } finally {
    read.mockRestore();
  }
  // Without that read there is no action. No request of today spends its reads before it, so the budget is cut here:
  // the read-back of the braces, the third read of the request, takes the last.
  const { read: counted } = FixVerification.prototype;
  const budget = spyOn(FixVerification.prototype, "read").mockImplementation(function (this: FixVerification, reader: () => unknown) {
    if (this.remaining === MAX_FIX_READS - 2) this.remaining = 1;
    return counted.call(this, reader);
  } as typeof counted);
  try {
    expect(actions("x: [a: 1]")).toEqual([]);
    expect(budget).toHaveBeenCalledTimes(4);
    expect(actions("x: [a: 1]", false)).toEqual(braces);
  } finally {
    budget.mockRestore();
  }
});

test("strict mode's own error at a quoted value over several lines has the quick fix of that value", () => {
  const fix = { title: "Write the value on one line",
    range: { start: { line: 1, character: 3 }, end: { line: 1, character: 7 } },
    edits: [{ range: { start: { line: 1, character: 7 }, end: { line: 2, character: 2 } }, newText: " " }] };
  for (const strict of [true, false]) {
    expect(request(["a: 1", 'b: "one', '  two"'], strict)).toMatchObject([{ ...fix, finding: {
      severity: strict ? "error" : "warning", code: "INVALID_QUOTE",
      message: expect.stringContaining(strict ? "unclosed quoted value" : "quoted value over several lines"),
    } }]);
  }
  // The error of another line is not the value's, and strict mode stops there. Nor is an error on the value's own
  // line that the inspection has first: the duplicate key before it. The bound that the value passes comes after it.
  expect(request(["a: 1", "a: 2", 'b: "one', '  two"'], true)).toEqual([]);
  expect(check('a: 1\na: "one\n  two"\n')).toMatchObject([{ code: "DUPLICATE_KEY", line: 2, column: 1 }]);
  expect(request(["a: 1", 'a: "one', '  two"'], true)).toEqual([]);
  const long = `a: "${"x".repeat(16384)}\n  y"\n`;
  expect(check(long, { strict: false })).toMatchObject([
    { severity: "warning", code: "INVALID_QUOTE", line: 1, column: 4 }, { severity: "error", code: "RESOURCE_LIMIT", line: 1, column: 1 },
  ]);
  expect(request(["a: 1", "a: 2", 'b: "one', '  two"'], false)).toMatchObject([{ title: fix.title }]);
  // Strict mode refuses a wide space before the line break before it finds the quote open. That error names no form
  // and has no action. Non-strict mode has the action of the value, and strict mode reads what it leaves.
  expect(check('b: "one\u00a0\n  two"\n')).toMatchObject([{ severity: "error", code: "UNSUPPORTED_YAML", line: 1, column: 1 }]);
  expect(check('b: "one\u00a0\n  two"\n')[0].yamlDiagnostic).toBeUndefined();
  expect(request(['b: "one\u00a0', '  two"'], true)).toEqual([]);
  const wide = request(['b: "one\u00a0', '  two"'], false);
  expect(wide).toMatchObject([{ title: fix.title, finding: { severity: "warning", code: "INVALID_QUOTE", column: 4, length: 5 } }]);
  expect(clientApplies('b: "one\u00a0\n  two"', wide[0].edits)).toBe('b: "one\u00a0 two"');
  expect(check('b: "one\u00a0 two"\n')).toEqual([]);
  // The action of non-strict mode is under the read-back as every other: one line would make a reference of the
  // dollar that ends a line and the brace that starts the next, so this value has no action in either mode.
  const opener = ['k: "a\u00a0', "  $\\", '  {missing}"'];
  expect(check(opener.join("\n"), { strict: false })).toMatchObject([{ severity: "warning", code: "INVALID_QUOTE", column: 4 }]);
  for (const strict of [true, false]) expect(request(opener, strict)).toEqual([]);
});
