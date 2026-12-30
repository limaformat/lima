/** Tests the shared diagnostic layer against the real Lima parser. */

import { expect, spyOn, test } from "bun:test";
import { checkText, fixFrontMatter } from "../../cli/src/check.ts";
import * as core from "../../js/src/inspect.ts";
import * as api from "../../js/src/api.ts";
import { lineMessage } from "../../js/src/errors.ts";
import { splitFrontMatter } from "../../js/src/index.ts";
import { DOCUMENT_BYTES, STRING_LENGTH } from "../../js/src/limits.ts";
import * as referencesReading from "../../js/tooling/references-reading.ts";
import * as textEdits from "../../js/tooling/text-edits.ts";
import { FixVerification, MAX_FIX_READS } from "../../js/tooling/yaml-fixes.ts";
import { quickFixes } from "./quick-fixes.js";
import { check as checkDocument } from "./diagnostics.js";
import { limaDocumentText } from "./document-text.js";
import { findingRanges } from "./finding-range.js";
import { floatDocuments, wholeDocument } from "./test-fixtures/float-spelling.js";
import { foldedWithLaterRecovery, frontMatterPage, readerCases, standaloneLima } from "./test-fixtures/readers.js";
import { acceptancePages, clientApplies, offered, yamlPages } from "./test-fixtures/yaml-fixes.js";

function checkLima(text: string, strict: boolean, ignoreUnresolvedReferences?: boolean, inspection?: core.FormedInspection) {
  return checkDocument(standaloneLima(text, strict), ignoreUnresolvedReferences, inspection);
}

test("a clean document produces no findings", () => {
  expect(checkLima("title: Hello\ntags: [a, b]\n", true)).toEqual([]);
});

test("invalid flow syntax is an error with a position", () => {
  const f = checkLima("tags: [1, [2]]\n", true); // nested flow sequence — invalid in Core
  expect(f.length).toBeGreaterThan(0);
  expect(f[0].severity).toBe("error");
  expect(f[0].code).toBe("INVALID_FLOW_SYNTAX");
  expect(f[0].line).toBe(1);
  expect(f[0].message).toBe('Lima: forbidden nested collection: "[2]" at line 1');
});

test("strict mode reports duplicate keys, non-strict warns", () => {
  const strict = checkLima("a: 1\na: 2\n", true);
  expect(strict.find((d) => d.code === "DUPLICATE_KEY")?.severity).toBe("error");

  const lenient = checkLima("a: 1\na: 2\n", false);
  expect(lenient.find((d) => d.code === "DUPLICATE_KEY")?.severity).toBe("warning");
});

test("strict mode catches invalid dates, escapes, unterminated strings", () => {
  expect(checkLima("d: 2024-13-99\n", true).some((f) => f.code === "INVALID_DATE")).toBe(true);
  expect(checkLima('s: "bad \\q"\n', true).some((f) => f.code === "INVALID_ESCAPE")).toBe(true);
  expect(checkLima('q: "open\n', true).some((f) => f.code === "INVALID_QUOTE")).toBe(true);
});

test("Lima diagnostics include unrecognised lines and invalid documents", () => {
  const unrecognised = checkLima("title: ok\nmissing separator\n", true);
  expect(unrecognised).toMatchObject([
    {
      code: "UNRECOGNIZED_LINE",
      severity: "error",
      message: 'Lima: unrecognised line: "missing separator" at line 2',
    },
  ]);
  expect(checkLima("title: \ud800\n", true)).toMatchObject([
    { code: "INVALID_DOCUMENT", severity: "error", line: 1 },
  ]);
});

test("an apostrophe in an unquoted value is not a diagnostic", () => {
  expect(checkLima("tagline: leaving out much of YAML's broader grammar.\n", true)).toEqual([]);
});

test("unresolved references are suppressed by default, surfaced when asked", () => {
  const doc = "a: 1\nb: ${nope}\n";
  expect(checkLima(doc, true)).toEqual([]); // ignoreUnresolvedReferences defaults true
  const shown = checkLima(doc, true, false);
  expect(shown.some((d) => d.code === "UNRESOLVED_REFERENCE")).toBe(true);
});

test("YAML node properties and block scalar headers name their cure", () => {
  expect(checkLima("note: *new*\n", true)).toMatchObject([
    {
      code: "UNSUPPORTED_YAML",
      severity: "error",
      line: 1,
      message: 'Lima: unsupported YAML spelling: "*new*" at line 1. Quote the value to keep its text',
    },
  ]);
  expect(checkLima("list:\n  - &anchor x\n", true)).toMatchObject([
    { code: "UNSUPPORTED_YAML", line: 2, message: expect.stringContaining("Quote the value") },
  ]);
  // the header's own line, not its first indented line
  expect(checkLima("body: >\n  folded\n", true)).toMatchObject([
    { code: "UNSUPPORTED_YAML", line: 1, message: expect.stringContaining("| or |- for multiline text and ^^") },
  ]);
  // non-strict mode reads the alias as a string and the folded body, and warns at each
  expect(checkLima("note: *new*\nbody: >\n", false)).toMatchObject([
    { code: "UNSUPPORTED_YAML", severity: "warning", line: 1 },
    { code: "UNSUPPORTED_YAML", severity: "warning", line: 2 },
  ]);
});

test("Comments, separators and flow collections follow Lima 2.0", () => {
  expect(checkLima("link: https://example.org/x#top\ntags: [a,#x]\n", true)).toEqual([]);
  expect(checkLima("title:\tHello\n", true)).toEqual([]);
  expect(checkLima("author: # who wrote it\n  name: Alice\n", true)).toEqual([]);
  expect(checkLima("m: {k: }\n", true)).toEqual([]);
  expect(checkLima("tags: [a, #x]\n", true)).toMatchObject([
    { code: "INVALID_FLOW_SYNTAX", line: 1, message: expect.stringContaining("unclosed or mismatched flow collection") },
  ]);
});

for (const { name, text, code, yaml, lima, fix, yamlSyntax } of readerCases) {
  test(`${name} follows the selected reader`, () => {
    const page = frontMatterPage(text);
    for (const strict of [true, false]) {
      for (const reader of ["yaml", "lima"] as const) {
        const target = limaDocumentText("markdown", page, "file:///page.md", { configuredReader: reader, strict });
        if (target?.kind !== "lima") throw new Error("expected front matter");
        const findings = checkDocument(target);
        const message = reader === "lima" ? lima : yaml;
        const severity = strict && reader === "lima" ? "error" : "warning";
        const actual = findings.map(({ code, message, severity }) => ({ code, message, severity }));
        const expected: typeof actual = message ? [{ code, message: expect.stringContaining(message), severity }] : [];
        if (reader === "yaml" && yamlSyntax) expected.push({ code: "yaml/syntax", message: yamlSyntax, severity: "error" });
        expect(actual).toEqual(expected);
      }
    }
  });
  if (fix) {
    test(`the ${name} quick fix is offered for Lima alone`, () => {
      const page = frontMatterPage(text);
      const lines = page.split("\n");
      for (const strict of [true, false]) {
        const actions = (configuredReader: "yaml" | "lima") =>
          quickFixes(limaDocumentText("markdown", page, "file:///page.md", { strict, configuredReader }),
            wholeDocument(page), line => lines[line]);
        expect(actions("yaml")).toEqual([]);
        expect(offered(page, actions("lima"))).toEqual([[fix.title, frontMatterPage(fix.text)]]);
      }
    });
  }
}

test.each([
  ["yaml", true],
  ["yaml", false],
  ["lima", false],
] as const)("%s editor diagnostics match checkText with strict configured as %s", (reader, strict) => {
  const pages = [
    ...[...yamlPages, ...acceptancePages].map(({ page }) => page),
    ...floatDocuments.filter(({ coreCode }) => coreCode !== "frontmatter/unclosed")
      .map(({ languageId, text }) => languageId === "lima" ? frontMatterPage(text) : text),
    ...readerCases.map(({ text }) => frontMatterPage(text)),
    frontMatterPage(foldedWithLaterRecovery),
  ];
  for (const page of pages) {
    const target = limaDocumentText("markdown", page, "file:///page.md", { configuredReader: reader, strict });
    if (target?.kind !== "lima") throw new Error("expected front matter");
    const expected = checkText(page, undefined, reader).map(({ ruleId, line, severity, message, hint }) => ({
      code: ruleId,
      line,
      severity,
      message: ruleId === "yaml/syntax" ? message
        : ruleId.startsWith("lint/") ? `${message}. ${hint}` : lineMessage(line - target.lineOffset, message, hint),
    }));
    expect(checkDocument(target).map(({ code, line, severity, message }) => ({
      code, line: line + target.lineOffset, severity, message,
    }))).toEqual(expected);
  }
});

test("quick fixes attach the finding of the effective reader for a skill and a standalone Lima document", () => {
  const text = foldedWithLaterRecovery;
  const page = frontMatterPage(text);
  const skill = limaDocumentText("markdown", page, "file:///SKILL.md", { configuredReader: "lima", strict: true });
  if (skill?.kind !== "lima") throw new Error("expected skill front matter");
  const skillActions = quickFixes(skill, wholeDocument(page), line => page.split("\n")[line]);
  const yamlFindings = checkDocument(skill);
  expect(yamlFindings.map(({ severity }) => severity)).toEqual(["warning", "warning"]);
  expect(skillActions.map(({ title, finding }) => [title, finding])).toEqual([["Use Lima's spelling", yamlFindings[1]]]);

  const lima = limaDocumentText("lima", text, "file:///page.lima", { configuredReader: "yaml", strict: true });
  const limaActions = quickFixes(lima, wholeDocument(text), line => text.split("\n")[line]);
  const limaFindings = checkLima(text, true);
  expect(limaFindings.map(({ severity }) => severity)).toEqual(["error"]);
  expect(limaActions.map(({ title, finding }) => [title, finding])).toEqual([["Use a literal block scalar", limaFindings[0]]]);
});

test("the YAML reader offers the same literal block and colon-offset date edits as lima check", () => {
  for (const [title, text] of [
    ["Use a literal block scalar", "body: >-\n  red\n"],
    ["Use the ISO date-time", "date: 2024-01-01 10:00:00 +01:00\n"],
  ]) {
    const page = frontMatterPage(text);
    const split = splitFrontMatter(page);
    if (split.kind !== "present") throw new Error("expected front matter");
    const fixed = fixFrontMatter(split, new FixVerification(), "yaml");
    if (!fixed) throw new Error("expected a CLI fix");
    const lines = page.split("\n");
    const target = limaDocumentText("markdown", page, undefined, { configuredReader: "yaml", strict: true });
    const actions = quickFixes(target, wholeDocument(page), line => lines[line]);
    expect(offered(page, actions)).toEqual([[title, frontMatterPage(fixed.document)]]);
  }
});

const BRACES = "Write the item as a flow mapping";

// A request for a whole text of Lima.
const request = (lines: string[], strict: boolean) => {
  const text = lines.join("\n");
  return quickFixes(standaloneLima(text, strict), wholeDocument(text), line => lines[line]);
};

test("the one-line quick fix fits when block indentation would exceed the document byte limit", () => {
  const text = 'k: "a\n\n  b"\n#'.padEnd(DOCUMENT_BYTES, " ");
  const lines = text.split("\n");
  const cursor = { line: 0, character: 3 };
  const actions = quickFixes(standaloneLima(text, true), { start: cursor, end: cursor }, line => lines[line]);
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
    expect(checkLima(bytes(DOCUMENT_BYTES - 2).replace("1.50", '"1.50"'), false)).toEqual([]);
    expect(checkLima(bytes(DOCUMENT_BYTES - 1), false)).toMatchObject([{ code: "lint/float-spelling" }]);
    expect(quotes(bytes(DOCUMENT_BYTES - 1))).toEqual([]);
    expect(quotes(bytes(DOCUMENT_BYTES))).toEqual([]);
  }
  const zeros = (length: number) => "n: 1." + "0".repeat(length - 2);
  expect(quotes(zeros(STRING_LENGTH))).toEqual([["Quote the value", `n: "${zeros(STRING_LENGTH).slice(3)}"`]]);
  expect(checkLima(`n: "${zeros(STRING_LENGTH).slice(3)}"`, true)).toEqual([]);
  expect(checkLima(zeros(STRING_LENGTH + 1), true).map(finding => finding.code)).toEqual(["lint/float-spelling"]);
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
    const atPair = quickFixes(standaloneLima(text, false), { start: cursor, end: cursor }, line => lines[line]);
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
    const target = limaDocumentText("markdown", page, undefined, { strict, configuredReader: "lima" });
    const actions = quickFixes(target, wholeDocument(page), line => lines[line]);
    expect(offered(page, actions)).toEqual(strict ? expected.strict : expected.nonStrict);
  }
});

test("a scalar of YAML and a plain key have their place and their quick fix, and the first key of an item its place alone", () => {
  const lines = ["draft: True", "long name: x", "steps:", "  - Step one: mix", "    Step two: bake", "pair: [a b: 1]"];
  const fixesOf = (lines: string[], strict: boolean) => request(lines, strict)
    .map(action => [action.finding.line, action.title, ...action.edits.map(edit => edit.newText)]);
  // Strict mode stops at its first error, which is the diagnostic of the inspection and has its fix.
  expect(checkLima(lines.join("\n"), true).map(f => [f.severity, f.code, f.line, f.column, f.length])).toEqual([
    ["error", "UNSUPPORTED_YAML", 1, 8, 4],
  ]);
  expect(fixesOf(lines, true)).toEqual([[1, "Use Lima's spelling", "true"]]);
  expect(checkLima(lines.slice(1).join("\n"), true)).toMatchObject([{
    severity: "error", code: "UNSUPPORTED_YAML", line: 1, column: 1, length: 9,
    message: 'Lima: plain YAML key: "long name" at line 1. Quote the key to keep its spelling',
  }]);
  expect(fixesOf(lines.slice(1), true)).toEqual([[1, "Quote the key", '"long name"']]);
  // Non-strict mode marks each key and value. The pair and its key start at the same character.
  expect(checkLima(lines.join("\n"), false).map(f => [f.code, f.line, f.column, f.length])).toEqual([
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

test.each(["yaml", "lima"] as const)("the %s reader offers the quotes of a plain key only where the quoted key fits a YAML reader's bound in UTF-16 code units", configuredReader => {
  // YAML bounds a key on one line and the padding before its colon at 1024 characters (YAML 1.2.2 §7.4.2), which the
  // `yaml` of the syntax rule counts in UTF-16 code units and the reader in code points (§3 step 4.7). Each of these
  // characters is two code units, so the quotes fit the bound of `yaml` before 1016 spaces and pass it before 1018,
  // where the reader still counts 1024. That key keeps its finding and has no action.
  const requested = (padding: number) => {
    const page = frontMatterPage(`😀😀 a${" ".repeat(padding)}: 1\n`);
    const lines = page.split("\n");
    const target = limaDocumentText("markdown", page, undefined, { strict: false, configuredReader });
    if (target?.kind !== "lima") throw new Error("expected front matter");
    return {
      findings: checkDocument(target).map(({ code, line, column }) => [code, line, column]),
      actions: quickFixes(target, wholeDocument(page), line => lines[line]).map(({ title, edits }) => [title, clientApplies(page, edits)]),
      quoted: page.replace("😀😀 a", '"😀😀 a"'),
    };
  };
  const fits = requested(1016);
  expect(fits.findings).toEqual([["UNSUPPORTED_YAML", 1, 1]]);
  expect(fits.actions).toEqual([["Quote the key", fits.quoted]]);
  const beyond = requested(1018);
  expect(beyond.findings).toEqual([["UNSUPPORTED_YAML", 1, 1]]);
  expect(beyond.actions).toEqual([]);
});

test.each([true, false])("the place of a key that a later member replaced covers the whole character at its start, strict = %s", strict => {
  // The inspection keeps the member that replaced the first one, so the first key has no span, and its finding covers
  // the one character at its site: both UTF-16 code units of a character outside the Basic Multilingual Plane.
  const page = frontMatterPage("x: {😀: a, 😀: b}\n");
  const lines = page.split("\n");
  const target = limaDocumentText("markdown", page, undefined, { strict, configuredReader: "lima" });
  if (target?.kind !== "lima") throw new Error("expected front matter");
  const findings = checkDocument(target);
  expect(findings.slice(0, 1).map(({ code, line, column, length }) => [code, line, column, length])).toEqual([["UNSUPPORTED_YAML", 1, 5, 2]]);
  expect(findingRanges(findings, target.lineOffset, line => lines[line])[0])
    .toEqual({ start: { line: 1, character: 4 }, end: { line: 1, character: 6 } });
});

test("strict mode shows an implicit pair alone with its braces, and then the error of its key and that of its value", () => {
  const fixesOf = (line: string, strict: boolean) => request([line], strict)
    .map(({ finding, title, range, edits }) => [finding.code, title, range.start.character, clientApplies(line, edits)]);
  // One action at the one error that strict mode shows, three times over.
  expect(checkLima("x: [a b: True]", true)).toMatchObject([{ severity: "error", code: "INVALID_FLOW_SYNTAX", column: 5 }]);
  expect(fixesOf("x: [a b: True]", true)).toEqual([["INVALID_FLOW_SYNTAX", BRACES, 4, "x: [{a b: True}]"]]);
  expect(fixesOf("x: [{a b: True}]", true)).toEqual([["UNSUPPORTED_YAML", "Quote the key", 5, 'x: [{"a b": True}]']]);
  expect(fixesOf('x: [{"a b": True}]', true)).toEqual([["UNSUPPORTED_YAML", "Use Lima's spelling", 12, 'x: [{"a b": true}]']]);
  expect(checkLima('x: [{"a b": true}]', true)).toEqual([]);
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
  expect(checkLima("x: [{a: 1.0}]", true).map(f => [f.severity, f.code])).toEqual([["warning", "lint/float-spelling"]]);
  // A float that the rule flags keeps its spelling inside the braces, with the error of strict mode and the warning
  // of the rule. The one action there is the quotes, which make it a string.
  expect(fixesOf("x: [a: +1.50]", true)).toEqual([
    ["lint/float-spelling", "Quote the value", 7, 'x: [a: "+1.50"]'], ["INVALID_FLOW_SYNTAX", BRACES, 4, "x: [{a: +1.50}]"],
  ]);
  expect(checkLima("x: [{a: +1.50}]", true).map(f => [f.severity, f.code])).toEqual([["error", "UNSUPPORTED_YAML"], ["warning", "lint/float-spelling"]]);
  for (const strict of [true, false])
    expect(fixesOf("x: [{a: +1.50}]", strict)).toEqual([["lint/float-spelling", "Quote the value", 8, 'x: [{a: "+1.50"}]']]);
});

test("the error of strict mode has the action of the one recovery that has its form and its start", () => {
  const actions = (line: string, strict: boolean) => request([line], strict)
    .map(({ title, range, edits }) => [title, range.start.character, clientApplies(line, edits)]);
  // The reader names the pair at which strict mode stops, and non-strict mode recovers a pair at that start: the
  // error is that recovery as strict mode has it, and its action the braces of that pair and of no other.
  expect(checkLima("x: [a: 1, b: 2]", true)).toMatchObject([{
    severity: "error", code: "INVALID_FLOW_SYNTAX", line: 1, column: 5, length: 1,
    yamlDiagnostic: { form: "pair" }, strictError: { code: "INVALID_FLOW_SYNTAX", offset: 4 },
  }]);
  expect(actions("x: [a: 1, b: 2]", true)).toEqual([[BRACES, 4, "x: [{a: 1}, b: 2]"]]);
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
    const [stopped, ...others] = checkLima(line, true);
    expect([stopped.severity, stopped.code, stopped.column, stopped.length, others]).toEqual(["error", code, 1, undefined, []]);
    expect([stopped.yamlDiagnostic, stopped.strictError]).toEqual([undefined, undefined]);
    expect(actions(line, true)).toEqual([]);
    expect(actions(line, false)).toEqual([[BRACES, 4, braced]]);
  }
  expect(checkLima('x: [a: "]"]', true)[0].message).toContain("text after closing flow collection");
  expect(checkLima('x: [a: "\\}"]', true)[0].message).toContain("unclosed or mismatched flow collection");
  expect(checkLima('x: [a: "\u00a0#"]', true)[0].message).toContain("U+00A0 in structural whitespace");
  // Non-strict mode shows the pair where it starts, and a diagnostic without a form on its line. With the braces
  // strict mode reads the pair, where its quote has no text after it.
  expect(checkLima('x: [a: "]"]', false)).toMatchObject([{
    severity: "warning", code: "INVALID_FLOW_SYNTAX", line: 1, column: 5, length: 1,
    message: expect.stringContaining("implicit mapping in flow sequence"),
  }]);
  expect(request(['x: [a: "]"]'], false)).toMatchObject([{ title: BRACES, finding: { code: "INVALID_FLOW_SYNTAX" },
    range: { start: { line: 0, character: 4 }, end: { line: 0, character: 5 } }, edits: [{ newText: "{" }, { newText: "}" }] }]);
  expect(checkLima('x: [a: "}"z]', false).map(f => [f.code, f.column, f.length])).toEqual([
    ["INVALID_FLOW_SYNTAX", 5, 1], ["INVALID_QUOTE", 1, undefined],
  ]);
  for (const braced of ['x: [{a: "]"}]', 'x: [{a: "}"}]', 'x: [{a: "\u00a0#"}]', 'x: [{a: "\u00a0,1"}]']) expect(checkLima(braced, true)).toEqual([]);
  expect(checkLima('x: [{a: "}"z}]', true)).toMatchObject([{ severity: "error", code: "INVALID_QUOTE" }]);
  // Nor is it a recovery that stands before its place, or after it: the spelling and the pairs are for non-strict
  // mode. An item with an explicit key is no pair in either mode.
  expect(actions('x: [True, a: "]"]', true)).toEqual([]);
  expect(actions('x: [True, a: "]"]', false)).toEqual([["Use Lima's spelling", 4, 'x: [true, a: "]"]'], [BRACES, 10, 'x: [True, {a: "]"}]']]);
  expect(actions('x: [True, {a: "}"}]', true)).toEqual([["Use Lima's spelling", 4, 'x: [true, {a: "}"}]']]);
  expect(actions('x: [a: 1, b: "]"]', true)).toEqual([]);
  expect(actions('x: [a: ",", b: "]"]', true)).toEqual([]);
  expect(actions('x: [a: ",", b: "]"]', false)).toEqual([[BRACES, 4, 'x: [{a: ","}, b: "]"]'], [BRACES, 12, 'x: [a: ",", {b: "]"}]']]);
  expect(actions('x: [? a: "]", b: 1]', true)).toEqual([]);
  expect(actions('x: [? a: "]", b: 1]', false)).toEqual([[BRACES, 14, 'x: [? a: "]", {b: 1}]']]);
  // An error without a form is not the recovery without a form that starts where it stands: text after a closing
  // quote, which both modes have at the quote, and a duplicate key.
  for (const text of ['k: "a" b', "a: 1\na: 2"]) {
    const [stopped] = checkLima(text, true);
    expect([stopped.column, stopped.length, stopped.yamlDiagnostic, stopped.strictError]).toEqual([1, undefined, undefined, undefined]);
  }
  // An error with a form, and no recovery of that form at its start: the quote that strict mode finds open on its
  // line is none over several lines, and recovery reads no pair in a collection that does not close.
  for (const line of ['k: "one', 'x: [a: "one]']) {
    expect(checkLima(line, true)).toMatchObject([{ severity: "error", column: 1 }]);
    expect(checkLima(line, true)[0].yamlDiagnostic).toBeUndefined();
    expect(actions(line, true)).toEqual([]);
  }
  // The recovery is there, and what it would repair is not: a duplicate key took the value, or the spelling stays
  // text. The error is shown at the recovery and has no action, and strict mode shows no error after its first.
  expect(checkLima("a: True\na: 1", true)).toMatchObject([{ severity: "error", code: "UNSUPPORTED_YAML", line: 1, column: 4, yamlDiagnostic: { form: "scalar" } }]);
  expect(request(["a: True", "a: 1"], true)).toEqual([]);
  expect(checkLima('x: [007, {a: "]"}, True]', true)).toMatchObject([{ severity: "error", code: "UNSUPPORTED_YAML", column: 5, length: 3 }]);
  expect(actions('x: [007, {a: "]"}, True]', true)).toEqual([]);
  expect(actions('x: [007, {a: "]"}, True]', false)).toEqual([["Use Lima's spelling", 19, 'x: [007, {a: "]"}, true]']]);
  // Two recoveries of the form at the start are none, and so is one of another form there, or one of the form
  // elsewhere. The reader gives no such inspection, so each is made here.
  const inspection = core.inspectForms("x: [a b: 1]");
  const [pair, key] = inspection.diagnostics;
  expect([pair.form, key.form, pair.position, key.position]).toMatchObject(["pair", "key", { offset: 4 }, { offset: 4 }]);
  const shown = (...diagnostics: typeof inspection.diagnostics) => checkLima("x: [a b: 1]", true, undefined, { ...inspection, diagnostics })[0].yamlDiagnostic;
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
  const actions = (line: string, strict: boolean) => request([line], strict).map(({ title, edits }) => [title, clientApplies(line, edits)]);
  const braces = [[BRACES, "x: [{a: 1}]"]];
  const read = spyOn(core, "strictCoreError");
  try {
    // The read that tells so is one of the request's.
    expect(actions("x: [a: 1]", true)).toEqual(braces);
    expect(read.mock.calls).toEqual([["x: [a: 1]"], ["x: [{a: 1}]"]]);
    // No document is known whose action leaves its error, so the second reading is told here: the error stays
    // where its text went, has another place, or has another code. The first of them is no action.
    const stopped = core.strictCoreError("x: [a: 1]")!;
    const then = (code: typeof stopped.code, offset: number) => {
      read.mockImplementation(text => ({ ...stopped, ...(text === "x: [a: 1]" ? {} : { code, position: { line: 1, column: offset + 1, offset } }) }));
      return actions("x: [a: 1]", true);
    };
    expect(then("INVALID_FLOW_SYNTAX", 5)).toEqual([]);
    expect(then("INVALID_FLOW_SYNTAX", 4)).toEqual(braces);
    expect(then("UNSUPPORTED_YAML", 5)).toEqual(braces);
    read.mockImplementation(text => text === "x: [a: 1]" ? stopped : { ...stopped, position: "document" });
    expect(actions("x: [a: 1]", true)).toEqual(braces);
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
    expect(actions("x: [a: 1]", true)).toEqual([]);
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
  expect(checkLima('a: 1\na: "one\n  two"\n', true)).toMatchObject([{ code: "DUPLICATE_KEY", line: 2, column: 1 }]);
  expect(request(["a: 1", 'a: "one', '  two"'], true)).toEqual([]);
  const long = `a: "${"x".repeat(16384)}\n  y"\n`;
  expect(checkLima(long, false)).toMatchObject([
    { severity: "warning", code: "INVALID_QUOTE", line: 1, column: 4 }, { severity: "error", code: "RESOURCE_LIMIT", line: 1, column: 1 },
  ]);
  expect(request(["a: 1", "a: 2", 'b: "one', '  two"'], false)).toMatchObject([{ title: fix.title }]);
  // Strict mode refuses a wide space before the line break before it finds the quote open. That error names no form
  // and has no action. Non-strict mode has the action of the value, and strict mode reads what it leaves.
  expect(checkLima('b: "one\u00a0\n  two"\n', true)).toMatchObject([{ severity: "error", code: "UNSUPPORTED_YAML", line: 1, column: 1 }]);
  expect(checkLima('b: "one\u00a0\n  two"\n', true)[0].yamlDiagnostic).toBeUndefined();
  expect(request(['b: "one\u00a0', '  two"'], true)).toEqual([]);
  const wide = request(['b: "one\u00a0', '  two"'], false);
  expect(wide).toMatchObject([{ title: fix.title, finding: { severity: "warning", code: "INVALID_QUOTE", column: 4, length: 5 } }]);
  expect(clientApplies('b: "one\u00a0\n  two"', wide[0].edits)).toBe('b: "one\u00a0 two"');
  expect(checkLima('b: "one\u00a0 two"\n', true)).toEqual([]);
  // The action of non-strict mode is under the read-back as every other: one line would make a reference of the
  // dollar that ends a line and the brace that starts the next, so this value has no action in either mode.
  const opener = ['k: "a\u00a0', "  $\\", '  {missing}"'];
  expect(checkLima(opener.join("\n"), false)).toMatchObject([{ severity: "warning", code: "INVALID_QUOTE", column: 4 }]);
  for (const strict of [true, false]) expect(request(opener, strict)).toEqual([]);
});
