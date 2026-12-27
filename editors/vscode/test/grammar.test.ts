/**
 * Grammar smoke test: loads syntaxes/lima.tmLanguage.json through
 * vscode-textmate + vscode-oniguruma (the exact engine VS Code uses) and
 * asserts that representative Lima constructs get the scopes we expect.
 *
 *   bun test
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import * as oniguruma from "vscode-oniguruma";
import * as textmate from "vscode-textmate";
import { loadSuite } from "../../../corpus/runner/src/lima-2/suite.ts";
import { outline, parse, parseCore, LimaError } from "../../../js/src/index.ts";
import { limaDocumentText } from "../../shared/document-text.js";

const HERE = import.meta.dir;
const GRAMMAR = join(HERE, "..", "syntaxes", "lima.tmLanguage.json");
const INJECTION = join(HERE, "..", "syntaxes", "lima.markdown-injection.json");

const wasm = readFileSync(
  join(HERE, "..", "node_modules", "vscode-oniguruma", "release", "onig.wasm"),
);
const onigLib = oniguruma.loadWASM(wasm.buffer).then(() => ({
  createOnigScanner: (patterns: string[]) => new oniguruma.OnigScanner(patterns),
  createOnigString: (s: string) => new oniguruma.OnigString(s),
}));

const registry = new textmate.Registry({
  onigLib,
  loadGrammar: async (scopeName) => {
    const path = { "source.lima": GRAMMAR, "lima.frontmatter.injection": INJECTION }[
      scopeName
    ];
    return path ? textmate.parseRawGrammar(readFileSync(path, "utf8"), path) : null;
  },
});

type ScopedToken = [string, string[], number, number];

async function scopesFor(
  code: string,
  scopeName = "source.lima",
): Promise<ScopedToken[]> {
  const grammar = await registry.loadGrammar(scopeName);
  if (!grammar) throw new Error("grammar failed to load");
  const out: ScopedToken[] = [];
  let ruleStack = textmate.INITIAL;
  for (const line of code.split("\n")) {
    const r = grammar.tokenizeLine(line, ruleStack);
    for (const t of r.tokens) {
      const text = line.slice(t.startIndex, t.endIndex);
      out.push([text, t.scopes, t.startIndex, t.endIndex]);
    }
    ruleStack = r.ruleStack;
  }
  return out;
}

/** Does any emitted token whose text === `text` carry a scope matching `scope`? */
function has(
  tokens: ScopedToken[],
  text: string,
  scope: string,
): boolean {
  return tokens.some(
    ([t, scopes]) => t === text && scopes.some((s) => s.includes(scope)),
  );
}

function scopesAt(tokens: ScopedToken[], offset: number): string[] {
  const token = tokens.find(
    ([, , start, end]) => start <= offset && offset < end,
  );
  if (!token) throw new Error(`no TextMate token at UTF-16 offset ${offset}`);
  return token[1];
}

function carries(scopes: string[], scope: string): boolean {
  return scopes.some((candidate) => candidate.includes(scope));
}

const corpus = loadSuite(join(HERE, "../../..", "corpus")).cases;

test("Lima 2.0 corpus keys, comments and references have the parser's scopes", async () => {
  for (const { id, input } of corpus) {
    if (typeof input !== "string") continue;
    // The line grammar cannot determine block scalar ownership from indentation.
    if (/:[ \t]\s*\|\s*$/m.test(input)) continue;
    try { parseCore(input); }
    catch (error) {
      if (error instanceof LimaError) continue; // compare well-formed structural lines
      throw error;
    }
    const result = outline(input);
    if (result.diagnostics.some(d => d.code === "RESOURCE_LIMIT")) continue;
    const origin = input.startsWith("\uFEFF") ? 1 : 0;
    const expected = new Array<string | undefined>(input.length);
    for (const { span } of result.keys) {
      expected.fill("entity.name.tag.lima", origin + span.start.offset, origin + span.end.offset);
    }
    for (const span of result.comments) {
      expected.fill("comment.line.number-sign.lima", origin + span.start.offset, origin + span.end.offset);
    }
    for (const { kind, span } of result.references) {
      expected.fill(kind === "escape" ? "constant.character.escape.dollar.lima" : `variable.other.reference.${kind}.lima`, origin + span.start.offset, origin + span.end.offset);
    }
    let base = 0;
    for (const piece of input.split(/(\r\n|\r|\n)/)) {
      if (piece && !/^[\r\n]/.test(piece)) {
        const tokens = await scopesFor(piece);
        for (const [, stack, start, end] of tokens) {
          const scope = stack.find(s => s === "entity.name.tag.lima" || s === "comment.line.number-sign.lima" || s === "constant.character.escape.dollar.lima" || s.startsWith("variable.other.reference."));
          for (let offset = start; offset < Math.min(piece.length, end); offset++) {
            expect(scope, `${id} at ${base + offset}`).toBe(expected[base + offset]);
          }
        }
      }
      base += piece.length;
    }
  }
});

test("quoted values in the Lima 2.0 corpus include their delimiters and escaped characters", async () => {
  for (const { id, input, expect: outcomes } of corpus) {
    if (typeof input !== "string") continue;
    const entry = /^[\w-]+: (["'][^\r\n]*)[\r\n]*$/.exec(input);
    if (!entry || !("both" in outcomes) || !outcomes.both.result) continue;
    const line = input.trimEnd();
    const [comment] = outline(line).comments;
    const spelling = line.slice(line.indexOf(": ") + 2, comment?.start.offset).trimEnd();
    const tokens = await scopesFor(line);
    const start = line.indexOf(spelling);
    const scope = spelling[0] === "'" ? "string.quoted.single" : "string.quoted.double";
    for (let at = start; at < start + spelling.length; at++) {
      expect(carries(scopesAt(tokens, at), scope), id).toBe(true);
    }
  }
});

test("keys, comments, and the key/value colon", async () => {
  const t = await scopesFor("title: Hello # trailing\n# whole line\n");
  expect(has(t, "title", "entity.name.tag.lima")).toBe(true);
  expect(has(t, ":", "punctuation.separator.key-value.lima")).toBe(true);
  expect(t.some(([x, s]) => x.includes("trailing") && s.some((y) => y.includes("comment")))).toBe(true);
  expect(t.some(([x, s]) => x.includes("whole line") && s.some((y) => y.includes("comment")))).toBe(true);
});

test("Unicode and gendered keys use the key scope", async () => {
  const t = await scopesFor(
    "größe: German\n題名: Japanese\nautor*in: star\nautor·in: middle\nAutor/in: slash\n\u0308mark: no\n*star: no\n·middle: no\n/slash: no\n",
  );
  for (const key of ["größe", "題名", "autor*in", "autor·in", "Autor/in"]) {
    expect(has(t, key, "entity.name.tag.lima"), key).toBe(true);
  }
  for (const key of ["\u0308mark", "*star", "·middle", "/slash"]) {
    expect(has(t, key, "entity.name.tag.lima"), key).toBe(false);
  }
});

test("a # begins a comment at the start of a value or after a space or a tab", async () => {
  const t = await scopesFor(
    "color: #ff0000\nnote: text # trailing\n  # indented\n- # item\ntab:\t# after a tab\n",
  );
  for (const text of ["ff0000", " trailing", " indented", " item", " after a tab"]) {
    expect(
      t.some(([x, s]) => x.includes(text) && carries(s, "comment.line.number-sign.lima")),
      text,
    ).toBe(true);
  }
  // the whitespace before the # is not part of the comment
  expect(scopesAt(await scopesFor("note: text # c"), 10)).not.toContain(
    "comment.line.number-sign.lima",
  );
});

test("a # after any other character is text", async () => {
  for (const line of [
    "link: https://example.org/x#section",
    "lang: C#",
    "tight: hello#literal",
    'quoted: "x"#y',
    "nel: foo\u0085# c",
    "nbsp: x\u00a0#after-nbsp",
    "ideographic: x \u3000#after-a-space-and-U+3000",
    "\u3000# no comment line",
  ]) {
    const t = await scopesFor(line);
    expect(t.some(([, s]) => carries(s, "comment")), line).toBe(false);
  }
});

test("\\# stays text; a # after whitespace still begins a comment", async () => {
  const t = await scopesFor("escaped: hello\\#literal\nspaced: hello \\#literal #actual\n");
  expect(t.some(([x, s]) => x.includes("literal") && carries(s, "comment"))).toBe(false);
  expect(has(t, "#", "punctuation.definition.comment.lima")).toBe(true);
  expect(has(t, "actual", "comment.line.number-sign.lima")).toBe(true);
});

test("in a flow value, a # after , or [ is text, after a space a comment", async () => {
  const text = await scopesFor("k: [a,#x]\nj: [#x]\nm: {a: x#y}\n");
  expect(text.some(([, s]) => carries(s, "comment"))).toBe(false);
  expect(has(text, "]", "punctuation.definition.sequence.end.lima")).toBe(true);
  expect(has(text, "}", "punctuation.definition.mapping.end.lima")).toBe(true);

  const sequence = await scopesFor("k: [a, #x]\nnext: 1\n");
  expect(has(sequence, "#", "punctuation.definition.comment.lima")).toBe(true);
  expect(has(sequence, "x]", "comment.line.number-sign.lima")).toBe(true);
  // the unclosed sequence ends with its line, so the next line is an entry
  expect(sequence.find(([x]) => x === "next")?.[1]).toEqual([
    "source.lima",
    "entity.name.tag.lima",
  ]);

  const mapping = await scopesFor("m: {a: x #y}\nn: {b: #z}\n");
  expect(has(mapping, "y}", "comment.line.number-sign.lima")).toBe(true);
  expect(has(mapping, "z}", "comment.line.number-sign.lima")).toBe(true);
  expect(has(mapping, "b", "entity.name.tag.lima")).toBe(true);
});

test("a tab after the colon separates key and value; other whitespace does not", async () => {
  const t = await scopesFor('title:\tHello\n"quoted key":\tx\nflow: {a:\tb}\n');
  for (const key of ["title", '"quoted key"', "a"]) {
    expect(has(t, key, "entity.name.tag.lima"), key).toBe(true);
  }
  const nbsp = await scopesFor("title:\u00a0Hello\nflow: {a:b}\n");
  expect(has(nbsp, "title", "entity.name.tag.lima")).toBe(false);
  expect(has(nbsp, "a", "entity.name.tag.lima")).toBe(false);
});

test("whitespace other than a space and a tab is text, as the parser reads it in recovery", async () => {
  const KEY = "entity.name.tag.lima";
  const COMMENT = "comment.line.number-sign.lima";
  const DASH = "punctuation.definition.list.begin.lima";
  // Each document with the text of every list dash that the parser reads as one.
  const documents: [string, string[]][] = [
    ["t: a\u00a0#b", []],
    ["-\u00a0x", []],
    ["s:\n  -\u00a0x\n  - y", ["-"]],
    ["s:\n  -\u00a0k: v", []],
    ["s:\n  - k:\u00a0# note", ["-"]],
    ["name\u00a0: hill", []],
    ["\u00a0k: 3", []],
    ["k:\u00a0v", []],
    ["x: {a\u00a0: 1, b:\u00a02}", []],
    ["k: [a,\u00a0#x]", []],
    ["t: a \u00a0#b", []],
    ["t: \u00a0#b", []],
    ["t: a\u00a0 #b", []],
    ["t: a\u000b#b", []],
    ["\u3000# note\na: 1 # note", []],
    ['k: \u00a0"q" # c', []],
    ["s:\n  - \u2003# no comment", ["-"]],
  ];
  for (const [document, dashes] of documents) {
    const read = outline(document);
    const expected = new Array<string | undefined>(document.length);
    for (const span of read.comments) expected.fill(COMMENT, span.start.offset, span.end.offset);
    const keys = new Array<boolean>(document.length).fill(false);
    for (const { span } of read.keys) keys.fill(true, span.start.offset, span.end.offset);

    const found: string[] = [];
    let base = 0;
    for (const line of document.split("\n")) {
      for (const [text, stack, start, end] of await scopesFor(line)) {
        if (stack.includes(DASH)) found.push(text);
        for (let offset = start; offset < Math.min(line.length, end); offset++) {
          const at = `${JSON.stringify(document)} at ${base + offset}`;
          // A comment is exactly where the parser reads one, and a key nowhere else than in a key it reads.
          expect(stack.find((scope) => scope === COMMENT), at).toBe(expected[base + offset]);
          if (stack.includes(KEY)) expect(keys[base + offset], at).toBe(true);
          expect(stack.some((scope) => scope.startsWith("string.quoted")), at).toBe(false);
        }
      }
      base += line.length + 1;
    }
    expect(found, JSON.stringify(document)).toEqual(dashes);
  }
  // The two readings this guards: data after U+00A0 is no comment, and a dash before it starts no item.
  expect(parse("t: a\u00a0#b\ns:\n  -\u00a0x", { strict: false })).toEqual({ __proto__: null, t: "a\u00a0#b", s: null });
});

test("key: # note is a key with a comment, and its block follows", async () => {
  const t = await scopesFor("author: # who wrote it\n  name: Alice\nlist: # items\n- one\n");
  expect(has(t, "author", "entity.name.tag.lima")).toBe(true);
  expect(has(t, "#", "punctuation.definition.comment.lima")).toBe(true);
  expect(has(t, " who wrote it", "comment.line.number-sign.lima")).toBe(true);
  expect(has(t, "name", "entity.name.tag.lima")).toBe(true);
  expect(has(t, "list", "entity.name.tag.lima")).toBe(true);
  expect(has(t, " items", "comment.line.number-sign.lima")).toBe(true);
  expect(has(t, "-", "punctuation.definition.list.begin.lima")).toBe(true);
});

test("a # inside a quoted string stays literal; one after the closing quote and a space is a comment", async () => {
  const t = await scopesFor(
    'quoted-hash: "hello#not-a-comment"\nquoted-then-comment: "hello#literal" #outer\n',
  );
  expect(
    t.some(
      ([x, s]) =>
        x.includes("#not-a-comment") &&
        s.some((y) => y.includes("string.quoted.double")) &&
        !s.some((y) => y.includes("comment")),
    ),
  ).toBe(true);
  expect(
    t.some(([x, s]) => x.includes("outer") && s.some((y) => y.includes("comment"))),
  ).toBe(true);
});

test("a string ends with its line when it does not close", async () => {
  const t = await scopesFor('a: "open\nb: [\'x, y\nc: 1\n');
  expect(has(t, "b", "entity.name.tag.lima")).toBe(true);
  expect(has(t, "c", "entity.name.tag.lima")).toBe(true);
  expect(has(t, "1", "constant.numeric.lima")).toBe(true);
});

test("keys of object items, and their block scalars, are highlighted", async () => {
  const t = await scopesFor("items:\n  - name: Alice\n    body: |\n      text\n  - | \n");
  expect(has(t, "name", "entity.name.tag.lima")).toBe(true);
  expect(has(t, "body", "entity.name.tag.lima")).toBe(true);
  expect(
    t.filter(([x, s]) => x === "|" && carries(s, "keyword.operator.block-scalar.lima")),
  ).toHaveLength(1);
  expect(
    t.filter(([x, s]) => x === "-" && carries(s, "punctuation.definition.list.begin.lima")),
  ).toHaveLength(2);
});

test("scalars: bool, null, number, date", async () => {
  const t = await scopesFor(
    "a: true\nb: null\nc: -12.5e3\nd: 2026-08-12\ne: 2026-08-12T09:00:00Z\nf: 11.08.2026\ng: 2026-08-12T09:00Z\n",
  );
  expect(has(t, "true", "constant.language.boolean.lima")).toBe(true);
  expect(has(t, "null", "constant.language.null.lima")).toBe(true);
  expect(has(t, "-12.5e3", "constant.numeric.lima")).toBe(true);
  expect(has(t, "2026-08-12", "constant.other.date.lima")).toBe(true);
  expect(has(t, "2026-08-12T09:00:00Z", "constant.other.date.lima")).toBe(true);
  expect(has(t, "2026-08-12T09:00Z", "constant.other.date.lima")).toBe(false);
  expect(has(t, "11.08.2026", "constant.other.date.lima")).toBe(false);
});

test("Unicode ${document} and $(partial) tokens are references", async () => {
  const t = await scopesFor(
    "a: ${title}\nb: Hello ${first.name}!\nc: $(author.name)\nd: $(persons/alice.city)\ne: ${größe}\nf: ${autor*in}\ng: $(personen/zoë.name)\nh: ${Autor/in}\n",
  );
  expect(has(t, "${title}", "variable.other.reference.document.lima")).toBe(true);
  expect(has(t, "${first.name}", "variable.other.reference.document.lima")).toBe(true);
  expect(has(t, "$(author.name)", "variable.other.reference.partial.lima")).toBe(true);
  expect(has(t, "$(persons/alice.city)", "variable.other.reference.partial.lima")).toBe(true);
  expect(has(t, "${größe}", "variable.other.reference.document.lima")).toBe(true);
  expect(has(t, "${autor*in}", "variable.other.reference.document.lima")).toBe(true);
  expect(has(t, "$(personen/zoë.name)", "variable.other.reference.partial.lima")).toBe(true);
  expect(has(t, "${Autor/in}", "variable.other.reference.document.lima")).toBe(true);
});

test("References 1.0 ($key)/(%key) are NOT highlighted as references", async () => {
  const t = await scopesFor("a: ($key)\nb: (%partial)\n");
  expect(has(t, "($key)", "variable.other.reference")).toBe(false);
  expect(has(t, "(%partial)", "variable.other")).toBe(false);
});

test("source reference tokens are highlighted inside single and double quotes", async () => {
  const t = await scopesFor('a: "see ${title} \\u0024{hidden}"\n' + "b: ['$(part) $${escaped}']\n");
  expect(has(t, "${title}", "variable.other.reference.document.lima")).toBe(true);
  expect(has(t, "$(part)", "variable.other.reference.partial.lima")).toBe(true);
  expect(has(t, "$$", "constant.character.escape.dollar.lima")).toBe(true);
  expect(has(t, "${escaped}", "variable.other.reference.document.lima")).toBe(false);
  expect(t.some(([x, s]) => x.includes("${title}") && s.some((y) => y.includes("string.quoted.double")))).toBe(true);
});

test("only complete keyed | and |- headers get the block scalar scope", async () => {
  const scope = "keyword.operator.block-scalar.lima";
  for (const header of ["|", "|-"]) {
    const tokens = await scopesFor(`one: ${header}\ntwo:  ${header}\nfour:    ${header}\ntab:\t ${header}\ntrailing: ${header} \t\n`);
    expect(tokens.filter(([text, scopes]) => text === header && carries(scopes, scope))).toHaveLength(5);
    // Wide whitespace is text, so the value is a string and no header.
    for (const value of [`${header}\u00a0`, `\u00a0${header}`]) {
      const wide = await scopesFor(`text: ${value}\n  body\n`);
      expect(wide.some(([, scopes]) => carries(scopes, scope)), JSON.stringify(value)).toBe(false);
    }
    const commented = await scopesFor(`body: ${header} # note\n`);
    expect(has(commented, " note", "comment.line.number-sign.lima")).toBe(true);
    expect(commented.some(([, scopes]) => carries(scopes, scope))).toBe(false);
  }
  for (const value of ["|x", "|+", "|2", "|-2", ">", ">-"]) {
    const tokens = await scopesFor(`text: ${value}\n`);
    expect(tokens.some(([, scopes]) => carries(scopes, scope))).toBe(false);
  }
});

test("scalars match whole words only", async () => {
  for (const line of [
    "a: plain 42",
    "a: non-null",
    "b: true-ish",
    "c: version 1.2.3",
    "d: pages 10-20",
    "e: x~",
    "f: v1",
  ]) {
    const t = await scopesFor(line);
    expect(t.some(([, s]) => carries(s, "constant")), line).toBe(false);
  }
  const flow = await scopesFor("g: [10,20]\nh: [-5,-6]\n");
  for (const number of ["10", "20", "-5", "-6"]) {
    expect(has(flow, number, "constant.numeric.lima"), number).toBe(true);
  }
});

test("a scalar is a whole word of word characters, . and -", async () => {
  // a number with an exponent, a sign or a fraction, and a boolean, each whole
  for (const [line, text, scope] of [
    ["k: 1e-3", "1e-3", "constant.numeric.lima"],
    ["k: .5", ".5", "constant.numeric.lima"],
    ["k: -.5", "-.5", "constant.numeric.lima"],
    ["k: 1.5e10", "1.5e10", "constant.numeric.lima"],
    ["k: -1e3", "-1e3", "constant.numeric.lima"],
    ["k: 1e+3", "1e+3", "constant.numeric.lima"],
    ["k: -1e+3", "-1e+3", "constant.numeric.lima"],
    ["k: true", "true", "constant.language.boolean.lima"],
  ]) {
    const t = await scopesFor(line);
    expect(has(t, text, scope), line).toBe(true);
  }
  // a word that goes on after a scalar's shape, or holds one inside, is a string
  for (const line of [
    "k: 1.", "k: true-", "k: null.", "k: 42-x", "k: 1.5GB", "k: v1.2", "k: x.5", "k: [1.]",
    "k: 1e+3.", "k: 1e+3-", "k: 1E+3x", "k: 1e-3-",
  ]) {
    const t = await scopesFor(line);
    expect(t.some(([, s]) => carries(s, "constant")), line).toBe(false);
  }
  const closed = await scopesFor("k: [1.]");
  expect(has(closed, "]", "punctuation.definition.sequence.end.lima")).toBe(true);
});

test("^^ continuation marker at line start", async () => {
  for (const line of ["  ^^second", "  ^^^^text"]) {
    const t = await scopesFor(`text: |\n  first\n${line}\n`);
    expect(has(t, "^^", "keyword.operator.line-continuation.lima")).toBe(true);
  }
  // The marker follows the body's indentation, which is spaces.
  for (const line of ["  \u00a0^^second", "\t^^second", "  x^^second"]) {
    const other = await scopesFor(`text: |\n  first\n${line}\n`);
    expect(other.some(([, s]) => carries(s, "keyword.operator.line-continuation.lima")), JSON.stringify(line)).toBe(false);
  }
});

test("double-quoted escapes: valid vs unknown", async () => {
  const t = await scopesFor('a: "ok \\n \\u00e9 \\\\ bad \\q"\n');
  expect(has(t, "\\n", "constant.character.escape.lima")).toBe(true);
  expect(has(t, "\\u00e9", "constant.character.escape.lima")).toBe(true);
  expect(has(t, "\\q", "invalid.illegal.unknown-escape.lima")).toBe(true);
});

test("flow sequence and flow mapping", async () => {
  const t = await scopesFor("a: [1, two, ${r}]\nb: {x: 1, y: two}\n");
  expect(has(t, "[", "punctuation.definition.sequence.begin.lima")).toBe(true);
  expect(has(t, "]", "punctuation.definition.sequence.end.lima")).toBe(true);
  expect(has(t, "{", "punctuation.definition.mapping.begin.lima")).toBe(true);
  expect(has(t, "${r}", "variable.other.reference.document.lima")).toBe(true);
  expect(has(t, "x", "entity.name.tag.lima")).toBe(true);
});

test("an apostrophe inside an unquoted value does not open a string", async () => {
  const t = await scopesFor(
    "tagline: leaving out much of YAML's broader grammar.\nnext: still fine\n",
  );
  // nothing on either line should be scoped as a single-quoted string
  expect(t.some(([, s]) => s.some((y) => y.includes("string.quoted.single")))).toBe(false);
  expect(has(t, "next", "entity.name.tag.lima")).toBe(true);
});

test("a genuine single-quoted value still highlights", async () => {
  const t = await scopesFor("a: 'hello world'\nb: [x, 'y']\n");
  expect(t.some(([x, s]) => x.includes("hello world") && s.some((y) => y.includes("string.quoted.single")))).toBe(true);
  expect(has(t, "y", "string.quoted.single")).toBe(true);
});

test("block sequence dash", async () => {
  const t = await scopesFor("items:\n  - one\n  - two\n");
  expect(has(t, "-", "punctuation.definition.list.begin.lima")).toBe(true);
});

test("Markdown front matter reads Lima 2.0 as a .lima file does", async () => {
  // Without VS Code's Markdown grammar, the injection grammar stands alone:
  // its rule for the front matter block is what VS Code injects.
  const t = await scopesFor(
    "---\nlink: https://example.org/x#top\nauthor: # who\n  name: Alice\ntitle:\tHello\n---\nnot: front matter\n",
    "lima.frontmatter.injection",
  );
  expect(t.some(([x, s]) => x.includes("top") && carries(s, "comment"))).toBe(false);
  expect(has(t, " who", "comment.line.number-sign.lima")).toBe(true);
  for (const key of ["link", "author", "name", "title"]) {
    expect(has(t, key, "entity.name.tag.lima"), key).toBe(true);
  }
  expect(has(t, "not", "entity.name.tag.lima")).toBe(false);
});

test("the injection opens front matter where the diagnostics adapter does, after at most one byte order mark", async () => {
  const opened: [boolean, boolean][] = [];
  for (const marks of ["", "\uFEFF", "\uFEFF\uFEFF"]) {
    const markdown = `${marks}---\ntitle: Hello\n---\n# Post\n`;
    const t = await scopesFor(markdown, "lima.frontmatter.injection");
    opened.push([
      t.some(([text, scopes]) => text === "title" && carries(scopes, "meta.embedded.block.lima")),
      limaDocumentText("markdown", markdown, undefined, { configuredReader: "yaml", strict: true })?.kind === "lima",
    ]);
  }
  expect(opened).toEqual([[true, true], [true, true], [false, false]]);
});

test("adjacent fences in Markdown hold no front matter, and the text after them is not Lima", async () => {
  const t = await scopesFor("---\n---\nBody: text\n---\n", "lima.frontmatter.injection");
  expect(t.filter(([text]) => text === "---").map(([, scopes]) => scopes.at(-1))).toEqual([
    "punctuation.definition.frontmatter.begin.lima",
    "punctuation.definition.frontmatter.end.lima",
    "lima.frontmatter.injection",
  ]);
  expect(t.some(([, scopes]) => carries(scopes, "meta.embedded.block.lima"))).toBe(false);
  expect(has(t, "Body", "entity.name.tag.lima")).toBe(false);
});
