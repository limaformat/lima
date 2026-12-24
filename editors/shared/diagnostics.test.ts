/** Tests the shared diagnostic layer against the real Lima parser. */

import { expect, spyOn, test } from "bun:test";
import * as core from "../../js/src/inspect.ts";
import * as api from "../../js/src/api.ts";
import { DOCUMENT_BYTES } from "../../js/src/limits.ts";
import { MAX_FIX_READS } from "../../js/tooling/yaml-fixes.ts";
import { quickFixes } from "./quick-fixes.js";
import { check } from "./diagnostics.js";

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

test("the one-line quick fix fits when block indentation would exceed the document byte limit", () => {
  const text = 'k: "a\n\n  b"\n#'.padEnd(DOCUMENT_BYTES, " ");
  const lines = text.split("\n");
  const cursor = { line: 0, character: 3 };
  const actions = quickFixes("lima", text, { start: cursor, end: cursor }, line => lines[line], {});
  expect(actions).toMatchObject([{ title: "Write the value on one line", replacement: '"a\\nb"' }]);
});

test("one quick-fix request counts its diagnostic and verification reads together", () => {
  const dates = Array(500).fill("2024-01-01 10:00:00Z").join(", ");
  const lines = ["x: [a: b]", `dates: [${dates}]`, "s: on ${dates}", "tail: [p: q]"];
  const inspect = spyOn(core, "inspectCore"), parse = spyOn(api, "parse");
  try {
    const actions = quickFixes("lima", lines.join("\n"), {
      start: { line: 0, character: 0 }, end: { line: lines.length, character: 0 },
    }, line => lines[line], { strict: false });
    expect(actions.map(action => action.replacement)).toEqual(["{a: b}"]);
    expect(inspect.mock.calls.length).toBeGreaterThan(1);
    expect(parse.mock.calls.length).toBeGreaterThan(1);
    expect(inspect.mock.calls.length + parse.mock.calls.length).toBeLessThanOrEqual(MAX_FIX_READS);
  } finally {
    inspect.mockRestore();
    parse.mockRestore();
  }
});

test("strict mode's own error at a quoted value over several lines has the quick fix of that value", () => {
  const fixesOf = (lines: string[], strict: boolean) => quickFixes("lima", lines.join("\n"), {
    start: { line: 0, character: 0 }, end: { line: lines.length, character: 0 },
  }, line => lines[line], { strict });
  const fix = { title: "Write the value on one line", replacement: '"one two"',
    range: { start: { line: 1, character: 3 }, end: { line: 1, character: 7 } },
    editRange: { start: { line: 1, character: 3 }, end: { line: 2, character: 6 } } };
  for (const strict of [true, false]) {
    expect(fixesOf(["a: 1", 'b: "one', '  two"'], strict)).toMatchObject([{ ...fix, finding: {
      severity: strict ? "error" : "warning", code: "INVALID_QUOTE",
      message: expect.stringContaining(strict ? "unclosed quoted value" : "quoted value over several lines"),
    } }]);
  }
  // The error of another line is not the value's, and strict mode stops there. Nor is an error on the value's own
  // line that the inspection has as well: the duplicate key before it, or the bound that the value passes.
  expect(fixesOf(["a: 1", "a: 2", 'b: "one', '  two"'], true)).toEqual([]);
  expect(check('a: 1\na: "one\n  two"\n')).toMatchObject([{ code: "DUPLICATE_KEY", line: 2, column: 1 }]);
  const long = `a: "${"x".repeat(16384)}\n  y"\n`;
  expect(check(long, { strict: false })).toMatchObject([
    { severity: "warning", code: "INVALID_QUOTE", line: 1, column: 4 }, { severity: "error", code: "RESOURCE_LIMIT", line: 1, column: 1 },
  ]);
  expect(fixesOf(["a: 1", "a: 2", 'b: "one', '  two"'], false)).toMatchObject([{ title: fix.title }]);
  // Strict mode refuses a wide space before the line break under another code. The value is the same one.
  const wide = fixesOf(['b: "one\u00a0', '  two"'], true);
  expect(wide).toMatchObject([{ replacement: '"one\u00a0 two"', finding: { severity: "error", code: "UNSUPPORTED_YAML" } }]);
  expect(check(`b: ${wide[0].replacement}\n`)).toEqual([]);
});
