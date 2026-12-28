import type { LimaText } from "../document-text.js";

interface ReaderCase {
  name: string;
  text: string;
  code: string;
  yaml: string;
  yamlSyntax?: string;
  lima?: string;
  fix?: { title: string; text: string };
}

export const readerCases: readonly ReaderCase[] = [
  {
    name: "folded block",
    text: "body: >-\n  red\n  kite\n",
    code: "UNSUPPORTED_YAML",
    yaml: "Keep the folded block or quote its folded text to preserve the value for YAML",
    lima: "Use a mapping key with | or |- for multiline text and ^^ to join lines",
    fix: { title: "Use a literal block scalar", text: "body: |-\n  red\n  ^^kite\n" },
  },
  {
    name: "unsupported block-scalar header",
    text: "body: |+\n",
    code: "UNSUPPORTED_YAML",
    yaml: "Quote the intended text, or use | or |- under a mapping key",
    lima: "Use a mapping key with | or |- for multiline text and ^^ to join lines",
  },
  {
    name: "compact-offset date",
    text: "date: 2024-01-01 10:00:00 +0100\n",
    code: "INVALID_DATE",
    yaml: "Keep the compact offset or quote the original text to preserve the YAML string",
    lima: "Lima's spelling is 2024-01-01T10:00:00+01:00",
    fix: { title: "Use the ISO date-time", text: "date: 2024-01-01T10:00:00+01:00\n" },
  },
  {
    name: "lint/yaml-refused-plain",
    text: "value: a: b\n",
    code: "lint/yaml-refused-plain",
    yaml: 'YAML refuses the plain value "a: b". Quote the value so Lima and YAML both read it as text',
    yamlSyntax: "Nested mappings are not allowed in compact mappings",
  },
  {
    name: "lint/caret-join",
    text: "body: |-\n  red\n  ^^kite\n",
    code: "lint/caret-join",
    yaml: "Lima uses ^^ to join lines in a literal block. YAML keeps the carets and the line break. Use a quoted value if Lima and YAML need to read the same text",
  },
  {
    name: "lint/typed-key",
    text: "true: value\n",
    code: "lint/typed-key",
    yaml: 'YAML reads the key "true" as a boolean. Quote the key to keep it as text in typed mappings under the YAML 1.2 core schema. JavaScript objects use string keys',
  },
];

export const frontMatterPage = (text: string) => `---\n${text}---\nbody\n`;
export const foldedWithLaterRecovery = "description: >-\n  red\n  kite\nlater: True\n";
export const referenceAfterRecovery = "title: T\n" + foldedWithLaterRecovery + "ref: ${title}\n";

export function standaloneLima(text: string, strict: boolean): LimaText {
  return { kind: "lima", text, lineOffset: 0, reader: "lima", strict };
}
