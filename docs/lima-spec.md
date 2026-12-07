# Lima 2.0

**Status:** Draft · **Version:** 2.0.0

Lima is a language for front matter. This document specifies its Core reader and its References facility. A Core implementation reads document text. A full implementation also resolves references to document values and caller-supplied values. Both implement the same language version.

## 1. Values and source coordinates

A **document** is the Unicode text between the front matter delimiters. The caller removes the delimiters. Each character must be a Unicode scalar value. UTF-8 is the byte encoding. Bindings whose string type can represent ill-formed text must reject it.

A **mapping** associates distinct string keys with values. A **sequence** (array) is an ordered list of values. A **scalar** is a string, integer, float, boolean, null, or **UTC Instant** (a point on the UTC timeline at whole-second precision). A value is a scalar, a mapping or a sequence. The document root is a mapping. Mapping order and object identity have no meaning. Strings and keys are sequences of code points, compared exactly, without Unicode normalisation or case folding.

A **physical line** ends at CRLF, CR, LF or end of input. The first three each count as one line break. A **position** is a line number and a **column**, both one-based. The column of a character is one plus the number of Unicode code points before it on its physical line. A tab and a supplementary character each occupy one column. An **offset** within a line is its column minus one. Indentation comparisons below use offsets.

**Whitespace** comprises U+0009, U+000A–U+000D, U+0020, U+00A0, U+1680, U+2000–U+200A, U+2028, U+2029, U+202F, U+205F, U+3000 and U+FEFF. **Space** means U+0020. **Trim** removes whitespace at both ends of a slice. An **empty line** (also called a **blank line**) contains only whitespace, possibly none. A **comment line** has `#` as its first non-whitespace character. **Indentation** is the number of consecutive spaces at the beginning of a line.

**Block form** expresses a mapping or sequence by line position and indentation. **Flow form** expresses one on a single line using brackets or braces. A **block scalar** is a string drawn from the lines following a mapping value written with `|`.

An **entry** is a key and separator (§3) followed by its value. An entry with an empty inline value after comment removal and trimming is **bare**. An **item** in block form begins with a dash followed by whitespace or line end. An **object item** is a mapping with its first entry on the dash line. A **structural line** is a nonblank, non-comment line outside a block scalar body. Its content begins immediately after its indentation. An **other line** is a structural line that supplies neither an entry nor an item.

A **partial** is a named value supplied by the caller (§8). A **reference** is a token selecting a document or partial value. An **edge** is one lookup required by an active reference. Core reads these spellings as ordinary text.

## 2. Entry points and order of processing

```text
parseCore(input, {strict?, onWarning?}?) -> mapping
parse(input, {mode?, partials?, strict?, onWarning?}?) -> mapping
```

Names and the mechanism for reporting an error may follow binding conventions. For the same input and options, conforming readers produce the same abstract Lima value, warnings and selected error. Mappings at every level have only their own members (prototype-free objects in JavaScript). JavaScript represents numbers by `number` and instants by `Date` with zero milliseconds. Rust and Go represent an instant by a signed 64-bit count of seconds since the Unix epoch (`Instant.epoch_seconds` and `Instant.EpochSeconds` respectively). JSON represents an instant by the UTC string of §9.3.

Each omitted option takes its specified default. A typed binding must represent every option so that a zero-initialised options value gives all the defaults. For example, Go can expose `Lenient bool` with zero value `false` to request the default strict behaviour. The logical `strict` option is a boolean, default **true**. Strict mode rejects the conditions in §10. With `strict: false`, the same table gives the recovery or mandatory error. `onWarning` is an optional callback taking one structured diagnostic. A missing callback discards warning notifications. A reader must never send them to an implicit output channel. Installing a callback must have no effect on values, errors or limits.

A Core-only binding provides `parseCore`. A full binding provides both entry points. Bindings which previously provided `parseReferences` must retain it as a deprecated alias of `parse` throughout Lima 2.x, with identical behaviour. Editor operations such as `outline` are outside the parse contract.

Perform these phases in order. An error in a phase ends the call before the next phase. The procedures specify observable behaviour. Implementations may combine passes when the result, positions and order of diagnostics agree.

1. Check the call contract. The input type is string. The `parse` mode is `"references"` (default) or `"core"`. Reject an unknown mode, incorrectly typed declared options, or the presence of `partials` on `parse` with `mode: "core"`, even an empty set. A supplied options argument must be a record. In JavaScript, passing `undefined` as the entire options argument counts as omitting it. Within the record, an own option property is present even if its value is `undefined`. An explicitly supplied `partials` value in References mode must be a plain mapping (§8.1). Violations are binding argument errors without document fields. The direct `parseCore` entry point reads only its two declared options. Extra fields supplied to it by an untyped caller are ignored. Dispatch Core mode directly to the Core reader with the shared options. That path does no partial ingestion, token recognition, position tracking for References or resolution.
2. In References mode validate and copy **all** partials, including unused ones, by §8. The default set is empty.
3. Validate the original text. Report the first ill-formed character at its physical line, counting CRLF and CR even before normalisation. Then check original UTF-8 byte length (§7). Replace each physical line break with LF and remove trailing **spaces** from every line, including block scalar lines. Preserve all remaining characters and their physical positions. In particular a leading U+FEFF remains a character. Before a top-level key it prevents recognition, just as a leading U+00A0 does.
4. Count all lexically recognised top-level entries before parsing their values or reporting any errors in individual entries or lines. Count a line starting at offset zero with a §3 key and block separator, including a bare key at end of input. For this count recognise a delimited key by its boundaries before checking escapes or decoded length. Include every duplicate. If the count exceeds the limit, report it even if an earlier line has an invalid value, spelling or duplicate.
5. Read Core structure (§5), processing member keys before their values and siblings in source order. Determine ownership and member kind before interpreting a member. For a line or flow item that is skipped, perform only the lexical checks needed to skip it. Neither decode its key or value nor measure their lengths. Within an accepted entry's key, check spelling and quote boundaries, decode, check length, then check duplication. For a value use §§4–6, then check the length of any string produced. Complete a block scalar at its header before resuming the surrounding structure. Emit each prescribed warning as its recovery is applied. Stop at the first **local error**, a failure while reading an individual line, key or value in this phase. The input, byte and entry-count checks have already succeeded. Check the depth of the completed Core tree last, including when it contains no references.
6. For a Core call return that mapping. For a References call apply §9 to the surviving document members. Select **one** error from token and final-result failures together by §9.4. Otherwise return the resolved mapping.

For instance, 129 top-level entries win over an early duplicate. At 128 or fewer, an invalid escape on line 1 wins over an unrecognised line 2. A Core syntax error wins over an earlier unresolved reference. An invalid partial name wins even over ill-formed document text.

## 3. Keys, separators and quoted text

Grammar in this document is normative. If a grammar production and its procedure disagree, the procedure is authoritative. In the EBNF, juxtaposition means concatenation, `|` alternatives, `[ ]` an option, `{ }` repetition, and quoted terminals stand for their literal characters (backslash has no metasyntactic meaning). Named scanner terminals have the boundaries specified by their procedures. Grammar describes well-formed syntax. Range checks, ownership and recovery use the procedures, including on input outside the grammar.

```ebnf
W             = ? one whitespace character on a normalised line, excluding LF ? ;
gap           = { W } ;
tab           = ? U+0009 ? ;
digit         = "0" | nonzero ;
nonzero       = ? "1" through "9" ? ;
hex           = digit | ? ASCII A through F or a through f ? ;
initial       = ? Unicode 18.0.0 general category L or N ? | "_" ;
key-char      = initial | ? Unicode 18.0.0 general category M ? | ":" | "-" | "*" | "·" ;
name          = initial { key-char } ;
key           = name | quoted ;
sep           = ":" ( " " | tab ) ;
block-sep     = sep | ":" (? at physical end of line or input ?) ;
```

The literal `·` is U+00B7 MIDDLE DOT. Readers need category data for the exact Unicode Character Database version in the grammar. Unassigned, control and format characters have none of the listed categories. A quoted key may contain any representable string, including the empty string and a decoded newline. An empty unquoted key is invalid.

1. At the key's start, a leading quote opens a delimited key. Find its end on the same line by §3.1. In looking for the separator pass over that region. In all other key text a quote is ordinary. Take the **first** colon outside the region physically followed by space or tab, or, outside flow, ending the line. In a block item searching for an entry, stop at the start of an inline comment (§4). A physical `:` before U+00A0 fails the separator test even if a later trim removes the U+00A0.
2. Take the source before that colon and remove trailing `W`. The remaining slice must match the complete `key`. A quoted key must end with its closing quote. All contexts allow whitespace between key and colon. Only a flow-item or dash prefix can supply padding before a key in addition to block indentation. Thus `a:b: c` has key `a:b`, `'a ' : b` has key `a `, and `:` alone has no key. The entry `42: x` has the string key `42`.
3. Decode a quoted key exactly as a quoted value. Keep the spelling of an unquoted key. Check every decoded key at every mapping level against §7. A second or later occurrence of the same decoded key in **that mapping** is a duplicate, even between the first key after a dash and a later sibling. In non-strict mode parse each occurrence and replace the old member with the new one. References sees the last value.

### 3.1 Quote scanner and decoder

```ebnf
quoted        = single | double ;
single        = "'" { "''" | ? character other than apostrophe or LF ? } "'" ;
double        = '"' { escape | ? character other than double quote, backslash or LF ? } '"' ;
backslash     = ? U+005C ? ;
escape        = backslash ( backslash | '"' | "/" | "n" | "r" | "t" | "b" | "f"
                          | "x" hex hex | "u" hex4 | "U" hex4 hex4 ) ;
hex4          = hex hex hex hex ;
```

1. Start immediately after the opening delimiter. In single quotes, pass over each pair `''` together. The first unpaired apostrophe closes the region. All backslashes are literal. In double quotes, pass over a backslash and the following character together when locating the closing delimiter. The first remaining `"` closes the region. End of line ends the scan even with a pending backslash.
2. Decode only a complete quoted slice. Remove its outer delimiters. In a single-quoted slice emit one apostrophe per pair. In a double-quoted slice read escapes from left to right. `\\`, `\"` and `\/` emit the second character. `\n`, `\r`, `\t`, `\b` and `\f` emit U+000A, 000D, 0009, 0008 and 000C respectively. All other ordinary content is copied without trimming, comment removal or coercion.
3. After `\x`, `\u` or `\U` consume respectively up to two, four or eight consecutive hex digits. Exactly that many must be present and the number must be a Unicode scalar value (at most U+10FFFF, outside U+D800–U+DFFF). Any scalar in range fits the eight-digit form. Each escape stands on its own. Two surrogate escapes never combine. For other unknown escapes consume the backslash and following character. On an invalid escape strict mode reports it, and non-strict mode copies the consumed spelling unchanged and continues decoding. This applies equally to keys and values.

## 4. Inline values

### 4.1 Scanning a physical slice

Apply this procedure once to the whole value after an entry separator or item prefix. For an object item first identify its key under §§3 and 5.2. Retain the source slices, including whitespace after colons inside flow collections.

1. At a block mapping entry (including an object item's key), trim the raw value to **test** for exactly `|`. If it matches, read §5.3 immediately. No other context takes a block scalar body. Thus `k: |` followed by a tab opens a block scalar, while `k: | # note` produces the inline string `|`.
2. Scan left to right, initially at the start of a value. A quote opens a region only as the first non-whitespace character of the whole value, of an item after a flow opener or comma, or of a flow-mapping value after its first separator. This includes the key at a mapping item's start. Pass over the entire quoted region by §3.1, through line end if unclosed. After it, stay outside quotes until a new start. A quote encountered within plain text has no effect. Use §4.2 to recognise flow boundaries. Outside a flow collection a comma, colon or bracket in plain text creates no new start.
3. Outside a quoted region, the first `#` at the start of the entire value or physically preceded by whitespace ends the slice. Discard it and the rest of the line. Evaluate the preceding character **before** trimming and only once, also for flow items. A backslash is an ordinary character outside double quotes. For example, `[#x,a#b]` holds two strings, but the comment in `[a, #x]` removes the closing bracket.
4. Trim the surviving whole slice. An empty slice leaves an entry bare or an item null. Otherwise dispatch on its first character. A leading quote requires a matching close at the end of the trimmed slice. A missing close or trailing text takes the quote error/recovery of §10 before any escape decoding. For a complete quoted slice return the string decoded by §3.1. A leading `[` or `{` selects §4.2. Otherwise convert the entire unquoted scalar by §6. Apply this dispatch to already delimited flow values without a second comment scan. Empty flow-mapping values are null.
5. Keep the original positions corresponding to the surviving value text for References (§9.1). On a whole-string fallback retain the trimmed, comment-stripped spelling, delimiters included. Do not repair a quote, insert a missing bracket or decode any escapes in that spelling.

### 4.2 Closing and splitting flow collections

The matching procedure is shared with the comment scanner. Delimiter matching comes before interpreting item values. It needs no knowledge of References.

1. When a value begins with `[` or `{`, push its expected closer (`]` or `}`). In a collection frame track the start of its current item, and in a mapping the first separator of the item. A value starts at the first non-whitespace character of the whole value, of a sequence item, or after a mapping member's separator. At the start of a mapping item the scanner expects a key. On scanning a quoted region at one of the starts in §4.1, ignore brackets, commas, colons and hashes throughout that region.
2. Outside quote regions, push an expected closer for **each** `[` or `{`. An opener at the start of a value introduces a collection frame. Every other opener, including one where a key is expected, introduces a balancing pair in the current text. Within such a pair all further openers are balancing pairs, commas and colons are ordinary text, and quotes cannot open regions. Thus the braces in `{n: ${n}}` balance in Core mode too. Apply the comment test of §4.1 while scanning.
3. A closer must match the top of the stack. On mismatch, or at the end of the surviving slice with anything still on the stack, the **whole outer value** is malformed. A closer inside an unterminated quoted region cannot close a collection. The first pop that empties the stack closes the outer value. Any non-whitespace after that closer and before a comment is trailing content, even another complete collection. These conditions give `INVALID_FLOW_SYNTAX` in strict mode and a whole-string fallback in non-strict mode. Matching takes precedence over checks on inner nesting. After the outer close or a mismatch, scan any remaining suffix as plain text for its comment boundary.
4. For a matched frame, split at commas at its own stack level. Whitespace-only interior with no comma is the empty collection. Otherwise keep all slices. Visit the slices from left to right. For an empty trimmed slice, strict mode errors. Non-strict mode ignores a trailing empty slice and otherwise adds a null in a sequence or skips the item in a mapping. Apply steps 5–6 to each nonempty slice as it is visited.
5. For each nonempty sequence item take its trimmed slice as the value for step 6. For a mapping item use the first §3 `sep` at its own stack level in the **untrimmed** item, outside a quoted key. Without a separator, strict mode errors and non-strict mode returns the whole spelling of that mapping as a string. With a separator but an invalid key, strict mode errors and non-strict mode warns and skips just the item. Process a valid key by §3 and take the trimmed slice after its separator as the value for step 6. A mapping nested as a sequence item has its own recovery scope. Earlier emitted warnings stand even if a later item causes a whole-mapping fallback.
6. Check nesting only on a value reached from step 5. If it begins with a matched collection, first check whether anything follows its closing delimiter in the trimmed value. Trailing text is a strict `INVALID_FLOW_SYNTAX` error. On recovery use the entire item value or member value as a string and continue with the next sibling. If the collection fills the value, the only permitted child is a mapping directly inside an outermost flow sequence. Read that mapping by this procedure. Every other complete collection in child position is forbidden nesting in both modes. For other values use §4.1 step 4. A flow collection in a *block* sequence item follows §5.2.

| Source value | Strict reading | Non-strict reading |
| --- | --- | --- |
| `[don't, stop]` | two strings | same |
| `[a], [b]` | trailing content | string `[a], [b]` |
| `[[x]`, `[{k: 1]`, `{k: [x}` | unclosed outer or mismatched closer | whole source value as string |
| `["x\]`, `[a, "b]` | unclosed collection | whole source value as string |
| `{k: ${v}` | unclosed outer mapping | string before resolution |
| `[[1] x]`, `[{a: 1} x]` | trailing content in the item | one string item, respectively `[1] x` or `{a: 1} x` |
| `{title: [WIP] my post}` | trailing content in the value | `title` has string value `[WIP] my post` |
| `{k: [x]}` | forbidden nesting | error |
| `{x.y: [1], b: 2}` | invalid key | warn, skip first member, keep `b: 2` |
| `{b, a: [1]}` | missing separator | whole mapping spelling as a string |
| `{[a]: 1, b: 2}` | invalid key | warn, skip first member, keep `b: 2` |
| `{["a]": 1}` | invalid key | warn, return an empty mapping. The `]` closes the balancing pair in the key text. |
| `{k: }`, `{k:}` | mapping with null, error respectively | mapping with null, string respectively |

In `{a: "x, y"}` the quote starts a member value, so `a` has the string `x, y`. In `[a: "x, y"]` the quote occurs within plain text. The sequence has two strings, `a: "x` and `y"`.

### 4.3 Flow grammar

```ebnf
flow-seq      = "[" gap [ seq-member { gap "," gap seq-member } ] gap "]" ;
seq-member    = inline-scalar | flow-map ;
flow-map      = "{" gap [ member { gap "," gap member } ] gap "}" ;
member        = key gap sep gap [ inline-scalar ] ;
inline-scalar = quoted | plain ;
inline        = inline-scalar | flow-seq | flow-map ;
plain         = ? nonempty trimmed plain scalar slice delimited by §§4.1–4.2 ? ;
```

The `plain` terminal excludes a leading quote or flow opener and the strict errors of §6. At flow level it may contain balanced delimiters embedded in text. Padding around members and commas is distinct from the physical space or tab required by `sep`.

## 5. Block ownership

### 5.1 Mapping entries and indentation

For example, `---`, `-x`, an unclosed quoted key and a line beginning with non-space whitespace before the key are other lines.

Start with a mapping at base indentation zero. Apply the following rules to the next physical line, always starting in the innermost open structure. To **retry** a line is to leave it unconsumed for the enclosing structure. End of input closes all open structures.

1. An open block scalar first takes its body by §5.3. Outside that body, skip blank and comment lines. If the initial run of spaces and tabs on the line contains a tab, report invalid indentation. In non-strict mode emit one warning per such line and skip it without changing any open structure, including a pending bare key. Never assign a width to the tab. A tab after a dash or a key separator is outside indentation.
2. After an entry whose value is bare, let *k* be the offset of its first key character. Look at the next remaining structural line. If its indentation is greater than *k*, open an undecided block at that line's indentation and retry it there. Even an other line establishes this base. If the line is an item at *k*, open a **compact sequence** at *k* and retry it there. Otherwise the value is null and the enclosing structure reads the line. An undecided block that closes without a member also yields null.
3. In an object item (§5.2), after any pending bare key has taken its block, let *d* be the dash offset and *k* the first key offset. An entry at *k* is another member of this item's mapping. An item or other line at *k* is erroneous and skipped on recovery. A deeper line than *k* has invalid indentation and is skipped on recovery. A line between *d* and *k* ends the item and is skipped on recovery from invalid indentation. A line at *d* or less ends the item. Retry that line in the surrounding sequence.
4. In any other block at base *b*, a line less indented than *b* closes the block: retry it in its parent. In a compact sequence, a line at *b* that is not an item also closes the sequence and is retried. A line deeper than *b* that none of steps 1–3 took has invalid indentation and is skipped on recovery. This includes deeper lines after an inline value, after a bare dash, or before the first top-level key.
5. At *b*, an entry adds a mapping member and an item adds a sequence element. The first such member fixes an undecided block's kind. The document root already has mapping kind. An other line, or a member of the wrong kind, is erroneous and skipped on recovery (§10). Skipping at the base neither resets it nor fixes the kind. Read the next line. An empty document yields an empty mapping.

For example, `color: #ff0000` is a bare entry. It can own an indented block after any intervening comment lines. After `color: null` an indented entry has invalid indentation. The indentation increment may be any positive number of spaces.

### 5.2 Sequence items

1. After the dash, pass over all intervening whitespace, preserving source offsets. End of line or a comment at that point gives a null item.
2. If the first character is `[` or `{`, read the whole value by §4. A resulting sequence would be an element of the surrounding sequence. Strict mode rejects the nested sequence. Non-strict mode inserts one null instead. A malformed opener that recovered as a string remains a string. A second item prefix, as in `- - one`, introduces a forbidden nested block sequence. On recovery insert one null and consume its body up to the next structural line at the outer dash indentation or less. Apply §5.1 step 1 before this comparison, including the warning for each tab-indented structural line. Leave the terminating line for the outer reader. A negative number such as `- -2` takes neither branch.
3. Otherwise look for a physical block separator as in §3, before trimming the item or removing a comment. A leading quoted region protects a colon inside it. If there is a separator, a valid key starts an object item. Read that entry exactly as a block mapping entry, including a bare key, compact sequence or block scalar, and resume at §5.1 step 3. Count every code point between the dash and the key: after a dash at offset zero, one tab or one U+3000 puts the key at offset two. If the candidate key is invalid, reject the item in strict mode. On recovery warn and keep the trimmed, comment-stripped item text as one string. To make `- Step 1: Preheat` an object item, quote its key. To keep it as text, quote the entire item.
4. Without a separator, read an inline value. An item whose trimmed, comment-stripped spelling is exactly `|` is unsupported even at end of input. On recovery warn and keep the string `|`. It opens no body. Any following lines are processed by §5.1. With U+00A0 immediately after its colon, `- k: # note` is the string `k:`. Comment removal cannot create a separator. In `- text # note: x` the colon is in the comment and the item is the string `text`.

### 5.3 Block scalar body and continuation

The header's key offset *k* applies also to the first key of an object item. Contents are literal: a hash, quote, bracket or apparent entry in the body is text.

1. Starting on the line after the header, take consecutive empty lines and lines whose indentation exceeds *k*. Also take a line with exactly *k* leading spaces whose next character is a tab. That tab starts the text. Stop before any other line, even a comment. This admits a tab at the start of the body of a top-level key. On a nonempty line a tab following fewer than *k* spaces belongs to the enclosing reader. A tab before text in a body line survives dedenting.
2. Find the minimum indentation among the collected nonempty lines. Remove that many leading spaces from each of them. Represent each empty line by the empty string. No lines gives the empty string. Normalisation in §2 already removed trailing spaces. All remaining tabs and other whitespace are content.
3. Start an empty list of output lines. Visit the dedented lines in order. If a line does not start with the two characters `^^`, append it to the list (even an empty line). Otherwise remove exactly those two characters. If nothing remains, discard the line, whatever its position. If the remainder has positive length and the last output string exists and has positive length, append one space and the entire remainder to that last line. Otherwise append the remainder as a new line. A tab is a nonempty remainder. Do not trim again.
4. Remove trailing zero-length output strings. Join the rest with one LF between adjacent lines. Preserve each retained source character's physical position for §9.1. The inserted space or LF cannot be part of a reference token.

| Dedented lines in order (JSON notation) | String value (JSON notation) |
| --- | --- |
| `["^^", "next"]` | `"next"` |
| `["", "^^first"]` | `"\nfirst"` |
| `["first", "", "^^second"]` | `"first\n\nsecond"` |
| `["first", "^^", "^^\t"]` | `"first \t"` |
| `["  ^^literal", "end", ""]` | `"  ^^literal\nend"` |

For example, the document `"d: |\n  first\n\tsecond"` (JSON notation) gives `"  first\n\tsecond"`. The second body line has zero spaces of indentation. With a whitespace-only line in its place, the result is `"first"`. In `"a:\n  d: |\n    one\n\t\n    two"` the tab-only line is also empty, even at the nested key. Here `d` holds `"one\n\ntwo"`.

The marker has meaning only at the beginning of a dedented block scalar line. There is no escape for two literal carets in that position. A quoted string can represent such text.

### 5.4 Block grammar

The grammar below is parameterised by offsets. `at(k)` consumes the leading spaces of a structural line with indentation *k*. `entry(k)` begins at the key itself, whether after indentation or a dash. `line-end` consumes LF or the end of the last populated line exactly once. `EOF` matches end of input. Outside scalar bodies the layout reader omits blank and comment lines. It supplies each optional child and each run of siblings within the extent defined by §5.1.

```ebnf
document      = { at(0) entry(0) } EOF ;
entry(k)      = key gap block-sep rhs(k) ;
rhs(k)        = gap "|" gap line-end body(k)
              | gap [ comment ] line-end [ child(k) ]
              | gap inline gap [ comment ] line-end ;
child(k)      = mapping(b) | sequence(b) | compact(k) ;
mapping(b)    = at(b) entry(b) { at(b) entry(b) } ;
sequence(b)   = at(b) item(b) { at(b) item(b) } ;
compact(k)    = sequence(k) ;
item(d)       = "-" ( line-end | W gap ( [ comment ] line-end
                                      | object(k) | item-value gap [ comment ] line-end ) ) ;
object(k)     = entry(k) { at(k) entry(k) } ;
item-value    = inline-scalar | flow-map ;
body(k)       = ? zero or more physical lines collected by §5.3 step 1 ? ;
comment       = ? from a comment-opening hash under §4.1 through the last character of the line ? ;
```

In `child(k)` the first two alternatives require *b > k*. In `item(d)`, *k* is the offset reached after the dash and its whitespace. Select the header, object and item-value alternatives by §§4.1 and 5.2. In particular the `plain` spelling `|` is available as inline mapping text when a comment follows, and unavailable as an unquoted block sequence item. No production continues quoted or flow text across LF.

## 6. Scalar conversion

Use the following complete, case-sensitive lexical forms. Digits in numbers and dates are ASCII.

```ebnf
null-word     = "null" | "~" ;
boolean       = "true" | "false" ;
number        = [ "-" ] ( whole [ fraction ] | fraction ) [ exponent ] ;
whole         = "0" | nonzero { digit } ;
fraction      = "." digit { digit } ;
exponent      = ( "e" | "E" ) [ "+" | "-" ] digit { digit } ;
two           = digit digit ;
year          = two two ;
iso-day       = year "-" two "-" two ;
time          = two ":" two [ ":" two ] ;
zone          = "Z" | ( "+" | "-" ) two ":" two ;
date          = iso-day | iso-day "T" time zone ;

short-field   = digit [ digit ] ;
horizontal    = " " | tab ;
day-time-sep  = "T" | "t" | horizontal { horizontal } ;
clock-shape   = short-field ":" two [ ":" two [ "." { digit } ] ] ;
zone-shape    = "Z" | ( "+" | "-" ) ( short-field [ ":" two ] | two two ) ;
timestamp-shape = year "-" short-field "-" short-field day-time-sep clock-shape
                  [ { horizontal } zone-shape ] ;
indicator     = "+" | "-" ;
yaml-header   = ">" | ( "|" | ">" ) ( indicator [ nonzero ] | nonzero [ indicator ] ) ;
```

Apply these steps to a trimmed unquoted scalar, including a member of a flow collection. A match in this section consumes the whole slice unless a rule explicitly tests its first character.

1. If the first character is `&`, `*` or `!`, or the slice matches `yaml-header`, this is unsupported YAML. Strict mode reports the header or prefix at the value's line (§10). Non-strict mode reads the string unchanged. For example, `key: > # note` has the unsupported header `>` after comment removal. A plain `|` takes only the context-specific rules of §§4–5.
2. Read `null-word` as null and `boolean` as its boolean value.
3. For `number` without fraction or exponent, return an integer exactly in the range −(2⁵³−1) through 2⁵³−1. Outside it return the original string in both modes. With a fraction or exponent convert the exact decimal value to IEEE 754 binary64, round to nearest, ties to even. Overflow to infinity or rounding a mathematically nonzero value to zero is a number error. Subnormal nonzero results are allowed. For example, `2e-324` underflows and `3e-324` rounds to the least positive binary64. Normalise either numeric kind's zero to positive zero. Preserve the integer or float kind through copying. `.5`, `-.5E+2` and `1e3` are floats. `1.`, `+3`, `007`, `1e+`, base-prefixed integers, `NaN` and `Infinity` remain strings.
4. For `date` validate the year 0001–9999, month 01–12 and day against the proleptic Gregorian calendar. February has 29 days in years divisible by four except century years indivisible by 400. A day alone represents that calendar day at 00:00:00 UTC. Read its year, month and day through the instant's UTC fields. For a date-time, hours are 00–23 and minutes and seconds 00–59. An omitted second is zero. Offset hours are 00–14 and minutes 00–59, with zero minutes required at hour 14. Subtract the signed offset to obtain UTC. `Z`, `+00:00` and `-00:00` each have offset zero. An invalid component or resulting UTC year outside 0001–9999 takes the component/range row of §10 (`INVALID_DATE`). Otherwise return the UTC Instant. For example, `2026-12-03T11:00+01:00` gives `2026-12-03T10:00:00Z`, `0050-03-01T09:00Z` stays in year 50, `1900-02-29` fails, and `2000-02-29` succeeds.
5. For any remaining `timestamp-shape` report `INVALID_DATE` in strict mode. In non-strict mode warn once at the value's line and return the spelling as a string. This is a lexical test. It covers a missing zone and alternate spellings even when they occur together. The shape includes YAML 1.1's date-time spellings and compact offsets such as `+0100`. Only step 4 produces an instant.
6. Return all remaining text as a string. German and slash forms, with or without a time, receive no date diagnostic. Examples include `01.02.2024`, `1.2.2024 09:00` and `2024/03/01`. Likewise `yes`, `no`, `True`, `2024-03` and a lone time of day are strings. `2024` was already read as an integer.

## 7. Resource limits

Bounds are inclusive. Implementations check them in both modes, independent of callbacks, layout, or presence of tokens. Count one node per scalar. Count one per collection plus the sum of its children's counts. Keys are labels, never nodes. An empty collection counts once. Scalar depth is zero. Collection depth is one plus the maximum child depth (use zero for an empty set of children).

| Quantity | Maximum | What is measured |
| --- | ---: | --- |
| Original document | 65,536 bytes | UTF-8 before any normalisation |
| Top-level entries | 128 | Source occurrences (§2 step 4) |
| Key or partial name | 128 code points | Decoded mapping key at any depth, or supplied name or key |
| String | 16,384 code points | Produced string, including preserved fallback characters, or supplied string |
| Container depth | 16 | Maximum depth of a top-level value in Core and in the resolved result, or depth of one partial value |
| Supplied partials | 128 names | Entries in the caller's set |
| Partial nodes | 4,096 | Sum across all supplied values, excluding the set itself |
| Result nodes in References mode | 65,536 | Entire resolved tree **including** the document root |
| Chain of references | 3 edges | Along a dependency path (§9.2), with unresolved-token recovery |

For the string bound measure after decoding, block joining or interpolation as appropriate. For example, a decimal fraction with 16,400 trailing zeros may still give a float. A long out-of-range integer returned as a string is subject to the string bound. Depth counts all block and flow containers, including compact sequences and object items at the same indentation. Indentation alone cannot prove a depth bound.

These maxima retain the capacity of Core 1.3 and References 2.1. The byte limit bounds source scanning even on long numeric literals. Separate limits on partials and expanded values bound data supplied without source text and data multiplied by copying. §9.4 requires checking growth before allocation. These checks require counts and source provenance during parsing and resolution. A machine's memory budget or its number of temporary copies cannot change the accepted language or the selected diagnostic.

## 8. References — supplied partials

The `partials` option supplies the second namespace in the reference grammar.

```ebnf
reference     = "${" name { "." name } "}"
              | "$(" partial-name { "." name } ")" ;
partial-name  = initial { key-char | "/" } ;
```

Names such as `_author` and `people/zoë` are valid. A dot always starts a mapping path component. A colon is an ordinary name character in either namespace.

### 8.1 Validation order

Inspect data properties without calling accessors. For a host mapping use its own enumerable string-keyed data properties or their binding equivalent. In JavaScript a plain object's prototype is null or `Object.prototype`. Inherited and non-enumerable properties are outside this representation. An enumerable non-string key or accessor is invalid. These rules apply to the partial set as well. Step 4 specifies which properties supply array elements.

1. After §2 has checked the partial set's type, check the number of supplied members first, counting every own enumerable key. Reject a non-string member name. Enumerate string names in ascending lexicographic order of numeric Unicode code points, shorter prefix first. For ordering ill-formed host strings only, compare an isolated surrogate by its numeric surrogate value. In that order check **all names** against `partial-name` and the length bound before examining any value.
2. Visit values in that same name order. Start a path at the partial name. Visit each node before its children, array indices from zero upwards and mapping keys in the same code-point order. Count each occurrence towards the combined partial-node budget at entry to the node. Exceeding it ends validation immediately. For a mapping member, validate its key before extending the path. Report an ill-formed or overlong key at the containing mapping's path. Otherwise append a literal dot and the entire key verbatim (`p.key`), even if it is empty or contains a dot or bracket. For an array element append a bracketed unsigned decimal index without leading zeros (`p[0]`). Check the data descriptor at the extended path before entering the value. Reject an accessor on a named partial at its root path. For a collection with an own enumerable non-string key (a symbol in JavaScript), report the collection's path before visiting its children. At the outer partial set such a key is an invalid non-string name (step 1).
3. Accept null, booleans, finite binary64 numbers, strings of Unicode scalar values and valid instants. Treat every supplied number as a float, including integral values, and normalise negative zero. Reject a string or mapping key with an isolated surrogate or length over its §7 bound. Mapping keys inside a partial may otherwise be any string, including empty. Validate the UTC year and round down to a whole second. For example, 0.1 seconds before the epoch becomes one second before the epoch.
4. For a container, reject a direct array element that is itself an array, a cycle on the current ancestor path, or depth over the §7 maximum, in that order. Count the partial's outermost container at depth one and report the first excess container at its own path upon entry. Accept an ordered, dense array of Lima values or a plain string-keyed mapping of Lima values. In an array each index must hold an own data element. A missing element or accessor fails at that index. After the symbol-key check, only indexed elements belong to the sequence. Reject class instances other than the binding's instant representation, functions, symbols, non-finite numbers, invalid dates and other unrepresentable values. Do not coerce a host value to a string.
5. Copy every accepted value into the Lima value model. Shared acyclic host values count and copy once per occurrence. All strings in these copies are permanently literal. After validation, resolution operates only on the copies. Deterministic validation costs a traversal even for unused partials and requires an ordering step for unordered host mappings.

## 9. References — evaluation

### 9.1 Token activity

1. During syntactic reading, associate each string with its origin. Successfully quoted values, all keys, comments and partials supply no active tokens. Scan the surviving source characters of unquoted inline strings, block scalars and non-strict whole-string fallbacks. These include the item text retained after an invalid object-item key (§5.2). With `n: 2`, a recovered item `- Step ${n}: Preheat` therefore warns and yields `Step 2: Preheat`. A fallback is one plain string for this purpose, even when its spelling begins with an unmatched quote or bracket. Never infer activity by searching arbitrary decoded output.
2. In each eligible span, scan left to right. At each character take the longest complete `reference` beginning there. Record its spelling, span in the produced string and original position of its `$`. Resume after an accepted token, or one character later on failure. Incomplete and invalid spellings themselves are ordinary text. No token spans a removed marker, a line break or a synthetic joining space. References never scans substitutions again.
3. If one active token fills the resulting string exactly, it is a **pure reference**. Otherwise replace active tokens by string **interpolation** (§9.3). Apply the same test to a block scalar after §5.3, without another trim. For example, a body consisting of `${count}` can supply an integer. A leading empty line makes it interpolation. In non-strict mode a fallback `[${count}` interpolates after the literal `[`. With valid `count: 2` it yields `[2`. The fallback `"${count}" extra` yields the string `"2" extra`, including the quotes. A successfully quoted `"${count}"` remains literal.

Thus `${a} # note` can be pure, while `${a}#note` interpolates. A continuation line reports the position on that physical line, even after dedenting and joining. Legacy spellings `($name)`, `(%name)` and `$(:name)` are ordinary text.

### 9.2 Selecting and copying a value

Work from the parsed document as an immutable tree. Forward and backward references use the same tree. A fresh evaluation of a document value has the §7 edge budget. Following a token spends one edge on that dependency branch, including a partial lookup. Descending through a mapping or visiting collection children spends none. Each sibling item, member or interpolated token inherits its parent's remaining budget independently.

1. Select the first component from the document root for `${…}`, or from the partial set for `$(…)`. To select each later component, expose the current value just far enough to obtain its mapping, following any pure reference with the remaining budget. Select the exact member and carry the reduced budget forward. Sibling members contribute no dependencies to this selection. A missing component, an array or scalar where a mapping is required, or an edge required with zero budget makes the lookup unresolved. Digits may name mapping keys, never array indices. A dot cannot occur in a segment, and a slash is available only in the partial name.
2. Track unfinished demands on the current dependency branch. Exposing a pure reference follows aliases until the outer kind of its target is known. A repeated demand for that same source occurrence's still-unknown kind is a cycle. Once a container is exposed, field selection can use it even while its full value is being evaluated. Completing a value requires completing every member, element and scalar substitution it contains. Requiring the same source value's completion again before it finishes is a cycle, including when that value was being evaluated in place in the document. Detect cycles explicitly. Separate branches can visit the same source value.
3. For interpolation check the selected target's shape by §9.3 first. For a permitted shape, or for a pure reference, resolve the selected value completely. A missing lookup, a cycle or an exhausted edge budget anywhere in the required value makes the **requesting token** unresolved. Discard any tentative copy or replacement for that token. In non-strict mode keep its entire original spelling. In strict mode record the unresolved occurrence at its source site when it survives in the document. A failed trial evaluation of a target supplies no additional unresolved candidate inside the discarded copy. Each definition in the document is also evaluated at its own site, where its other members and tokens may succeed.
4. A successful pure reference inserts a structural copy with the target's type, including numeric kind. Preserve original token positions and insertion sites on the copied root and descendants. Attach the inserting token's position and spelling to the root. When a path traverses a mapping exposed through a pure reference, the selected subtree inherits the insertion sites through which it was obtained. A successful interpolation uses the text in §9.3.
5. An invalid interpolation or an overlong interpolated string is a hard failure at its origin. Propagate that failure to a dependent evaluation without creating an unresolved candidate or substituting a truncated string. Continue evaluating independent occurrences for §9.4. No partial's content can add an edge.

For example, consider `a: ${b}` where `b` is a mapping with member `x: ${c}`, followed by `c: ${d}`, `d: ${e}` and `e: 7`. Copying `b` at `a` requires four edges on the path through `x`. In non-strict mode `a` keeps `${b}` while `b.x` is 7. Strict mode reports `${b}` at `a`.

| Document (JSON string notation) | Non-strict result | Strict error |
| --- | --- | --- |
| `"list:\n  - ${list}\n"` | `{"list":["${list}"]}` | `UNRESOLVED_REFERENCE` for `${list}` at line 2, column 5 |
| `"x: ${y}\ny:\n  k: ${x}\n"` | `{"x":"${y}","y":{"k":"${x}"}}` | `UNRESOLVED_REFERENCE` for `${y}` at line 1, column 4 |

```yaml
copy: ${record}
record:
  number: 7
  label: ${copy.number}
  missing: ${absent}
picked: ${copy.number}
```

In non-strict mode `copy` keeps `${record}` because `record.missing` cannot resolve. Both `record.label` and `picked` yield 7. Their paths through `copy` require only `record.number`. Strict mode selects the unresolved `${record}` at line 1, column 7.

### 9.3 Interpolation

1. Expose the selected value's outer kind under §9.2. A mapping gives `INVALID_INTERPOLATION` in both modes. A mapping's members have no semantic order, so a mapping has no text representation.
2. For an array, examine the outer kind of each element, following pure references as needed within the edge budget. If any element is known to be a mapping or an array, record `INVALID_INTERPOLATION` at the interpolating token, even if another element is unresolved. A missing or unresolved element cannot end this shape check early.
3. After the shape passes, apply the completeness rule of §9.2. For a resolved target substitute the text below. Preserve literal characters between tokens.

| Target | String |
| --- | --- |
| String | Its characters verbatim |
| Null | Empty string |
| Boolean | `true` or `false` |
| Integer | Base-ten decimal digits with optional minus and no exponent |
| Float | Canonical binary64 spelling below |
| UTC Instant | `YYYY-MM-DDTHH:MM:SSZ` in UTC, including seconds and four-digit year |
| Array | Scalar elements in order, converted by these same rules and joined by comma and one space. An empty array yields an empty string. |

A pure insertion uses §9.2 and never spreads an array's elements.

For a float use ECMAScript `Number::toString` in radix ten on its finite binary64 value. Remove the plus sign in a positive exponent. The specified conversion already uses lowercase `e` and unpadded exponent digits. Decimal exponents −6 through 20 use fixed notation. Examples include `0`, `0.000001`, `1e-7`, `100000000000000000000`, `1e21` and `0.30000000000000004`. This requires other bindings to reproduce both the selected digits and the notation threshold. The host's default float formatter need not do so.

| Document (JSON string notation) | Non-strict error | Strict error selected by §9.4 |
| --- | --- | --- |
| `"x: see ${arr}\narr: [${missing}, {a: 1}]\n"` | `INVALID_INTERPOLATION` at line 1, column 8 | Same |
| `"m:\n  a: ${missing}\nx: see ${m}\n"` | `INVALID_INTERPOLATION` at line 3, column 8 | `UNRESOLVED_REFERENCE` at line 2, column 6 |

### 9.4 Expansion limits, attribution and precedence

1. Evaluate all surviving document values with their own budgets. Check expansion lengths and node counts **during** expansion, before building an oversized string or materialising an oversized copy. Counts may saturate above the bound. A reader may share immutable subtrees internally and compute summaries instead of allocating repeated values. It must still account for each occurrence and its provenance in the logical result.
2. Record an invalid interpolation at the token requesting the disallowed string conversion. For a string that exceeds the bound, take the earliest **successfully substituted** token in that overflowing scalar by physical position, excluding tokens left literally unresolved. When a target already failed its own length check, keep its original error as in §9.2 step 5. Thus an earlier caller of an overflowing definition does not displace the definition's error.
3. Examine the logical result, including under non-strict recovery. To compare independent failures, retain the original token spelling as a one-node string placeholder at a hard-failed or blocked substitution. An overflowing scalar likewise occupies one scalar node and supplies no text to callers. For a direct array element which is an array, record `INVALID_REFERENCE_SHAPE` at the pure token that inserted it **as that element**. If the array came through several copies, use the element site, even when an earlier token originally copied a legal array. For computing final depth and node count include the inserted array at this site.
4. Check final depth and node count by §7. For depth, take all root-to-leaf paths attaining the greatest container depth, counting paths to empty collections too. The participants are all pure insertions on those paths, including prior insertions on copied nodes. For excessive node count the participants are all pure insertions in the result. In each case attribute the error to the earliest participating source token. Without a participant use line 1 and omit token and column. An internal copy-work threshold may neither manufacture a limit error nor short-circuit error selection.
5. Put these errors and strict unresolved-token candidates in **one** ordering. Select lowest physical line, then lowest column (a line-only candidate sorts first on its line). At an identical position use, in order, invalid interpolation, invalid reference shape, interpolated string length, final depth, final node count, unresolved reference. Equivalent occurrences of one diagnostic yield one error. With no candidate, return the resolved value.

For example, if 17 copies of a 4,096-node partial start on line 1 and an unresolved token follows on line 18, the count error names the first copy. If the unresolved token is on line 1 and all the copies follow it, strict mode reports that token irrespective of how much intermediate copying an evaluator avoided.

## 10. Diagnostics

Every error and warning carries `code` and a descriptive `message`. The fields column below lists **all** additional language fields. A dash means no additional field. A document message includes `at line N` for its reported line. A token message includes its complete original spelling. A duplicate message identifies the decoded key, a bad escape its spelling, a date or number error the offending value, and a limit error the quantity and its maximum. The choice of prose and host error class is free (an error in JavaScript is an `Error`). Call-contract failures are ordinary host argument errors (§2).

A diagnostic's `line` is the physical line of the occurrence identified in the table. `key` is the decoded duplicate key. For a reference, `token` is the complete token spelling and `column` is the column of its original `$` (§1). `partial` is the supplied name and `path` is the value path from §8.1. A warning uses the code and fields in the same row. The strict-mode conditions listed here are exhaustive. All other conditions have the same behaviour in both modes. Only recoveries marked **warn** emit a warning. A recovery written “string” takes the spelling specified by §4.1. All Core rows throw in strict mode.

| Core condition | Code | Fields and occurrence | Non-strict |
| --- | --- | --- | --- |
| Ill-formed input text | `INVALID_DOCUMENT` | `line`, first malformed character | Throw |
| Original document byte limit | `RESOURCE_LIMIT` | `line` = 1 | Throw |
| Top-level entry limit, including duplicates | `RESOURCE_LIMIT` | `line` = 1 | Throw |
| Core depth limit | `RESOURCE_LIMIT` | `line` = 1 | Throw |
| Decoded key length | `RESOURCE_LIMIT` | `line`, offending key | Throw |
| Produced inline or fallback string length | `RESOURCE_LIMIT` | `line`, source scalar | Throw |
| Block scalar string length | `RESOURCE_LIMIT` | `line`, header key, even if a body line crosses the bound | Throw |
| Duplicate in any mapping | `DUPLICATE_KEY` | `line`, later occurrence, and `key` | **Warn**, last wins |
| Tab in structural indentation | `INVALID_INDENTATION` | `line`, tabbed line | **Warn**, skip line (§5.1) |
| Misaligned content, including a line deeper than any structure that can own it | `INVALID_INDENTATION` | `line`, misaligned line | Skip |
| Entry/item of wrong kind at an open non-root base, or item at an object item's key offset | `INVALID_INDENTATION` | `line`, wrong-kind line | Skip |
| At root offset zero, a mapping or undecided block's base, or an object item's key offset, an other line with a malformed key candidate (including an unclosed quoted key) | `UNRECOGNIZED_LINE` | `line`, other line | Skip |
| Any remaining unrecognised line at root offset zero (including an item outside a compact sequence) | `UNRECOGNIZED_LINE` | `line`, other line or dash | Skip |
| Remaining other line at a non-root base or object item's key offset, including indented free text | `INVALID_INDENTATION` | `line`, other line | Skip |
| Item looking like an entry, separator present but invalid key | `UNRECOGNIZED_LINE` | `line`, dash | **Warn**, keep item as string |
| Nested block sequence introduced by second dash | `INVALID_INDENTATION` | `line`, outer dash | One null for nested sequence and its body |
| Flow sequence as a block sequence item | `INVALID_FLOW_SYNTAX` | `line`, dash | One null |
| Bare block scalar marker as a block sequence item | `UNSUPPORTED_YAML` | `line`, dash, whether or not further lines follow | **Warn**, keep marker as string |
| Unclosed value quote or text after closing quote | `INVALID_QUOTE` | `line`, opening quote | String |
| Invalid double-quoted escape in key or value, including any surrogate | `INVALID_ESCAPE` | `line`, escape | Preserve escape (§3.1) |
| Mismatched or missing flow closer, or trailing content after close | `INVALID_FLOW_SYNTAX` | `line`, collection opener | String |
| Forbidden flow child occupying an entire value visited in §4.2 step 6 | `INVALID_FLOW_SYNTAX` | `line`, child opener | Throw |
| Leading or interior empty flow item | `INVALID_FLOW_SYNTAX` | `line`, comma terminating empty item | Sequence null, mapping skip |
| Trailing comma | `INVALID_FLOW_SYNTAX` | `line`, last comma | Ignore |
| Missing flow-mapping separator | `INVALID_FLOW_SYNTAX` | `line`, mapping item | Whole mapping as string |
| Invalid flow-mapping key with separator | `INVALID_FLOW_SYNTAX` | `line`, mapping item | **Warn**, skip item |
| Unsupported YAML header, anchor, alias or tag in a scalar position (§6) | `UNSUPPORTED_YAML` | `line`, value | String |
| Float overflow or nonzero underflow to zero | `INVALID_NUMBER` | `line`, number | String |
| Invalid component, offset or resulting UTC year in a `date` | `INVALID_DATE` | `line`, date | String |
| Other `timestamp-shape` (§6 step 5), including a date-time without a zone | `INVALID_DATE` | `line`, date-time | **Warn**, string |

For the other-line rows a malformed key candidate is a line beginning at the content offset with a quote, or containing a block separator without a valid key. A remaining unrecognised line at a non-root **sequence** base is a wrong-kind/other line (invalid indentation), since no mapping key is expected there. A block awaiting its first member can accept a key. At a wrong indentation the indentation row applies first.

| References condition | Code | Fields and occurrence | Behaviour |
| --- | --- | --- | --- |
| Partial-count or combined partial-node limit, or non-string name in partial set | `INVALID_PARTIAL` | — | Throw in both modes |
| Invalid partial name, including name length | `INVALID_PARTIAL` | `partial` only | Throw in both |
| Invalid host value, property, key, cycle, array shape, instant, depth, key length or string length in a partial | `INVALID_PARTIAL` | `partial, path` by §8.1 (containing mapping for an invalid key, failing index for a hole, first excess container for depth) | Throw in both |
| Missing path or component, wrong traversal type, cycle, edge exhaustion or dependency on an unresolved part of the selected value | `UNRESOLVED_REFERENCE` | `line, column, token` at unresolved occurrence | Strict throws, non-strict keeps token |
| Mapping or nonscalar array element in string conversion | `INVALID_INTERPOLATION` | `line, column, token` at interpolating token | Throw in both |
| Array directly inserted as an array element | `INVALID_REFERENCE_SHAPE` | `line, column, token` at element insertion | Throw in both |
| Interpolation string length | `RESOURCE_LIMIT` | `line, column, token` at first successful substitution in the offending scalar | Throw in both |
| Final depth or final node count | `RESOURCE_LIMIT` | `line, column, token` at earliest participant for that limit, otherwise `line` = 1 (§9.4) | Throw in both |

### 10.1 Hints

Implementations SHOULD include the applicable hint in errors and warnings for these forms. The wording is free. Conformance cases check structured diagnostics and do not test hint wording.

| Source condition | What the hint conveys |
| --- | --- |
| Indentation tab, or another whitespace character before a key | Identify the character by U+ number and use spaces for indentation. |
| A valid unquoted key followed by U+FF1A FULLWIDTH COLON in place of its separator | Use U+003A followed by space, tab or line end. |
| Spaced key, dotted key, or YAML merge key `<<` | Quote a spaced key. For dotted structure show the first component as a key and the next indented below it. Identify a YAML merge key as unsupported. |
| Directive beginning with `%` or document marker `---` or `...` as an unrecognised line | Identify the directive or marker. Strip surrounding front matter delimiters before parsing. |
| An inline scalar followed by an unowned deeper text line, or an unterminated quoted value | For multiline text write a mapping key with `\|`. Quoted values close on their physical line. |
| Text after a matched collection in a value or item | Quote the entire value to keep the trailing text. |
| Unclosed inline collection | Close it on the line. For a multiline sequence write dash items, for a mapping write indented entries. |
| Initial `&`, `*` or `!` in a scalar | Quote the value to keep its text. |
| Folded, chomping or explicit indentation header | Use a keyed `\|` for multiline text and `^^` to join lines. |
| Bare `- \|` or another YAML header after a dash or in flow position | Put multiline text under a mapping key with `\|` (for example, `- text: \|`), or quote a one-line string. |
| Surrogate escape, including a pair of `\u` escapes | Write the scalar literally or with one eight-digit `\U` escape, e.g. `\U0001F600`. |
| `\0` | Use `\u0000` for U+0000. |
| Date-time spelling rejected by §6 step 5 | Write the date and time with `T` and a zone such as `Z` or `+01:00`, or quote the value for text. |

## 11. Versions and the YAML boundary

Lima has one version number for Core and References. An implementation carries the major version of the language it implements. From 2.0 onward a change to the reading of a conforming document, or a newly refused document, requires a new major version. A minor version may admit a form previously specified as an error, subject to the boundary below. It may add warnings or make the text more precise. Specified non-strict recovery on malformed input does not establish that spelling as a valid form. Resource limits may only be raised in a minor version. Lowering a maximum refuses previously valid input and requires a major version.

1. When an implementation deviates from a decision in the text, correct the implementation in a patch release. The language version does not change.
2. When the text left behaviour open, a minor version may decide it. No reading previously guaranteed by the language changes.
3. When the text made a decision and that decision proves wrong, collect its replacement for the next major version. A minor version may warn that a particular document will read differently in that major.

The baseline is YAML as used for front matter. Lima adjusts its reading of forms it already accepts. A new form must see use in real front matter, add no second spelling of something Lima already provides, and introduce no new concept. This excludes chomping indicators such as `|-`, block scalar items written `- |`, surrogate-pair `\u` escapes and a space separator in ISO date-time. Diagnostics for excluded forms are specified in §10.

| Difference from the baseline | What an author or consumer gains |
| --- | --- |
| Single document mapping, bounded keys, explicit indentation and restricted flow nesting | A small metadata tree with predictable ownership and finite resource bounds |
| One stripped block scalar form, with opt-in `^^` joins | Multiline field values with explicit join sites and no implicit final newline |
| Fixed scalar grammar, calendar days at UTC midnight and date-times with explicit zones | Portable values independent of locale and local time zone. In strict mode a YAML 1.1 timestamp gives the same instant or a date error. |
| Zoned ISO instant with seconds omitted, e.g. `2024-03-01T09:00Z` | Authors can express minute precision directly. YAML 1.1's timestamp type requires seconds. |
| No tags, anchors, merge keys, sequence spreading or general expression evaluation | Values can be read without constructing host objects, executing code or retaining aliases |
| Optional document and partial lookup with bounded chains | Authors can reuse metadata with forward lookup and predictable copy and interpolation rules |

## 12. Changes from Core 1.3 and References 2.1

Correcting an implementation that deviated from the earlier specifications does not change the language. The two parts now share one version. Examples use strict mode unless a recovery is named.

| Changed reading | Example and result in 2.0 |
| --- | --- |
| A quote inside a plain value stays text | `title: Don't panic # draft` gives `Don't panic`. `[don't, panic]` has two items. |
| Whitespace before the colon works for every key | `"long name" : 2` is an entry, including as the first key after a dash or inside braces. |
| Invalid flow key is diagnosed | `{x.y: 1, b: 2}` throws. Non-strict keeps `b` and warns. |
| Invalid entry-like block item is diagnosed | `- Step 1: Preheat` throws. Non-strict keeps the one string and warns. |
| A sequence-item block scalar marker is diagnosed at the dash | `- \|` throws even on the last line. Non-strict warns and keeps the marker. |
| Strict is the default | `parseCore("stray")` throws. Request `strict: false` to recover the empty mapping. The same default applies to `parse`. |
| Single quotes use doubling in keys and values | `'isn''t' : 'it''s'` gives key `isn't` and value `it's`. In `'end\'` the backslash survives and the last quote closes. Write `'it''s'` for the former `'it\'s'`. |
| Unquoted backslashes survive before a hash | `a: part\#one` gives `part\#one`. To include a hash after a space write `a: "part #one"`. |
| Tabs cease to supply indentation | A line starting with a tab before `key: 1` throws, or is skipped with a warning. A body line starting with a tab after a top-level `k: \|` retains the tab. |
| German dates and times cease to coerce | `01.02.2024`, `1.2.2024` and `01.02.2024 03:04:05` are strings without a diagnostic. |
| Slash dates and times cease to coerce | `2024/03/01` and `2024/03/01 03:04` are strings without a diagnostic. |
| A date-time requires a zone | `2024-03-01T09:00` formerly denoted 09:00 UTC. It now throws `INVALID_DATE`. Non-strict mode warns and keeps the text for this and each alternative timestamp spelling below. |
| The separator must be uppercase `T` | `2024-03-01 09:00:00Z`, the same text with a tab for the space, and `2024-03-01t09:00:00Z` receive the date diagnostic. |
| Fractional seconds receive a diagnostic | `2024-03-01T09:00:00.5Z` receives the date diagnostic. |
| Date-time fields require two digits | `2024-3-01T09:00:00Z`, `2024-03-1T09:00:00Z` and `2024-03-01T9:00:00Z` receive the date diagnostic. |
| A numeric zone requires two-digit hours, colon and minutes, immediately after the time | Replacing `Z` in `2024-03-01T09:00:00Z` with `+01`, `+1:00`, `+0100` or a space followed by `+01:00` receives the date diagnostic. |
| Escapes cannot introduce a surrogate by the eight-digit form | `"\U0000D800"` throws, or preserves the escape in non-strict mode. |
| Text inside a flow item after a matched collection is trailing content | `{title: [WIP] my post}` and `[[1] x]` throw. Non-strict mode retains `[WIP] my post` as the member value or `[1] x` as one sequence item. |
| Flow collection extent has a matching rule | `[a], [b]` is trailing content. `[a, "b]` is unclosed. Both recover as whole strings. The formerly accepted `x: {k: a]}` now throws for the mismatched `]`, or recovers as the string `{k: a]}`. |
| Whitespace-only block scalar lines count as empty at any indentation | In the document `"k: \u007c\n  one\n\u00a0\n  two"` (JSON notation), the U+00A0 line contributes a single empty line. The result is `"one\n\ntwo"`. |
| Empty lines interrupt a block scalar join | A body with `one`, an empty line, then `^^two` yields `one\n\ntwo`. A leading bare `^^` contributes no line. |
| Partial strings and mapping keys must be Unicode text | A host string containing an isolated surrogate fails partial validation even when unused. |
| Path selection can pass an unresolved sibling | In §9.2, `copy: ${record}` remains unresolved in non-strict mode, while `picked: ${copy.number}` yields 7. |
| Interpolation checks shape before member resolution | In §9.3, non-strict `see ${m}` throws even when `m` contains a missing reference. An array with both a missing element and a mapping also gives `INVALID_INTERPOLATION`. |

### 12.1 Calls and diagnostics

These examples give the observable checks and diagnostic choices introduced or made precise in this edition.

| Decision | Example |
| --- | --- |
| An explicit partial set must be a plain mapping | `parse("", {partials: []})` is a call error, as are a number, a `Map` and a class instance in that position. |
| Supplied options must have their declared type | `parseCore("a: 1", {strict: "yes"})` is a call error. So is `onWarning: 1`. In JavaScript an own `partials: undefined` fails the References type check or, in Core mode on `parse`, the presence check. |
| An enumerable symbol key fails partial validation | A partial set with a symbol name gives `INVALID_PARTIAL` without fields beyond code and message. A symbol key on partial `p` gives `partial: "p", path: "p"`. |
| Partial arrays must be dense | A two-element partial `p` missing its first element gives `INVALID_PARTIAL` at `p[0]`. |
| Invalid mapping keys are attributed to the containing mapping | A 129-code-point key in `p.settings` gives `partial: "p", path: "p.settings"`. A key containing an isolated surrogate has the same attribution. |
| Excess partial depth is attributed on descent | With `p` a chain of mappings each under key `k`, the error path for the seventeenth mapping is `p` followed by sixteen `.k` segments. |
| The combined partial budget is checked as nodes are visited | With `a` an array of 4,096 numbers and `b` a non-finite number, the node-count error wins before `b` is visited. It carries no `partial` or `path`. |
| Entry count precedes local errors | With `junk` followed by 129 recognised top-level entries, the error is `RESOURCE_LIMIT` at line 1. |
| Ownership precedes key decoding and length checks | In a sequence the mispositioned mapping line `"\q": 1` gives `INVALID_INDENTATION`. Non-strict mode skips even an overlong key at that position. |
| Warnings and errors have structured fields | For a second `a: 2` on line 3, the duplicate diagnostic carries `code: "DUPLICATE_KEY", line: 3, key: "a"` in either mode. |
| An intermediate interpolation that exceeds its limit fails at its own source | Given `label: ${summary}` and `summary: ${note} ${note}` with a 9,000-character `note`, the error names the first `${note}` in `summary`. |
| Direct array nesting has one insertion site | If `mid: ${array}` supplies the value of `- ${mid}`, the shape error names `${mid}`. |
| Partial validation is independent of host enumeration order | Of two non-finite partial numbers named `a` and `b`, validation selects `a` even if `b` was supplied first. |
| A malformed quoted key has one diagnostic at a mapping's key position | Both an unterminated quoted key ending in a colon and one with apparent text after the colon are unrecognised lines. |

§2 orders Core and partial errors. §9.4 orders token and final-result errors. §10 defines their public fields.
