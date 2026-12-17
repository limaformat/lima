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
