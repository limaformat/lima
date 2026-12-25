import { expect, test } from "bun:test";
import { check, type LimaFinding } from "./diagnostics.js";
import { editRanges, findingRanges } from "./finding-range.js";

function finding(overrides: Partial<LimaFinding> = {}): LimaFinding {
  return {
    severity: "error",
    line: 2,
    column: 3,
    code: "TEST",
    message: "test finding",
    ...overrides,
  };
}

test("maps one-based findings and a line offset to a zero-based range", () => {
  const [range] = findingRanges([finding({ length: 4 })], 1, (line) => {
    expect(line).toBe(2);
    return "x".repeat(10);
  });
  expect(range).toEqual({
    start: { line: 2, character: 2 },
    end: { line: 2, character: 6 },
  });
});

test("uses the rest of the line when a finding has no token length", () => {
  expect(findingRanges([finding()], 0, () => "x".repeat(10))).toEqual([{
    start: { line: 1, character: 2 },
    end: { line: 1, character: 10 },
  }]);
});

test("clamps columns to the supplied line length", () => {
  expect(
    findingRanges([finding({ column: 20, length: 5 })], 0, () => "xxxx"),
  ).toEqual([{
    start: { line: 1, character: 4 },
    end: { line: 1, character: 4 },
  }]);
});

test("converts codepoint columns to UTF-16 around astral characters", () => {
  const text = 'greeting: "🚀🚀" # bad';
  expect(
    findingRanges([finding({ line: 1, column: 16, length: 1 })], 0, () => text),
  ).toEqual([{
    start: { line: 0, character: 17 },
    end: { line: 0, character: 18 },
  }]);
});

test("an unresolved token with an astral letter ends at its closing brace", () => {
  const text = "a: 😀 ${𐐀} tail";
  const [unresolved] = check(text, { ignoreUnresolvedReferences: false });
  expect(unresolved.message).toBe('Lima: unresolved reference: "${𐐀}" at line 1');
  expect(findingRanges([unresolved], 1, () => text)).toEqual([{
    start: { line: 1, character: 6 },
    end: { line: 1, character: 11 },
  }]);
});

/** The range of one finding by itself: every code point before its column, counted from the start of the line. */
function referenceRange(finding: LimaFinding, lineOffset: number, text: string) {
  const line = Math.max(0, finding.line - 1 + lineOffset);
  const start = [...text].slice(0, finding.column - 1).join("").length;
  const end = finding.length === undefined ? text.length : Math.min(text.length, start + finding.length);
  return { start: { line, character: start }, end: { line, character: end } };
}

test("a line with many findings is fetched once, and each finding keeps its place and its range", () => {
  for (const count of [256, 512, 1024]) {
    // Every token is unresolved; an astral letter before each keeps columns and UTF-16 offsets apart.
    const tokens = Array.from({ length: count }, (_, index) => `𐐀 \${k${index}}`);
    const lines = ["first: ${missing}", `many: ${tokens.join(" ")}`, "last: ${absent} and ${gone}"];
    const findings = check(lines.join("\n"), { strict: false, ignoreUnresolvedReferences: false });
    expect(findings.map((found) => found.code)).toEqual(new Array(count + 3).fill("UNRESOLVED_REFERENCE"));

    // Not in the order of their columns, as a reader is free to report them.
    const shuffled = [...findings].reverse();
    const fetched: number[] = [];
    const ranges = findingRanges(shuffled, 3, (line) => {
      fetched.push(line);
      return lines[line - 3];
    });
    expect(fetched.sort((a, b) => a - b)).toEqual([3, 4, 5]);
    expect(ranges).toEqual(shuffled.map((found) => referenceRange(found, 3, lines[found.line - 1])));
    const [first] = ranges.filter((_, index) => shuffled[index].line === 2);
    expect(lines[1].slice(first.start.character, first.end.character)).toMatch(/^\$\{k\d+\}$/);
  }
});

test("the spans of edits become ranges of the document, each line of the text passed once", () => {
  // Offsets in UTF-16 code units of the Lima text, whose first line is the second of the document.
  const text = 'a: "😀\r\n  b"\rc: [k: v]\n';
  const starts = [0, 8, 13, 23];
  const at = (search: string) => text.indexOf(search);
  expect(editRanges([
    { start: at('"'), end: at("\rc") }, { start: at("k"), end: at("k") }, { start: at("]"), end: at("]") },
    { start: text.length, end: text.length },
  ], 1, starts)).toEqual([
    { start: { line: 1, character: 3 }, end: { line: 2, character: 4 } },
    { start: { line: 3, character: 4 }, end: { line: 3, character: 4 } },
    { start: { line: 3, character: 8 }, end: { line: 3, character: 8 } },
    { start: { line: 4, character: 0 }, end: { line: 4, character: 0 } },
  ]);
  // An end at the start of a line is on that line, and one before its line break on the line before.
  expect(editRanges([{ start: 7, end: 8 }, { start: 8, end: 12 }], 0, starts)).toEqual([
    { start: { line: 0, character: 7 }, end: { line: 1, character: 0 } },
    { start: { line: 1, character: 0 }, end: { line: 1, character: 4 } },
  ]);
  // The lines are counted: each start is read as often for seven thousand edits as for one.
  let read = 0;
  const lines = 7000;
  const counted = new Proxy(Array.from({ length: lines }, (_, line) => 2 * line), {
    get(target, property, receiver) {
      if (typeof property === "string" && /^\d+$/.test(property)) read++;
      return Reflect.get(target, property, receiver);
    },
  });
  const ranges = editRanges(Array.from({ length: lines }, (_, line) => ({ start: 2 * line + 1, end: 2 * line + 1 })), 0, counted);
  expect(ranges.at(-1)).toEqual({ start: { line: lines - 1, character: 1 }, end: { line: lines - 1, character: 1 } });
  expect(read).toBeLessThanOrEqual(6 * lines);
});
