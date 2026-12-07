/** TextMate uses the RE2 subset of Oniguruma. Code point escapes are written `\x{…}`. */

/** Lima §3 names and §9.1 reference paths, using Oniguruma Unicode categories. */
const KEY_INITIAL = String.raw`[\p{L}\p{N}_]`;
const KEY_CHARACTER = String.raw`[\p{L}\p{M}\p{N}_:*\x{00B7}-]`;
export const UNQUOTED_KEY = `${KEY_INITIAL}${KEY_CHARACTER}*`;
const DOC_PATH = `${UNQUOTED_KEY}(?:\\.${UNQUOTED_KEY})*`;
const PARTIAL_NAME = `${KEY_INITIAL}[\\p{L}\\p{M}\\p{N}_:*/\\x{00B7}-]*`;
const PARTIAL_PATH = `${PARTIAL_NAME}(?:\\.${UNQUOTED_KEY})*`;

/** Contents of a §3.1 double-quoted key, excluding its delimiters. */
export const DOUBLE_QUOTED_KEY_BODY = String.raw`(?:\\.|[^"\\])*`;

export const SINGLE_QUOTED_KEY = String.raw`'(?:''|[^'])*'`;
export const DOUBLE_QUOTED_KEY = `"${DOUBLE_QUOTED_KEY_BODY}"`;
export const KEY = `${UNQUOTED_KEY}|${SINGLE_QUOTED_KEY}|${DOUBLE_QUOTED_KEY}`;

export const DOCUMENT_REFERENCE = String.raw`\$\{${DOC_PATH}\}`;
export const PARTIAL_REFERENCE = String.raw`\$\(${PARTIAL_PATH}\)`;

/** Lima §1 whitespace, ECMAScript's WhiteSpace and LineTerminator. */
const WHITESPACE_RANGES: readonly (readonly [number, number])[] = [
  [0x0009, 0x000d],
  [0x0020, 0x0020],
  [0x00a0, 0x00a0],
  [0x1680, 0x1680],
  [0x2000, 0x200a],
  [0x2028, 0x2029],
  [0x202f, 0x202f],
  [0x205f, 0x205f],
  [0x3000, 0x3000],
  [0xfeff, 0xfeff],
];

const codePoint = (value: number): string =>
  `\\x{${value.toString(16).toUpperCase().padStart(4, "0")}}`;

const WHITESPACE_CLASS = WHITESPACE_RANGES.map(([first, last]) =>
  first === last ? codePoint(first) : `${codePoint(first)}-${codePoint(last)}`,
).join("");
export const WHITESPACE = `[${WHITESPACE_CLASS}]`;

/** A comment to the end of its line: group 1 is the comment, group 2 its `#`. */
const COMMENT_BODY = "((#).*)";

/** Whitespace introducing a comment stays outside the comment scope. */
export const COMMENT = `(?:^|${WHITESPACE})${COMMENT_BODY}`;

/** §5.1. Only a mapping key can introduce a block scalar. */
const VALUE_START = `(?:(\\|-?)${WHITESPACE}*$|${COMMENT_BODY})?`;
export const MAPPING_KEY = `^ *(?:(-)${WHITESPACE}+)?(${KEY})${WHITESPACE}*(:)(?:$|[ \\t]${WHITESPACE}*${VALUE_START})`;
export const ARRAY_DASH = `^ *(-)(?:$|${WHITESPACE}+${COMMENT_BODY}?)`;
export const FLOW_MAPPING_KEY = `(${KEY})${WHITESPACE}*(:)[ \\t]${WHITESPACE}*${COMMENT_BODY}?`;
export const FLOW_MAPPING_START = `(\\{)${WHITESPACE}*(?:${FLOW_MAPPING_KEY})?`;
export const FLOW_MAPPING_NEXT = `(,)${WHITESPACE}*(?:${FLOW_MAPPING_KEY})?`;

/**
 * §4.1. Read plain text as a single slice so a quote within it cannot
 * open a string. After whitespace a hash belongs to the comment rule.
 * In flow, keep a reference's closing brace within the slice.
 */
function plainSlice(delimiters: string): string {
  const atom = delimiters ? `${DOCUMENT_REFERENCE}|` : "";
  const unit = `(?:${atom}[^${WHITESPACE_CLASS}${delimiters}])`;
  const afterGap = `(?:${atom}[^${WHITESPACE_CLASS}${delimiters}#])`;
  return `${unit}+(?:${WHITESPACE}+${afterGap}${unit}*)*`;
}
export const PLAIN_BLOCK = plainSlice("");
export const PLAIN_FLOW = plainSlice(String.raw`,\]}`);

/** §6. The grammar applies these patterns to one complete scalar slice. */
export const NULL = "(?:null|~)$";
export const BOOLEAN = "(?:true|false)$";
export const DATE = String.raw`[0-9]{4}-[0-9]{2}-[0-9]{2}(?:T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?(?:Z|[+-][0-9]{2}:[0-9]{2}))?$`;
export const NUMBER = String.raw`-?(?:(?:0|[1-9][0-9]*)(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$`;

/** A fragment as the source of a JavaScript RegExp with the `u` flag, which writes a code point `\u{…}`. */
export function fragmentToJavaScript(fragment: string): string {
  return fragment.replaceAll("\\x{", "\\u{");
}
