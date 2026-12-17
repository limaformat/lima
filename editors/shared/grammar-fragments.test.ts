import { expect, test } from "bun:test";
import {
  ARRAY_DASH,
  COMMENT,
  DOCUMENT_REFERENCE,
  DOUBLE_QUOTED_KEY,
  FLOW_MAPPING_KEY,
  KEY,
  MAPPING_KEY,
  PARTIAL_REFERENCE,
  PLAIN_BLOCK,
  PLAIN_FLOW,
  UNQUOTED_KEY,
  fragmentToJavaScript,
} from "./grammar-fragments.js";

const regExp = (fragment: string): RegExp =>
  new RegExp(fragmentToJavaScript(fragment), "u");
const whole = (fragment: string): RegExp => regExp(`^(?:${fragment})$`);

test("canonical grammar fragments cover keys and references", () => {
  expect(whole(UNQUOTED_KEY).test("site-name:en_1")).toBe(true);
  expect(whole(UNQUOTED_KEY).test("größe")).toBe(true);
  expect(whole(UNQUOTED_KEY).test("題名")).toBe(true);
  expect(whole(UNQUOTED_KEY).test("autor*in")).toBe(true);
  expect(whole(UNQUOTED_KEY).test("autor·in")).toBe(true);
  expect(whole(UNQUOTED_KEY).test("Autor/in")).toBe(true);
  expect(whole(UNQUOTED_KEY).test("\u0308mark")).toBe(false);
  expect(whole(UNQUOTED_KEY).test("*name")).toBe(false);
  expect(whole(UNQUOTED_KEY).test("·name")).toBe(false);
  expect(whole(UNQUOTED_KEY).test("/name")).toBe(false);
  expect(whole(DOUBLE_QUOTED_KEY).test('"say \\"hi\\""')).toBe(true);
  expect(whole(KEY).test("not a key")).toBe(false);
  expect(whole(DOCUMENT_REFERENCE).test("${site.title}")).toBe(true);
  expect(whole(DOCUMENT_REFERENCE).test("${größe}")).toBe(true);
  expect(whole(DOCUMENT_REFERENCE).test("${autor*in}")).toBe(true);
  expect(whole(DOCUMENT_REFERENCE).test("${Autor/in}")).toBe(true);
  expect(whole(PARTIAL_REFERENCE).test("$(people/alice.name)")).toBe(true);
  expect(whole(PARTIAL_REFERENCE).test("$(personen/zoë.name)")).toBe(true);
});

/** Lima §1 whitespace other than a space, a tab and the line breaks: text at every boundary. */
const WIDE = "\u000b\u000c\u00a0\u1680\u2000\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

test("only a space and a tab act as whitespace in structure", () => {
  for (const wide of WIDE) {
    const name = `U+${wide.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;
    expect(regExp(COMMENT).test(`value${wide}#note`), name).toBe(false);
    expect(regExp(MAPPING_KEY).test(`key${wide}: value`), name).toBe(false);
    expect(regExp(MAPPING_KEY).test(`key:${wide}value`), name).toBe(false);
    expect(regExp(MAPPING_KEY).exec(`-${wide}key: value`), name).toBeNull();
    expect(regExp(MAPPING_KEY).exec(`key: |${wide}`)?.[4], name).toBeUndefined();
    expect(regExp(ARRAY_DASH).test(`-${wide}item`), name).toBe(false);
    expect(regExp(`^${FLOW_MAPPING_KEY}`).test(`a${wide}: 1}`), name).toBe(false);
    expect(regExp(`^${FLOW_MAPPING_KEY}`).test(`a:${wide}1}`), name).toBe(false);
    // The character and a hash after it stay inside one plain slice.
    expect(whole(PLAIN_BLOCK).test(`a${wide}#b`), name).toBe(true);
    expect(whole(PLAIN_FLOW).test(`a${wide}#b`), name).toBe(true);
  }
  for (const padding of " \t") {
    expect(regExp(COMMENT).exec(`value${padding}#note`)?.[1]).toBe("#note");
    expect(regExp(MAPPING_KEY).exec(`-${padding}key${padding}:${padding}value`)?.slice(1, 3)).toEqual(["-", "key"]);
    expect(regExp(ARRAY_DASH).exec(`-${padding}item`)?.[1]).toBe("-");
    expect(whole(PLAIN_BLOCK).test(`a${padding}#b`)).toBe(false);
    expect(whole(PLAIN_BLOCK).test(`a${padding}b#c`)).toBe(true);
  }
  // A tokenizer ends its line with a line break, which no plain slice takes in.
  expect(regExp(PLAIN_BLOCK).exec("text\n")?.[0]).toBe("text");
  expect(regExp(PLAIN_FLOW).exec("text\r\n")?.[0]).toBe("text");
});

test("a # begins a comment at the start of a line or after a space or a tab", () => {
  const comment = (line: string) => regExp(COMMENT).exec(line)?.[1] ?? null;
  expect(comment("# note")).toBe("# note");
  expect(comment("  # note")).toBe("# note");
  expect(comment("value # note")).toBe("# note");
  expect(comment("value\t#note")).toBe("#note");
  expect(comment("value\u00a0#note")).toBeNull();
  expect(comment("value#text")).toBeNull();
  expect(comment(String.raw`value \#text`)).toBeNull();
  expect(comment("[a,#x]")).toBeNull();
  expect(comment("[a, #x]")).toBe("#x]");
  expect(comment("foo\u0085# c")).toBeNull();
});

test("entries take a space or a tab after the colon, and may hold a comment", () => {
  const entry = (line: string) => regExp(MAPPING_KEY).exec(line);
  expect(entry("title: Hello")?.[2]).toBe("title");
  expect(entry("title:\tHello")?.[2]).toBe("title");
  expect(entry("title:")?.[2]).toBe("title");
  expect(entry("title:\u00a0Hello")).toBeNull();
  expect(entry("title:Hello")).toBeNull();
  expect(entry("og:title: Hello")?.[2]).toBe("og:title");
  expect(entry("  - name: Alice")?.slice(1, 3)).toEqual(["-", "name"]);
  expect(entry("author: # who")?.[5]).toBe("# who");
  expect(entry("author:\t# who")?.[5]).toBe("# who");
  expect(entry("body: |")?.[4]).toBe("|");
  expect(entry("body: |\t ")?.[4]).toBe("|");
  expect(entry("body: |\u00a0")?.[4]).toBeUndefined();
  expect(entry("body: | # note")?.[4]).toBeUndefined();
  expect(entry("body: |-|")?.[4]).toBeUndefined();
  expect(entry("  - body: |-\t")?.[4]).toBe("|-");
  expect(entry("body: |- # note")?.[4]).toBeUndefined();
  expect(entry("body: |x")?.[4]).toBeUndefined();

  const item = (line: string) => regExp(ARRAY_DASH).exec(line);
  expect(item("- one")?.[1]).toBe("-");
  expect(item("-")?.[1]).toBe("-");
  expect(item("- # note")?.[2]).toBe("# note");
  expect(item("- |")?.[2]).toBeUndefined();
  expect(item("-x")).toBeNull();
  expect(item("---")).toBeNull();

  const flow = (text: string) => regExp(FLOW_MAPPING_KEY).exec(text);
  expect(flow("a: 1}")?.[1]).toBe("a");
  expect(flow("a:\t1}")?.[1]).toBe("a");
  expect(flow("a:}")).toBeNull();
  expect(flow("a: #x}")?.[3]).toBe("#x}");
});
