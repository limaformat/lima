// UTF-16 columns in the Markdown file. The astral character and CRLF distinguish them from code points and offsets.
export const yamlPage = [
  "\uFEFF---", "summary: >-", "  red  ", "  kite",
  'list: ["😀", a: True, part: "two"]',
  "date: 2024-01-01 10:00:00 +0100", "---", "body: [k: v]",
].join("\r\n");

export const yamlEdits = [
  { code: "UNSUPPORTED_YAML", title: "Use a literal block scalar", line: 1, character: 9, diagnosticEnd: 11,
    endLine: 4, endCharacter: 0, replacement: "|-\r\n  red  \r\n  ^^kite\r\n" },
  { code: "INVALID_FLOW_SYNTAX", title: "Write the item as a flow mapping", line: 4, character: 22, diagnosticEnd: 26,
    endLine: 4, endCharacter: 33, replacement: '{part: "two"}' },
  { code: "INVALID_DATE", title: "Use the ISO date-time", line: 5, character: 6, diagnosticEnd: 31,
    endLine: 5, endCharacter: 31, replacement: "2024-01-01T10:00:00+01:00" },
];

// A quoted value over several lines. Strict mode refuses the first with its own message and offers the same fix. The
// literal block scalar takes the padding after the closing quote with it, and an item of a sequence has no key for one.
export const quotedPage = [
  "---", 'title: "😀 one', '  two"  ', "text: 'one", "", "  it''s two'  ", "items:", '  - "one\\ttab', "", '    two"',
  "---", "body",
].join("\r\n");

export const quotedEdits = [
  { code: "INVALID_QUOTE", title: "Write the value on one line", line: 1, character: 7, diagnosticEnd: 14,
    endLine: 2, endCharacter: 6, replacement: '"😀 one two"' },
  { code: "INVALID_QUOTE", title: "Use a literal block scalar", line: 3, character: 6, diagnosticEnd: 10,
    endLine: 5, endCharacter: 14, replacement: "|-\r\n  one\r\n  it's two" },
  { code: "INVALID_QUOTE", title: "Write the value on one line", line: 7, character: 4, diagnosticEnd: 13,
    endLine: 9, endCharacter: 8, replacement: '"one\\ttab\\ntwo"' },
];

export const yamlPages = [{ page: yamlPage, edits: yamlEdits }, { page: quotedPage, edits: quotedEdits }];
