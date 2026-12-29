# Lima 2.4 — LIMA Is Metadata Annotation

**Status:** Final · **Version:** 2.4.0

Lima is a language for front matter. This document specifies its Core reader and its References facility. A Core implementation reads document text. A full implementation also resolves references to document values and caller-supplied values. Both implement the same language version.

## 1. Values and source coordinates

A **document** is the Unicode text between the front matter delimiters. The caller removes the delimiters. Each character must be a Unicode scalar value. Controls, including U+0000, are permitted in strings. UTF-8 is the byte encoding. Bindings whose string type can represent ill-formed text must reject it.

A **mapping** associates distinct string keys with values. A **sequence** (array) is an ordered list of values. A **scalar** is a string, integer, float, boolean, null, or **UTC Instant** (a point on the UTC timeline at whole-second precision). A value is a scalar, a mapping or a sequence. The document root is a mapping. Mapping order and object identity have no meaning. Strings and keys are sequences of code points, compared exactly, without Unicode normalisation or case folding.

A **physical line** ends at CRLF, CR, LF or end of input. The first three each count as one line break. A **position** is a line number and a **column**, both one-based. The column of a character is one plus the number of Unicode code points before it on its physical line. A tab and a supplementary character each occupy one column. An **offset** within a line is its column minus one. Indentation comparisons below use offsets.

**Whitespace** comprises U+0009, U+000A–U+000D, U+0020, U+00A0, U+1680, U+2000–U+200A, U+2028, U+2029, U+202F, U+205F, U+3000 and U+FEFF. **Space** means U+0020. **Padding** consists of spaces and tabs. **Trim** removes padding at both ends of a slice. Whitespace other than padding and the line breaks U+000A and U+000D is **wide**. At a trimmed edge, immediately before an unquoted hash in the comment scan, or after a dash at the base of a block (§5.1 step 5) or where the text of an item starts (§5.2 step 2), wide whitespace is a strict `UNSUPPORTED_YAML` error naming the offending U+ number. Only this **dash-gap check** is bound to those two places: the edge and hash checks run where §§3–5 prescribe them. Report the first such character per boundary. In non-strict mode each such report is a warning and leaves the reading unchanged: wide whitespace is ordinary text, as in YAML. Only space and tab act as whitespace for comments, trimming, key separators, indentation and item dashes, so wide whitespace after a closing quote or bracket is trailing text. Whitespace within plain text or quoted content is data. An **empty line** contains only spaces and tabs, possibly none. A **comment line** has `#` as its first character after padding. **Indentation** is the number of consecutive spaces at the beginning of a line.

**Block form** expresses a mapping or sequence by line position and indentation. **Flow form** expresses one on a single line using brackets or braces. A **block scalar** is a string drawn from the lines following a mapping value written with `|` or `|-`. Non-strict mode also reads the **folded** block scalar that `>` or `>-` introduces (§5.3), and a quoted value that closes on a later line (§5.5).

An **entry** is a key and separator (§3) followed by its value. An entry with an empty inline value after comment removal and trimming is **bare**. An **item** in block form begins with a dash followed by padding or line end. An **object item** is a mapping with its first entry on the dash line. A **structural line** is a nonempty, non-comment line outside a block scalar body and outside the later lines of a quoted value that §5.5 reads. Its content begins immediately after its indentation. An **other line** is a structural line that supplies neither an entry nor an item.

A **partial** is a named value supplied by the caller (§8). A **reference** is a token selecting a document or partial value. An **edge** is one lookup required by an active reference. Core reads these spellings as ordinary text.

## 2. Entry points and order of processing

```text
parseCore(input, {strict?, onWarning?}?) -> mapping
parse(input, {mode?, partials?, strict?, onWarning?}?) -> mapping
```

Names and the mechanism for reporting an error may follow binding conventions. For the same input and options, conforming readers produce the same abstract Lima value, warnings and selected error. Mappings at every level have only their own members (prototype-free objects in JavaScript). JavaScript represents numbers by `number` and instants by `Date` with zero milliseconds. Python represents an instant by `datetime` in UTC with zero microseconds, and Go by `time.Time` in UTC with zero nanoseconds. Rust, whose standard library has no calendar time, represents an instant by a signed 64-bit count of seconds since the Unix epoch (`Instant.epoch_seconds`).

Each omitted option takes its specified default. A typed binding must represent every option so that a zero-initialised options value gives all the defaults. That value is what `Default::default()` returns in Rust, and the zero value in Go. A Go binding can express strictness with `Lenient bool`, whose zero value `false` selects strict behaviour. The logical `strict` option is a boolean, default **true**. Strict mode rejects the conditions in §10. With `strict: false`, the same table gives the recovery or mandatory error. Every recovery warns: a non-strict call returns a value that strict mode would refuse only after reporting at least one warning, at the line of each recovery. `onWarning` is an optional callback taking one structured diagnostic. A reader calls it as a plain function with that diagnostic as its only argument and hands it nothing of its own state, such as a receiver. A missing callback discards warning notifications. A reader must never send them to an implicit output channel. If the callback throws, its exception propagates. A callback that returns normally has no effect on values, errors or limits.

A Core-only binding provides `parseCore`. A full binding provides both entry points. Bindings which previously provided `parseReferences` must retain it as a deprecated alias of `parse` throughout Lima 2.x, with identical behaviour. Editor operations such as `outline` are outside the parse contract.

Perform these phases in order. An error in a phase ends the call before the next phase. The procedures specify observable behaviour. Implementations may combine passes when the result, positions and order of diagnostics agree.

1. Check the call contract:
   1. The input type is string.
   2. In JavaScript, an omitted, `undefined` or `null` options argument supplies no options. Otherwise require a plain object as defined in §8.1.
   3. Inspect the own enumerable properties by descriptor.
   4. An unknown key raises a call error naming the option.
   5. A declared accessor raises a call error without invoking it.
   6. Non-enumerable and inherited properties are outside the representation.
   7. For a proxy, prototype, own-key and property checks use the host reflection operations.
   8. Traps are caller code and their exceptions propagate unchanged.
   9. A data property with value `undefined` counts as omitted for every option in both modes. Apply defaults after this presence test.
   10. Reject incorrectly typed supplied options.
   11. On `parse`, the mode must be `"references"` (default) or `"core"`.
   12. In References mode a supplied `partials` must be a plain object.
   13. On `parse` in Core mode any supplied `partials`, even an empty mapping, is a call error.
   14. On the direct `parseCore` entry point only `strict` and `onWarning` are declared.
   15. Call errors are host argument errors without a Lima `code`. A host may attach its own throw-site coordinates.
   16. Dispatch Core mode directly to the Core reader with the shared options. That path does no partial ingestion, token recognition, position tracking for References or resolution.
2. In References mode validate and copy **all** partials, including unused ones, by §8. The default set is empty.
3. Validate the original text. Report the first ill-formed character at its physical line, counting CRLF and CR even before normalisation. Then check original UTF-8 byte length (§7). Replace each physical line break with LF. Preserve the line text and physical positions, including trailing spaces. In particular a leading U+FEFF remains a character. Like any wide whitespace before a top-level key, it belongs to the key's spelling (§3).
4. Count all lexically recognised top-level entries before parsing their values or reporting any errors in individual entries or lines. Count a line starting at offset zero with a §3 key and block separator, including a bare key at end of input. For this count recognise a delimited key by its boundaries before checking escapes or decoded length. Include every duplicate. If the count exceeds the limit, report it even if an earlier line has an invalid value, spelling or duplicate.
5. Read the Core document:
   1. Read Core structure (§5), processing member keys before their values and siblings in source order.
   2. Determine ownership and member kind before interpreting a member.
   3. For a line or flow item that is skipped, perform only the lexical checks needed to skip it. Neither decode its key or value nor measure their lengths.
   4. Within an accepted entry's key, check spelling and quote boundaries, then apply §3 step 3.
   5. For a value use §§4–6, then check the length of any string produced.
   6. Complete a block scalar at its header before resuming the surrounding structure.
   7. Emit each prescribed warning as its recovery is applied.
   8. Stop at the first **local error**, a failure while reading an individual line, key or value in this phase. The input, byte and entry-count checks have already succeeded.
   9. Check the depth of the completed Core tree last, including when it contains no references.
6. For a Core call return that mapping. For a References call check reference syntax in the surviving document members (§9.1), then resolve them. Select **one** error from token and final-result failures together by §9.4. Otherwise warn at each unresolved token the result keeps (§9.4 step 6) and return the resolved mapping.

Examples give the complete document as a JSON string and the returned mapping in JSON notation. In a result, a float always has a decimal point or exponent (for example `1.0` or `1e21`), and an integer has neither. An instant is written as `{"$instant":"2024-03-01T00:00:00Z"}`. To print a nested mapping whose members resemble an example marker, wrap its members in `{"$mapping":{…}}`. The root always lists mapping members directly. A bare JSON string always denotes text. In table strings `\u007c` represents a vertical bar. They use `parse` unless an Entry point column names another. Options, in their own column when shown, are JavaScript expressions. A document or result string too long to show is given as the JavaScript expression that builds it. A row with an empty Strictness cell gives one outcome for both settings. An As called row gives the outcome of the call exactly as shown, for options that set strictness or test its default. Otherwise a Strict row is followed by a Non-strict row, which leaves the call cells empty. Diagnostics show their structured fields, omitting the binding's message. Warnings, in their own column, are shown in delivery order.

<!-- examples -->

| Document (JSON string) | Options | Strictness | Result | Warnings |
| --- | --- | --- | --- | --- |
| `"a: \"\\q\"\njunk"` | | Strict | Error `{"code":"INVALID_ESCAPE","line":1}` | |
| | | Non-strict | `{"a":"\\q"}` | `{"code":"INVALID_ESCAPE","line":1}`, `{"code":"UNRECOGNIZED_LINE","line":2}` |
| `"a: ${missing}\njunk"` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":2}` | |
| | | Non-strict | `{"a":"${missing}"}` | `{"code":"UNRECOGNIZED_LINE","line":2}`, `{"code":"UNRESOLVED_REFERENCE","line":1,"column":4,"token":"${missing}"}` |
| `"\ud800"` | `{partials: {"bad.name": 1}}` | | Error `{"code":"INVALID_PARTIAL","partial":"bad.name"}` | |
| `"junk"` | `null` | As called | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | |
| `"junk"` | `undefined` | As called | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | |
| `"a: 1"` | `{mode: "core", partials: undefined}` | | `{"a":1}` | |
| `"a: 1"` | `{mode: "references", partials: undefined}` | | `{"a":1}` | |

<!-- /examples -->

## 3. Keys, separators and quoted text

Grammar in this document is normative. If a grammar production and its procedure disagree, the procedure is authoritative. In the EBNF, juxtaposition means concatenation, `|` alternatives, `[ ]` an option, `{ }` repetition, and quoted terminals stand for their literal characters (backslash has no metasyntactic meaning). Named scanner terminals have the boundaries specified by their procedures. Grammar describes well-formed syntax. Range checks, ownership and recovery use the procedures, including on input outside the grammar.

```ebnf
W             = " " | tab ;
gap           = { W } ;
tab           = ? U+0009 ? ;
digit         = "0" | nonzero ;
nonzero       = ? "1" through "9" ? ;
hex           = digit | ? ASCII A through F or a through f ? ;
initial       = ? Unicode 18.0.0 general category L or N ? | "_" ;
key-char      = initial | ? Unicode 18.0.0 general category M ? | ":" | "-" | "*" | "·" | "/" ;
name          = initial { key-char } ;
key           = name | quoted ;
sep           = ":" ( " " | tab ) ;
block-sep     = sep | ":" (? at physical end of line or input ?) ;
```

After §5.1 determines ownership, at the start of a block member, sequence item or inline key or value, an unquoted `?` followed by padding or the end of the slice introduces an unsupported explicit YAML key. This check takes precedence over an implicit mapping or invalid key at that site. In non-strict mode warn and keep a value or sequence item as text. Skip a block mapping member. In a flow mapping skip the member if it has a separator, otherwise recover the mapping as its whole spelling.

The literal `·` is U+00B7 MIDDLE DOT. Readers need category data for the exact Unicode Character Database version in the grammar. Unassigned, control and format characters have none of the listed categories. A quoted key may contain any representable string, including the empty string and a decoded newline. An empty unquoted key is invalid.

1. At the key's start, a leading quote opens a delimited key. Find its end on the same line by §3.1. In looking for the separator pass over that region. In all other key text a quote is ordinary. Take the **first** colon outside the region physically followed by space or tab, or, outside flow, ending the line. In block form when searching for an entry, stop at the start of an inline comment (§4). A physical `:` before U+00A0 fails the separator test.
2. Recognise the key candidate:
   1. Take the source before that colon. For recognition set aside the whole run of whitespace at each end, wide whitespace and padding in any order.
   2. The remaining candidate must match the complete `key`, be a typed scalar candidate requiring quotes under step 3, or be a plain key candidate under step 4.
   3. A key starting with a quote must end at its closing quote.
   4. Count recognised candidates in §2 before emitting diagnostics.
   5. All contexts allow padding before the colon.
   6. Only a flow-item or dash prefix can supply padding before a key in addition to block indentation.
   7. Apply the §1 diagnostic to wide whitespace at either edge before reporting an invalid spelling. For a recognised block key report in source order: the leading edge, then the wide whitespace that the separator search of step 1 passed over before a hash, then the trailing edge.
   8. On recovery a malformed candidate follows the usual invalid-key rule for its position.
   9. If removing only padding leaves a nonempty spelling of wide whitespace, use that spelling as the recovered name.
   10. For recognised keys, retain the spelling between its space-and-tab boundaries, including each run set aside that holds wide whitespace, even when a quote follows it.
3. Interpret the key:
   1. Decode a quoted key exactly as a quoted value. Keys are text.
   2. For an unquoted candidate apply the scalar forms of §6 steps 2–6. Ordinary names, lowercase `true`, `false` and `null`, and safe integers whose canonical decimal spelling is the key itself still need to match `name`. A float, an instant, a scalar refused by those steps, or a scalar whose text as a key would change (including `~` and `-0`) requires quotes, and so does a plain key candidate (step 4). Report `UNSUPPORTED_YAML` in strict mode, in every position of a key. On recovery warn and use the exact source spelling: the key is text, and a reference spelled in it is not active (§9.1). A candidate with wide whitespace at an edge has the diagnostic of that edge (step 2.7) and none from this step.
   3. Check every decoded key at every mapping level against §7.
   4. A second or later occurrence of the same decoded key in **that mapping** is a duplicate, even between the first key after a dash and a later sibling. In non-strict mode parse each occurrence and replace the old member with the new one. References sees the last value.
4. Test for a **plain key candidate**, a key that YAML reads as a plain scalar. The test promises one direction: a candidate that a YAML processor reads as anything other than the string of its spelling is no plain key candidate. It does not promise the other direction: it refuses some candidates that every processor reads as that string, and a refused candidate stays malformed (step 2.8). The promise is about the candidate as a key, and Lima's rules around it stay as they are for every key. A U+FEFF that starts the document is a character of the first key's spelling (§2 step 3), where a YAML processor reads a byte order mark. The whitespace that step 2.1 set aside belongs to the key's spelling and not to the candidate of this test, so `\u00a0-1` is refused for its candidate `-1`. A colon before a tab is a separator (step 1), where some YAML processors refuse the tab. The test applies to a remaining candidate that matches neither `name` nor a typed scalar candidate of step 3:
   1. YAML 1.2.2 (the revision of 2021-10-01) is normative for the plain scalar: the candidate must match `ns-plain-one-line(c)` of its §7.3.3, in the context BLOCK-KEY for a block entry and for an entry of an object item, and FLOW-KEY in a flow collection. This step states only what YAML cannot.
   2. A space is YAML's white space. Every other character that sub-step 3 admits is a non-space character for YAML's productions, so wide whitespace inside the candidate is text, and so is U+FEFF. The character that YAML requires after a first `-`, `?` or `:` is the one after it on the line, also where step 2.1 set that character aside.
   3. A candidate holds only characters that YAML prints (`c-printable`, YAML 1.2.2 §5.1) and none that a YAML processor takes for a line break: no C0 control (U+0000 through U+001F, the tab among them), no U+007F, no C1 control (U+0080 through U+009F), no U+2028 or U+2029, and no U+FFFE or U+FFFF. The same holds for the whitespace that step 2.1 set aside at either edge and for the padding on either side: a tab in the padding before the candidate, or between it and its colon, makes no candidate.
   4. In a flow collection a candidate that holds `?` or starts with `:` is none. YAML processors differ there (YAML test suite, tag `data-2022-01-17`, cases 652Z and JR7V).
   5. The candidate must be a string for YAML processors: it is not the merge key `<<`, and with every `_` removed it does not match `yaml-typed-key` (§6). The production is a superset of what the integer, float and timestamp types of YAML 1.1 and the number and date syntax of YAML processors take and step 3 does not: a number of the core schema that is a negative integer or that an underscore hid from step 3, a number with a base prefix in either case, where a sign may follow the prefix of base two or eight, a number in base sixty, and a date before a clock whose minutes or seconds may have one digit. It checks no range, no calendar and no place of an underscore, and it takes a prefix without digits, which is what `-0x_` leaves, at which a processor fails. So the test refuses some candidates that every processor reads as a string, such as `_1.5`, `-0x` and `2024-2-30 1:2:3`. Every other candidate is a string, also one that starts with a digit, a sign or a point, as `2 words`, `1.2.3`, `-a1` and `.v2` do. YAML 1.1 gives `=` the type of a value, and the key that processors construct for it is the string `=`, so `=` is a plain key candidate.
   6. A document marker is `---` or `...` at the start of a line before a space, a tab or the line end. A candidate that starts with such a marker is none. A candidate elsewhere on its line is not affected, and neither is one whose three characters are followed by another character, as in `---x: v`, or by its colon, as in `---: v`.
   7. The colon of the separator stands at most 1024 characters beyond the start of the key's spelling (step 2.10): the spelling and the padding before the colon have at most 1024 characters together. YAML 1.2.2 §7.4.2 bounds an implicit key so, and YAML processors refuse a longer one. A candidate beyond the bound is none.

<!-- examples -->

| Document (JSON string) | Strictness | Result | Warnings |
| --- | --- | --- | --- |
| `"a:b: c\n'a ' : b\n42: x"` | | `{"42":"x","a:b":"c","a ":"b"}` | |
| `":"` | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | |
| | Non-strict | `{}` | `{"code":"UNRECOGNIZED_LINE","line":1}` |
| `"Autor/in: x\nAutor/-in: y"` | | `{"Autor/in":"x","Autor/-in":"y"}` | |
| `"/a: 1"` | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | Non-strict | `{"/a":1}` | `{"code":"UNSUPPORTED_YAML","line":1}` |

<!-- /examples -->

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
3. After `\x`, `\u` or `\U` consume respectively up to two, four or eight consecutive hex digits. Exactly that many must be present and the number must be a Unicode scalar value (at most U+10FFFF, outside U+D800–U+DFFF). Each escape stands on its own. Two surrogate escapes never combine. For other unknown escapes consume the backslash and following character. On an invalid escape strict mode reports it, and non-strict mode warns, copies the consumed spelling unchanged and continues decoding. This applies equally to keys and values.

## 4. Inline values

### 4.1 Scanning a physical slice

Apply this procedure once to the whole value after an entry separator or item prefix. For an object item first identify its key under §§3 and 5.2. Retain the source slices, including whitespace after colons inside flow collections.

1. Handle a value that takes further lines:
   1. At a block mapping entry (including an object item's key), trim the raw value to **test** for exactly `|` or `|-`. If either matches, read §5.3 immediately.
   2. If only removing a comment leaves one of these headers, report `UNSUPPORTED_YAML` with the block scalar hint. In non-strict mode warn and read the header as a string.
   3. A raw value that trims to exactly `>` or `>-` is a folded header. Strict mode reports `UNSUPPORTED_YAML` at it with the block scalar hint. Non-strict mode warns once at the header. It reads the body by §5.3 step 5, or, where YAML rejects that body, the header as a scalar under §6 step 1.
   4. A folded header before a comment is a scalar under §6 step 1.
   5. No other context takes a block scalar body.
   6. A quoted value over several lines can begin in non-strict mode, at a block mapping entry (including an object item's key) and at a block sequence item read as an inline value (§5.2 step 4): the first character of the raw value after padding is a quote, and §3.1 finds no closing quote on that line. Read §5.5 first. A value that §5.5 reads is complete, and the steps below do not apply to it.
   7. Strict mode, every other context, and a value that §5.5 does not read keep to the line, which the steps below read as they read every line. A quote inside a flow collection and the quote of a key never continue on a later line.
2. Scan quotes and flow boundaries:
   1. Scan left to right, initially at the start of a value. A quote opens a region only as the first character after padding of the whole value, of an item after a flow opener or comma, or of a flow-mapping value after its first separator.
   2. In non-strict mode a quote also opens a region where the value of an implicit pair would begin: as the first character after padding that follows the colon of a flow sequence item (§4.2 step 5), where that colon is a `sep`. The colon of an item is one colon, and a later colon opens no such start: in `[a:[]: "b,c"]` the colon of the item stands before a bracket, so the quote is ordinary and the comma ends the item. Strict mode scans without that start, so the error it selects in such an item is that of the ordinary scan.
   3. Pass over the entire quoted region by §3.1, through line end if unclosed. After it, stay outside quotes until a new start.
   4. A quote encountered within plain text has no effect, including after a colon in a plain sequence item.
   5. Use §4.2 to recognise flow boundaries.
   6. Outside a flow collection a comma, colon or bracket in plain text creates no new start.
3. Outside a quoted region, the first `#` at the start of the entire value or physically preceded by padding ends the slice. A hash immediately after wide whitespace gives the §1 diagnostic and starts no comment. Discard the comment and the rest of its line. Evaluate the preceding character **before** trimming and only once, also for flow items. A backslash is an ordinary character outside double quotes.
4. Interpret the surviving value:
   1. Trim the surviving whole slice. Wide whitespace at a value or flow-item edge gives the §1 diagnostic and stays in the slice.
   2. An empty slice leaves an entry bare or an item null. Otherwise dispatch on its first character.
   3. A leading quote requires a matching close at the end of the trimmed slice. A missing close or trailing text takes the quote error/recovery of §10 before any escape decoding.
   4. For a complete quoted slice return the string decoded by §3.1.
   5. A leading `[` or `{` selects §4.2. Otherwise convert the entire unquoted scalar by §6.
   6. Apply this dispatch to already delimited flow values without a second comment scan.
   7. Empty flow-mapping values are null.
5. Keep the original positions corresponding to the surviving value text for References (§9.1). On a whole-string fallback retain the trimmed, comment-stripped spelling, delimiters included. Do not repair a quote, insert a missing bracket or decode any escapes in that spelling.

<!-- examples -->

| Document (JSON string) | Strictness | Result | Warnings |
| --- | --- | --- | --- |
| `"k: \u007c\t\n  text"` | | `{"k":"text\n"}` | |
| `"k: \u007c # note"` | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | Non-strict | `{"k":"\u007c"}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| `"x: [#x,a#b]"` | | `{"x":["#x","a#b"]}` | |
| `"x: [a, #x]"` | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | Non-strict | `{"x":"[a,"}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| `"k: \u007c- # note"` | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | Non-strict | `{"k":"\u007c-"}` | `{"code":"UNSUPPORTED_YAML","line":1}` |

<!-- /examples -->

### 4.2 Closing and splitting flow collections

The matching procedure is shared with the comment scanner. Delimiter matching comes before interpreting item values. It needs no knowledge of References.

1. When a value begins with `[` or `{`, push its expected closer (`]` or `}`). In a collection frame track the start of its current item and the colon of that item: in a mapping its first `sep`, in a sequence the first colon that meets the test of step 5. At the start of a mapping item the scanner expects a key. On scanning a quoted region at one of the starts in §4.1, ignore brackets, commas, colons and hashes throughout that region.
2. Outside quote regions, push an expected closer for **each** `[` or `{`. An opener at the start of a sequence item or of a flow-mapping value introduces a collection frame. Every other opener, including one where a key is expected or after the colon of a sequence item, introduces a balancing pair in the current text. Within such a pair all further openers are balancing pairs, commas and colons are ordinary text, and quotes cannot open regions. Apply the comment test of §4.1 while scanning.
3. Finish matching the outer collection:
   1. A closer must match the top of the stack. On mismatch, or at the end of the surviving slice with anything still on the stack, the **whole outer value** is malformed. A closer inside an unterminated quoted region cannot close a collection.
   2. The first pop that empties the stack closes the outer value.
   3. After the §1 whitespace check, any remaining text after that closer and before a comment is trailing content, even another complete collection.
   4. These conditions give `INVALID_FLOW_SYNTAX` in strict mode. Non-strict mode warns and takes a whole-string fallback.
   5. Matching takes precedence over checks on inner nesting.
   6. After the outer close or a mismatch, scan any remaining suffix as plain text for its comment boundary.
4. Split and visit the items:
   1. For a matched frame, split at commas at its own stack level.
   2. An interior of only padding with no comma is the empty collection. Otherwise keep all slices.
   3. Visit the slices from left to right. Apply the §1 check to the leading edge of a slice as it is visited, and to its trailing edge with its value: in a sequence before step 5, in a mapping at step 6.
   4. For an empty trimmed slice, strict mode errors. Non-strict mode warns, ignores a trailing empty slice and otherwise adds a null in a sequence or skips the item in a mapping.
   5. Apply steps 5–6 to each nonempty slice as it is visited.
5. Read the nonempty items:
   1. For each nonempty sequence item check for a colon at its own stack level outside quotes followed by a space, tab, comma, bracket or brace. This includes a colon at the end of the item before its comma or closer. The first such colon is the colon of the item, and the scan of §4.1 step 2 has used the same one.
   2. Such an implicit mapping is a strict `INVALID_FLOW_SYNTAX`. On recovery warn.
   3. The item is an **implicit pair** if that colon is a §3 `sep`, the source before it is a recognised key candidate (§3 step 2) and the slice after it does not begin with `[` or `{` after padding. A plain key candidate is recognised, so `[a b: 1]` is a pair. A pair supplies the mapping YAML reads for the form, holding that one member.
   4. Its key and value are read as Lima reads a member: process the key by §3 and take the trimmed slice after the separator as its value for step 6, null when empty. Both undergo Lima's conversion and recovery and can add warnings of their own, so `[a: True]` is the mapping with the boolean true and `[a: 007]` the mapping with the string `"007"` (§6 step 6), each with a second warning.
   5. Report in this order: the item's leading edge, its trailing edge, the implicit mapping, then what the key and the value report.
   6. Keep every other such item, trimmed, as a string. A colon without padding after it makes no pair, as it makes no separator in a flow mapping: `[a:]` stays text, and `["a":1]` is text after a closing quote (§4.1 step 4).
   7. A sequence item without such a colon supplies its trimmed slice as the value for step 6.
   8. For a mapping item use the first §3 `sep` at its own stack level in the **untrimmed** item, outside a quoted key.
   9. Without a separator, apply the §1 check to the item's trailing edge. Then strict mode errors and non-strict mode warns and returns the whole spelling of that mapping as a string.
   10. With a separator but an invalid key, strict mode errors and non-strict mode warns and skips just the item.
   11. Process a valid key by §3 and take the trimmed slice after its separator as the value for step 6. A key that requires quotes is valid, a typed scalar candidate and a plain key candidate alike: §3 step 3 reports it, and on recovery `{a b: 1}` has the member `a b`.
   12. A mapping nested as a sequence item has its own recovery scope.
   13. Earlier emitted warnings stand even if a later item causes a whole-mapping fallback.
6. Read the item values:
   1. Check nesting only on a value reached from step 5.
   2. If it begins with a matched collection, first check whether anything follows its closing delimiter in the trimmed value. Trailing text is a strict `INVALID_FLOW_SYNTAX` error. On recovery warn, use the entire item value or member value as a string and continue with the next sibling.
   3. If the collection fills the value, the only permitted child is a mapping directly inside an outermost flow sequence. Read that mapping by this procedure. Every other complete collection in child position is forbidden nesting in both modes.
   4. For other values use §4.1 step 4.
   5. A flow collection in a *block* sequence item follows §5.2.

<!-- examples -->

| Document (JSON string) | Entry point | Strictness | Result | Warnings |
| --- | --- | --- | --- | --- |
| `"x: [don't, stop]"` | | | `{"x":["don't","stop"]}` | |
| `"x: {n: ${n}}"` | `parseCore` | | `{"x":{"n":"${n}"}}` | |
| `"x: [a], [b]"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | Non-strict | `{"x":"[a], [b]"}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| `"x: [[x]"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | Non-strict | `{"x":"[[x]"}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| `"x: [{k: 1]"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | Non-strict | `{"x":"[{k: 1]"}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| `"x: {k: [x}"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | Non-strict | `{"x":"{k: [x}"}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| `"x: [\"x\\]"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | Non-strict | `{"x":"[\"x\\]"}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| `"x: [a, \"b]"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | Non-strict | `{"x":"[a, \"b]"}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| `"x: {k: ${v}"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | Non-strict | `{"x":"{k: ${v}"}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}`, `{"code":"UNRESOLVED_REFERENCE","line":1,"column":8,"token":"${v}"}` |
| `"x: [[1] x]"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | Non-strict | `{"x":["[1] x"]}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| `"x: [{a: 1} x]"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | Non-strict | `{"x":["{a: 1} x"]}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| `"x: {title: [WIP] my post}"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | Non-strict | `{"x":{"title":"[WIP] my post"}}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| `"x: {k: [x]}"` | | | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| `"x: {@y: [1], b: 2}"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | Non-strict | `{"x":{"b":2}}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| `"x: {b, a: [1]}"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | Non-strict | `{"x":"{b, a: [1]}"}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| `"x: {[a]: 1, b: 2}"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | Non-strict | `{"x":{"b":2}}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| `"x: {[\"a]\": 1}"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | Non-strict | `{"x":{}}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| `"x: {k: }"` | | | `{"x":{"k":null}}` | |
| `"x: {k:}"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | Non-strict | `{"x":"{k:}"}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| `"x: {a: \"x, y\"}"` | | | `{"x":{"a":"x, y"}}` | |
| `"x: [a: \"x, y\"]"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | Non-strict | `{"x":[{"a":"x, y"}]}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |

<!-- /examples -->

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

The `plain` terminal excludes a leading quote or flow opener and the explicit key indicator of §3 and the strict errors of §4.1 step 1, §4.2 step 5, §5.2 step 4 and §6. At flow level it may contain balanced delimiters embedded in text. Padding around members and commas is distinct from the physical space or tab required by `sep`.

## 5. Block ownership

### 5.1 Mapping entries and indentation

Start with a mapping at base indentation zero. Apply the following rules to the next physical line, always starting in the innermost open structure. To **retry** a line is to leave it unconsumed for the enclosing structure. To **skip** a line on recovery is to warn at it with the code §10 gives and read nothing from it. End of input closes all open structures.

1. An open block scalar first takes its body by §5.3. Outside that body, skip empty and comment lines. On a remaining structural line, if the initial run of spaces and tabs contains a tab, report invalid indentation. In non-strict mode emit one warning per such line and skip it without changing any open structure, including a pending bare key. Never assign a width to the tab. A tab after a dash or a key separator is outside indentation.
2. After an entry whose value is bare, let *k* be the offset of its first key character. Look at the next remaining structural line. If its indentation is greater than *k*, open an undecided block at that line's indentation and retry it there. Even an other line establishes this base. If the line is an item at *k*, open a **compact sequence** at *k* and retry it there. Otherwise the value is null and the enclosing structure reads the line. An undecided block that closes without a member also yields null.
3. Determine ownership around the object item:
   1. In an object item (§5.2), after any pending bare key has taken its block, let *d* be the dash offset and *k* the first key offset. An entry at *k* is another member of this item's mapping.
   2. An item or other line at *k* is erroneous and skipped on recovery.
   3. A deeper line than *k* has invalid indentation and is skipped on recovery.
   4. A line between *d* and *k* ends the item and is skipped on recovery from invalid indentation.
   5. A line at *d* or less ends the item. Retry that line in the surrounding sequence.
   6. The dash-gap check (§1) does not run at *k*. After a bare entry an item at *k* opens a compact sequence (step 2), but a dash followed by wide whitespace begins no item and opens none. A line at *k* that starts with such a dash is read as any other line there, with the key checks of §3. They report that whitespace where it is an edge of a key candidate, as U+00A0 is before the separator of the line `"-\u00a0: 2"`, whose dash is a plain key candidate (§3 step 4).
4. In any other block at base *b*, a line less indented than *b* closes the block: retry it in its parent. In a compact sequence, a line at *b* that is not an item also closes the sequence and is retried. A line deeper than *b* that none of steps 1–3 took has invalid indentation and is skipped on recovery. This includes deeper lines after an inline value, after a bare dash, or before the first top-level key.
5. Process the block at its base:
   1. At *b*, an entry adds a mapping member and an item adds a sequence element. The first such member fixes an undecided block's kind. The document root already has mapping kind. A line whose key requires quotes (§3 step 3) is an entry in both modes. Where the block takes the entry, strict mode reports its key, and on recovery `long name: x` adds the member `long name`. Where the entry is a member of the wrong kind, sub-step 2 refuses the line and its key is not reported.
   2. An other line, or a member of the wrong kind, is erroneous and skipped on recovery (§10). Skipping at the base neither resets it nor fixes the kind.
   3. An item could begin at *b* (§1), whatever the kind of the block: where a line at *b* starts with a dash followed by wide whitespace, make the dash-gap check first. The line is no item. Then classify it by sub-steps 1 and 2 as any line at *b*: it is an entry where §3 recognises its key, as `-\u00a0a: 1` is with the plain key candidate `-\u00a0a`, and an other line otherwise. The dash-gap check and the key checks of §3 are independent: where the character after the dash is also the trailing edge of the key candidate, as in `-\u00a0: 2`, each reports it. A compact sequence closes on such a line first (step 4), and the structure that retries it decides: a block checks at its base, an object item not at its key offset (step 3).
   4. Read the next line.
   5. An empty document yields an empty mapping.

The indentation increment may be any positive number of spaces.

<!-- examples -->

| Document (JSON string) | Strictness | Result | Warnings |
| --- | --- | --- | --- |
| `"color: #ff0000\n# note\n  shade: red"` | | `{"color":{"shade":"red"}}` | |
| `"color: null\n  shade: red"` | Strict | Error `{"code":"INVALID_INDENTATION","line":2}` | |
| | Non-strict | `{"color":null}` | `{"code":"INVALID_INDENTATION","line":2}` |
| `"p:\n  - x\n  \"\\q\": 1"` | Strict | Error `{"code":"INVALID_INDENTATION","line":3}` | |
| | Non-strict | `{"p":["x"]}` | `{"code":"INVALID_INDENTATION","line":3}` |
| `"s:\n  a: 1\n  -\u00a0z"` | Strict | Error `{"code":"UNSUPPORTED_YAML","line":3}` | |
| | Non-strict | `{"s":{"a":1}}` | `{"code":"UNSUPPORTED_YAML","line":3}`, `{"code":"INVALID_INDENTATION","line":3}` |
| `"s:\n  - a: 1\n    -\u00a0z"` | Strict | Error `{"code":"INVALID_INDENTATION","line":3}` | |
| | Non-strict | `{"s":[{"a":1}]}` | `{"code":"INVALID_INDENTATION","line":3}` |
| `"s:\n  - a: 1\n    -\u00a0: 2"` | Strict | Error `{"code":"UNSUPPORTED_YAML","line":3}` | |
| | Non-strict | `{"s":[{"a":1,"-\u00a0":2}]}` | `{"code":"UNSUPPORTED_YAML","line":3}` |
| `"s:\n  - a:\n    - x"` | | `{"s":[{"a":["x"]}]}` | |
| `"s:\n  - a:\n    -\u00a0x"` | Strict | Error `{"code":"INVALID_INDENTATION","line":3}` | |
| | Non-strict | `{"s":[{"a":null}]}` | `{"code":"INVALID_INDENTATION","line":3}` |

<!-- /examples -->

### 5.2 Sequence items

1. After the dash, pass over padding, preserving source offsets. Wide whitespace there begins the item's text (§1). End of line or a comment at that point gives a null item.
2. Handle collection syntax in the item:
   1. If the first character is `[` or `{`, match the outer collection and check trailing text by §4.2 steps 1–3.
   2. For a complete `[...]`, strict mode reports the nested sequence and non-strict mode warns and inserts one null. Neither mode interprets or measures its contents.
   3. Otherwise apply §4, including whole-string recovery for a malformed opener or trailing text.
   4. A second item prefix introduces a forbidden nested block sequence. On recovery warn once at that line and insert one null for the nested sequence and its body. The deeper lines that follow belong to that body. Pass over them without a further warning, apart from the tab warning of §5.1 step 1.
3. Look for an object item:
   1. Otherwise look for a physical block separator as in §3, before trimming the item or removing a comment. A leading quoted region protects a colon inside it.
   2. If there is a separator, a valid key starts an object item. Read that entry exactly as a block mapping entry, including a bare key, compact sequence or block scalar, and resume at §5.1 step 3. A key that requires quotes is valid (§3 step 3): on recovery `- long name: x` is an object item with the member `long name`, as YAML reads it, and the hint for a plain key candidate there names both ways of sub-step 4.
   3. Measure the offset of the recovered key at its first retained character. A tab still occupies one column.
   4. If the candidate key is invalid, reject the item in strict mode. On recovery warn and keep the trimmed, comment-stripped item text as one string. Quoting the key makes an object item. Quoting the entire item makes a scalar string.
4. Without a separator, read an inline value. An item whose trimmed, comment-stripped spelling is exactly `|` or `|-` is unsupported even at end of input. On recovery warn and keep that spelling as a string. It opens no body. Any following lines are processed by §5.1.

<!-- examples -->

| Document (JSON string) | Strictness | Result | Warnings |
| --- | --- | --- | --- |
| `"s:\n  - - one\n    - x\n  - -2"` | Strict | Error `{"code":"INVALID_INDENTATION","line":2}` | |
| | Non-strict | `{"s":[null,-2]}` | `{"code":"INVALID_INDENTATION","line":2}` |
| `"s:\n  - k:\u00a0# note\n  - text # note: x"` | Strict | Error `{"code":"UNSUPPORTED_YAML","line":2}` | |
| | Non-strict | `{"s":["k:\u00a0# note","text"]}` | `{"code":"UNSUPPORTED_YAML","line":2}` |

<!-- /examples -->

### 5.3 Block scalar body and continuation

The header's key offset *k* applies also to the first key of an object item. Contents are literal: a hash, quote, bracket or apparent entry in the body is text. Steps 1 to 4 read the body of a literal header (`|`, `|-`). Step 5 reads the body of a folded header (`>`, `>-`), which YAML defines.

1. Starting on the line after the header, take empty lines (spaces and tabs only). If the first nonempty line has more than *k* leading spaces, its indentation fixes the body indentation. Take that line and each following empty line or line with at least the body indentation. Stop before any other line. Retry it under §5.1, including a less-indented comment.
2. Remove the body indentation from each line that reaches it. Keep the entire remainder, including surplus spaces and any tab after the body indentation. A shorter empty line supplies the empty string. If no line fixes the indentation, every line supplies the empty string. Report `INVALID_INDENTATION` on an empty body line containing a tab, or on a leading empty line longer than the indentation fixed by the first nonempty body line. Warn once per offending line on recovery and keep its dedented text. This step visits every body line before a later step joins any, so its diagnostics precede a failure of the string bound (§7).
3. Process literal line continuations:
   1. Start an empty list of output strings. Visit the dedented strings in order. If a string does not start with the two characters `^^`, append it to the list, including when its length is zero.
   2. Otherwise remove the two characters.
   3. Discard a zero-length remainder.
   4. For a positive-length remainder, if the last output string exists and has positive length, append one space and the remainder to it. Otherwise append the remainder as a new output string. A line of surplus spaces has positive length and can receive a join. Do not trim again.
4. Remove trailing zero-length output strings. If the list is empty, return the empty string for either header. Otherwise join the lines with one LF between adjacent lines. For `|` (clip), append one final LF, including at end of input without a physical line break. If the last line was joined with `^^`, the LF follows the joined text. For `|-` (strip), append nothing. Preserve each retained source character's physical position for §9.1.
5. Read the folded body:
   1. A folded body is read in non-strict mode only (§4.1 step 1), and steps 1 to 4 do not apply to it.
   2. YAML 1.2.2 (the revision of 2021-10-01) is normative for its extent and its value: §8.1.1 of that specification for the content indentation, the chomping and the trailing comment lines, and §8.1.3 for the folding. This step states only what YAML cannot.
   3. The scalar is a block scalar without an indentation indicator whose parent, a mapping entry, has the indentation *k*, with clip chomping for `>` and strip chomping for `>-`.
   4. Its input is the physical lines after the header line. A line break ends each of them, except the last line of a document that ends without one.
   5. A space and a tab are YAML's, and every other character of a line is a non-space character for YAML's productions, also one that YAML's character set excludes (§1).
   6. Each character of the value keeps its physical position for §9.1, and a space or LF that folding or chomping supplies has none.
   7. §5.1 reads the lines after the scalar, also a line that fits nowhere in YAML: that is no rejection of the body.
   8. Where YAML processors differ, Lima reads as the YAML test suite does (tag `data-2022-01-17`, cases R4YG and S98Z): the first line that is not only spaces is content where it has more than *k* leading spaces, also where it starts with `#`.
   9. Where YAML 1.2.2 rejects the body, as its §8.1.1.1 does for a leading empty line with more spaces than that first content line, Lima reads no body. The header is then the scalar of §6 step 1, a string with its warning, and §5.1 reads every line after the header.

<!-- examples -->

| Document (JSON string) | Strictness | Result | Warnings |
| --- | --- | --- | --- |
| `"d: \u007c\n  ^^\n  next"` | | `{"d":"next\n"}` | |
| `"d: \u007c\n\n  ^^first"` | | `{"d":"\nfirst\n"}` | |
| `"d: \u007c\n  first\n\n  ^^second"` | | `{"d":"first\n\nsecond\n"}` | |
| `"d: \u007c\n  first\n  ^^\n  ^^\t"` | | `{"d":"first \t\n"}` | |
| `"d: \u007c\n    ^^literal\n  end\n"` | Strict | Error `{"code":"INVALID_INDENTATION","line":3}` | |
| | Non-strict | `{"d":"literal\n"}` | `{"code":"INVALID_INDENTATION","line":3}` |
| `"d: \u007c\n  first\n\tsecond"` | Strict | Error `{"code":"INVALID_INDENTATION","line":3}` | |
| | Non-strict | `{"d":"first\n"}` | `{"code":"INVALID_INDENTATION","line":3}` |
| `"d: \u007c\n  first\n\t"` | Strict | Error `{"code":"INVALID_INDENTATION","line":3}` | |
| | Non-strict | `{"d":"first\n"}` | `{"code":"INVALID_INDENTATION","line":3}` |
| `"a:\n  d: \u007c\n    one\n\t\n    two"` | Strict | Error `{"code":"INVALID_INDENTATION","line":4}` | |
| | Non-strict | `{"a":{"d":"one\n\ntwo\n"}}` | `{"code":"INVALID_INDENTATION","line":4}` |
| `"k: \u007c\n  one\n  \u00a0\n  two"` | | `{"k":"one\n\u00a0\ntwo\n"}` | |
| `"k: \u007c\n  one\n  \u3000"` | | `{"k":"one\n\u3000\n"}` | |
| `"k: \u007c\n    \u00a0\n  one"` | Strict | Error `{"code":"INVALID_INDENTATION","line":3}` | |
| | Non-strict | `{"k":"\u00a0\n"}` | `{"code":"INVALID_INDENTATION","line":3}` |
| `"k: \u007c\n  one\n\u00a0\n  two"` | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":3}` | |
| | Non-strict | `{"k":"one\n"}` | `{"code":"UNRECOGNIZED_LINE","line":3}`, `{"code":"INVALID_INDENTATION","line":4}` |
| `"clip: \u007c\n  one  \n  ^^two\t \n\nstrip: \u007c-\n  one\n    \n  ^^two  \n\n"` | | `{"clip":"one   two\t \n","strip":"one\n   two  "}` | |
| `"clip: \u007c\n\n  ^^\nstrip: \u007c-\n  ^^\n\n"` | | `{"clip":"","strip":""}` | |
| `"k: >\n  a\n\n\n  b\n   c\n\n  d"` | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | Non-strict | `{"k":"a\n\nb\n c\n\nd"}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| `"k: >\n  a\n\n\n  b\n   c\n\n  d\n"` | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | Non-strict | `{"k":"a\n\nb\n c\n\nd\n"}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| `"n: 2\nk: >\n  ${n}"` | Strict | Error `{"code":"UNSUPPORTED_YAML","line":2}` | |
| | Non-strict | `{"n":2,"k":2}` | `{"code":"UNSUPPORTED_YAML","line":2}` |
| `"k: >-\n  \t\n    a\n"` | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | Non-strict | `{"k":"\t\n  a"}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| `"x: >\n  \n  # tail\nnext: field\n"` | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | Non-strict | `{"x":"\n# tail\n","next":"field"}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| `"x: >\n   \n  # tail\nnext: field\n"` | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | Non-strict | `{"x":">","next":"field"}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| `"x: >\n   \n  a\n"` | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | Non-strict | `{"x":">"}` | `{"code":"UNSUPPORTED_YAML","line":1}`, `{"code":"INVALID_INDENTATION","line":3}` |

<!-- /examples -->

The marker has meaning only at the beginning of a dedented line of a literal body (`|`, `|-`). There is no escape for two literal carets in that position. A quoted string can represent such text. In a folded body (step 5) the two carets are text.

### 5.4 Block grammar

The grammar below is parameterised by offsets. `at(k)` consumes the leading spaces of a structural line with indentation *k*. `entry(k)` begins at the key itself, whether after indentation or a dash. `line-end` consumes LF or the end of the last populated line exactly once. `EOF` matches end of input. Outside scalar bodies the layout reader omits empty and comment lines. It supplies each optional child and each run of siblings within the extent defined by §5.1.

```ebnf
document      = { at(0) entry(0) } EOF ;
entry(k)      = key gap block-sep rhs(k) ;
rhs(k)        = gap ( "|" | "|-" ) gap line-end body(k)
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

In `child(k)` the first two alternatives require *b > k*. In `item(d)`, *k* is the offset reached after the dash and its padding. Select the header, object and item-value alternatives by §§4.1 and 5.2. No production continues quoted or flow text across LF. The quoted value that non-strict mode reads over several lines (§5.5) is outside this grammar.

### 5.5 Quoted value over several lines

YAML continues a quoted scalar on the lines after its opening quote and folds each line break. Strict mode has no such value: it reads the opening line as §4.1 reads every line, and so refuses it. Non-strict mode reads the value where §4.1 step 1 names it, by the steps below.

1. YAML 1.2.2 (the revision of 2021-10-01) is normative for the extent of the scalar and for its line folding: §7.3.1 of that specification for double quotes, including a line break that a backslash escapes, §7.3.2 for single quotes, and §6.5 for the line folding. This section states only what YAML cannot.
2. The scalar is a flow scalar in a block collection whose members have the indentation *p*: the key offset *k* of an entry, also of the first key of an object item (§5.3), and the offset of the dash of an item read as an inline value. YAML's *n* is *p* + 1.
3. Its input is the opening line from the quote on and the physical lines after it. A space and a tab are YAML's white space. Every other character is a non-space character for YAML's productions, also one that YAML's character set excludes (§1).
4. An escape decides no extent. In double quotes a backslash and the character after it on its line are together one non-space character, whatever the second one is. So no escape ends the scalar and none rejects it, also not one that §3.1 refuses or that YAML rejects. A backslash with no character after it on its line is YAML's escaped line break.
5. Where YAML 1.2.2 rejects the scalar of steps 2 to 4, Lima reads no such value and reports nothing by this section. §4.1 then reads the opening line as it reads every line, and §5.1 reads every line after it.
6. Warn `INVALID_QUOTE` once for a scalar that step 5 does not reject, at the line of the opening quote and before any warning of step 7. The hint names a literal block where the value fits and a quoted value on one line.
7. The text of the scalar on a line is what YAML's folding keeps of that line. §3.1 decodes the text of each line, the lines in order, and the value joins them as YAML folds the line breaks between them. The escapes are Lima's: one that §3.1 refuses warns at its own line and keeps its spelling, also where YAML reads that escape.
8. The value is a string. Each physical line supplies its own source spans for interpolation (§9.1). §7 bounds it, and the limit is reported at the line of the opening quote.
9. §5.1 reads the lines after the line of the closing quote, also a line that fits nowhere in YAML: that is no rejection of the scalar.

<!-- examples -->

| Document (JSON string) | Strictness | Result | Warnings |
| --- | --- | --- | --- |
| `"intro: 'A sentence that its author\n  wrapped by hand.'\n"` | Strict | Error `{"code":"INVALID_QUOTE","line":1}` | |
| | Non-strict | `{"intro":"A sentence that its author wrapped by hand."}` | `{"code":"INVALID_QUOTE","line":1}` |
| `"k: \"one\n\n  two\n\n\n  three\"\n"` | Strict | Error `{"code":"INVALID_QUOTE","line":1}` | |
| | Non-strict | `{"k":"one\ntwo\n\nthree"}` | `{"code":"INVALID_QUOTE","line":1}` |
| `"k: \"one \\\n  two\\\n  three\"\n"` | Strict | Error `{"code":"INVALID_QUOTE","line":1}` | |
| | Non-strict | `{"k":"one twothree"}` | `{"code":"INVALID_QUOTE","line":1}` |
| `"list:\n  - \"one\n    two\"\n  - 'three\n   four'\n"` | Strict | Error `{"code":"INVALID_QUOTE","line":2}` | |
| | Non-strict | `{"list":["one two","three four"]}` | `{"code":"INVALID_QUOTE","line":2}`, `{"code":"INVALID_QUOTE","line":4}` |
| `"a:\n  b: \"one\n   two\"\n  c: 1\n"` | Strict | Error `{"code":"INVALID_QUOTE","line":2}` | |
| | Non-strict | `{"a":{"b":"one two","c":1}}` | `{"code":"INVALID_QUOTE","line":2}` |
| `"k: \"one\n  two\" # note\nn: 1\n"` | Strict | Error `{"code":"INVALID_QUOTE","line":1}` | |
| | Non-strict | `{"k":"one two","n":1}` | `{"code":"INVALID_QUOTE","line":1}` |
| `"k: \"one\ntwo\"\n"` | Strict | Error `{"code":"INVALID_QUOTE","line":1}` | |
| | Non-strict | `{"k":"\"one"}` | `{"code":"INVALID_QUOTE","line":1}`, `{"code":"UNRECOGNIZED_LINE","line":2}` |
| `"k: \"one\n  two\" three\n"` | Strict | Error `{"code":"INVALID_QUOTE","line":1}` | |
| | Non-strict | `{"k":"\"one"}` | `{"code":"INVALID_QUOTE","line":1}`, `{"code":"INVALID_INDENTATION","line":2}` |
| `"k: \"one\n  \\e two\"\n"` | Strict | Error `{"code":"INVALID_QUOTE","line":1}` | |
| | Non-strict | `{"k":"one \\e two"}` | `{"code":"INVALID_QUOTE","line":1}`, `{"code":"INVALID_ESCAPE","line":2}` |
| `"k: [\"one\n  two\"]\n"` | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | Non-strict | `{"k":"[\"one"}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}`, `{"code":"INVALID_INDENTATION","line":2}` |

<!-- /examples -->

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
time          = two ":" two ":" two ;
zone          = "Z" | ( "+" | "-" ) two ":" two ;
date          = iso-day [ "T" time zone ] ;

short-field   = digit [ digit ] ;
horizontal    = " " | tab ;
day-time-sep  = "T" | "t" | horizontal { horizontal } ;
hour-minute   = short-field ":" two ;
zone-shape    = "Z" | "z" | ( "+" | "-" ) ( short-field [ ":" two ] | two two ) ;
timestamp-shape = year "-" short-field "-" short-field day-time-sep hour-minute
                  [ ":" two [ "." { digit } ] ] [ { horizontal } zone-shape ] ;
yaml-core-scalar = null-word | boolean | "Null" | "NULL" | "True" | "TRUE" | "False" | "FALSE"
                 | "0o" octal { octal } | "0x" hex { hex }
                 | [ indicator ] ( ( digit { digit } [ "." { digit } ] | fraction ) [ exponent ]
                                 | ".inf" | ".Inf" | ".INF" )
                 | ".nan" | ".NaN" | ".NAN" ;
yaml-shared-scalar = "True" | "TRUE" | "False" | "FALSE" | "Null" | "NULL"
                 | "+" whole [ fraction ] | [ indicator ] whole "." | "0x" hex { hex } ;
yaml-typed-key = [ indicator ] ( ( digit { digit } [ "." { digit } ] | fraction ) [ exponent ]
                               | "0" ( "b" | "B" ) [ indicator ] { "0" | "1" }
                               | "0" ( "o" | "O" ) [ indicator ] { octal }
                               | "0" ( "x" | "X" ) { hex }
                               | nonzero { digit } sixty { sixty }
                               | digit { digit } sixty { sixty } "." { digit } )
               | year "-" short-field "-" short-field
                 ( ( "T" | "t" ) short-clock zone | " " { " " } short-clock ) ;
sixty         = ":" [ ? ASCII "0" through "5" ? ] digit ;
short-clock   = short-field ":" short-field ":" short-field [ ( "." | "," ) digit { digit } ] ;
octal         = ? ASCII "0" through "7" ? ;
indicator     = "+" | "-" ;
yaml-header   = ">" [ indicator ] | "|+" | ( "|" | ">" ) ( [ indicator ] nonzero | nonzero indicator ) ;
loose-zone    = "Z" | ( "+" | "-" ) two [ ":" ] two ;
loose-date-time = iso-day ( "T" | " " ) time [ "." { digit } ] [ " " ] loose-zone ;
```

Apply these steps to a trimmed unquoted scalar, including a member of a flow collection. A match in this section consumes the whole slice unless a rule explicitly tests its first character. The productions `yaml-typed-key`, `sixty` and `short-clock` serve the key test of §3 step 4 alone and give no value. `yaml-typed-key` is a superset of the spellings that a YAML processor types as a number or a date, so that none of them becomes a key. It also holds spellings that every processor reads as a string, such as `-0x`.

1. If the first character is `&`, `*` or `!`, or the slice matches `yaml-header`, this is unsupported YAML. Strict mode reports the header or prefix at the value's line (§10). Non-strict mode warns and reads the string unchanged. The spellings `|` and `|-` take the context-specific rules of §§4–5, as `>` and `>-` do at a block mapping entry (§4.1 step 1). As whole flow items or member values `|` and `|-` are unsupported. On recovery warn and keep the header as a string.
2. Read `null-word` as null and `boolean` as its boolean value.
3. Convert numbers:
   1. For `number` without fraction or exponent, return an integer exactly in the range −(2⁵³−1) through 2⁵³−1. Outside it report `INVALID_NUMBER` with a hint to quote the value. Non-strict mode warns and returns its spelling.
   2. With a fraction or exponent convert the exact decimal value to IEEE 754 binary64, round to nearest, ties to even. Overflow to infinity or rounding a mathematically nonzero value to zero is a number error. On recovery warn and return the spelling. Subnormal nonzero results are allowed.
   3. Normalise either numeric kind's zero to positive zero.
4. Convert dates and date-times:
   1. For `date` validate the year 0001–9999, month 01–12 and day against the proleptic Gregorian calendar. February has 29 days in years divisible by four except century years indivisible by 400.
   2. A day alone represents that calendar day at 00:00:00 UTC. Read its year, month and day through the instant's UTC fields.
   3. For a date-time, hours are 00–23 and minutes and seconds 00–59.
   4. A date-time requires both seconds and a zone.
   5. Offset hours are 00–14 and minutes 00–59, with zero minutes required at hour 14.
   6. Subtract the signed offset to obtain UTC. `Z`, `+00:00` and `-00:00` each have offset zero.
   7. An invalid component or resulting UTC year outside 0001–9999 takes the component/range row of §10 (`INVALID_DATE`). On recovery warn and return the spelling. Otherwise return the UTC Instant.
5. Handle other timestamp spellings:
   1. For a value matching `timestamp-shape` and not `date`, report `INVALID_DATE` in strict mode. This is a lexical test, including when several spelling differences occur together. The shape covers YAML 1.1 date-times, compact numeric offsets and clocks with omitted seconds.
   2. In non-strict mode warn once at the value's line, also when a component is invalid.
   3. A value matching `loose-date-time` differs from a `date` only in a space for `T`, a fraction after the seconds, a space before the zone, or an offset without its colon. The fraction is a point and any number of digits, possibly none. Form its `date` spelling from the same day, `T`, the same clock without the fraction, and the same zone, with a colon between the hour and minute digits of an offset. If that spelling passes step 4, return its UTC Instant: the fraction is truncated, as an instant has whole seconds.
   4. The instant keeps the source spelling for §9.3.
   5. Return every other value of this step as a string.
   6. The hint for a `loose-date-time` that becomes an instant gives its `date` spelling and says when a fraction is dropped.
   7. For one whose `date` spelling fails step 4, the hint says that a component of the date, time or offset is out of range and suggests correcting it or quoting the value.
   8. For omitted seconds, include a hint to add `:00` or quote the value.
6. Handle the other spellings that YAML types:
   1. For a remaining spelling matching `yaml-core-scalar`, report `UNSUPPORTED_YAML` with a hint to quote it or use Lima's spelling. In non-strict mode warn once. The production covers boolean, null, integer and float resolution in the YAML 1.2.2 core schema (§10.3.2). An empty value has already been read as null.
   2. On recovery a spelling matching `yaml-shared-scalar` has the value that YAML 1.1 and the YAML 1.2 core schema both give it, in every position of a value: a block entry, a sequence item, a flow item and a flow member, also of an implicit pair. `True` and `TRUE` are true, `False` and `FALSE` are false, and `Null` and `NULL` are null.
   3. With a plus sign, by the alternative `"+" whole [ fraction ]`, a spelling is the number that step 3 reads from the spelling without its `+`: `+3` is the integer 3 and `+1.5` the float 1.5.
   4. With a final point, by the alternative `[ indicator ] whole "."`, a spelling is the float that step 3 reads from the spelling without a `+` and with `0` after the point: `1.` and `+1.` are 1.0 and `-0.` is 0.0.
   5. With the prefix `0x`, by the alternative `"0x" hex { hex }`, a spelling is the integer that its hexadecimal digits name, so `0x10` is 16. It has no sign, and its `x` is lowercase.
   6. Step 3 bounds these numbers. Outside the safe integer range, and where step 3.2 refuses the float, return the spelling as a string. The warning of sub-step 1 is its only diagnostic.
   7. A boolean or a number of this step keeps the source spelling for §9.3.
   8. Return every other spelling of `yaml-core-scalar` as a string. The shared production is chosen by form: it holds no leading zero, no `0o`, no sign before a point and no exponent, forms on which YAML processors differ (`017`, `0o17`, `+.5`, `1.e3`), and no `.inf` or `.nan`, for which Lima has no value. A spelling of an excluded form stays a string also where the processors happen to agree on its number, as for `007` and `+1.5e+3`.
7. Return all remaining text as a string. German and slash forms, with or without a time, receive no date diagnostic.

<!-- examples -->

| Document (JSON string) | Strictness | Result | Warnings |
| --- | --- | --- | --- |
| `"key: > # note"` | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | Non-strict | `{"key":">"}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| `"x: 2e-324"` | Strict | Error `{"code":"INVALID_NUMBER","line":1}` | |
| | Non-strict | `{"x":"2e-324"}` | `{"code":"INVALID_NUMBER","line":1}` |
| `"x: [3e-324, .5, -.5E+2, 1e3]"` | | `{"x":[5e-324,0.5,-50.0,1000.0]}` | |
| `"x: [1., +3, 007, 1e+, 0x10, NaN, Infinity]"` | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | Non-strict | `{"x":[1.0,3,"007","1e+",16,"NaN","Infinity"]}` | `{"code":"UNSUPPORTED_YAML","line":1}`, `{"code":"UNSUPPORTED_YAML","line":1}`, `{"code":"UNSUPPORTED_YAML","line":1}`, `{"code":"UNSUPPORTED_YAML","line":1}` |
| `"x: [2026-12-03T11:00:00+01:00, 0050-03-01T09:00:00Z, 2000-02-29]"` | | `{"x":[{"$instant":"2026-12-03T10:00:00Z"},{"$instant":"0050-03-01T09:00:00Z"},{"$instant":"2000-02-29T00:00:00Z"}]}` | |
| `"x: 1900-02-29"` | Strict | Error `{"code":"INVALID_DATE","line":1}` | |
| | Non-strict | `{"x":"1900-02-29"}` | `{"code":"INVALID_DATE","line":1}` |
| `"x: 2024-02-30T09:00:00Z"` | Strict | Error `{"code":"INVALID_DATE","line":1}` | |
| | Non-strict | `{"x":"2024-02-30T09:00:00Z"}` | `{"code":"INVALID_DATE","line":1}` |
| `"x: 2024-02-30T09:00:00"` | Strict | Error `{"code":"INVALID_DATE","line":1}` | |
| | Non-strict | `{"x":"2024-02-30T09:00:00"}` | `{"code":"INVALID_DATE","line":1}` |
| `"x: [yes, no, on, 2024-03, 09:00, 2024]"` | | `{"x":["yes","no","on","2024-03","09:00",2024]}` | |
| `"x: [01.02.2024, 1.2.2024 09:00, 2024/03/01]"` | | `{"x":["01.02.2024","1.2.2024 09:00","2024/03/01"]}` | |
| `"x: [2024-01-01 10:00:00 +01:00, 2024-01-01T10:00:00.5-0130, 2024-01-01 10:00:00, 2024-1-1 10:00:00 Z]"` | Strict | Error `{"code":"INVALID_DATE","line":1}` | |
| | Non-strict | `{"x":[{"$instant":"2024-01-01T09:00:00Z"},{"$instant":"2024-01-01T11:30:00Z"},"2024-01-01 10:00:00","2024-1-1 10:00:00 Z"]}` | `{"code":"INVALID_DATE","line":1}`, `{"code":"INVALID_DATE","line":1}`, `{"code":"INVALID_DATE","line":1}`, `{"code":"INVALID_DATE","line":1}` |

<!-- /examples -->

## 7. Resource limits

Bounds are inclusive. Implementations check them in both modes, independent of callbacks, layout, or presence of tokens. Count one node per scalar. Count one per collection plus the sum of its children's counts. Keys are labels, never nodes. An empty collection counts once. Scalar depth is zero. Collection depth is one plus the maximum child depth (use zero for an empty set of children).

| Quantity | Maximum | What is measured |
| --- | ---: | --- |
| Original document | 65,536 bytes | Original UTF-8 bytes, including both bytes of CRLF |
| Top-level entries | 128 | Source occurrences (§2 step 4) |
| Key or partial name | 128 code points | Decoded mapping key at any depth, or supplied name or key |
| String | 16,384 code points | Produced string, including preserved fallback characters, or supplied string |
| Container depth | 16 | Maximum depth of a top-level value in Core and in the resolved result, or depth of one partial value |
| Supplied partials | 128 names | Entries in the caller's set |
| Partial nodes | 4,096 | Sum across all supplied values, excluding the set itself |
| Result nodes in References mode | 65,536 | Entire resolved tree **including** the document root |
| Chain of references | 8 edges | Along a dependency path (§9.2), with unresolved-token recovery |

For the string bound measure after decoding, block joining or interpolation as appropriate. A numeric literal is subject to the string bound only when scalar conversion produces a string. Depth counts all block and flow containers, including compact sequences and object items at the same indentation. Indentation alone cannot prove a depth bound.

The result-node maximum is at least the document-byte maximum, so an unexpanded document fits the result-node budget. The byte limit bounds source scanning even on long numeric literals. Separate limits on partials and expanded values bound data supplied without source text and data multiplied by copying. §9.4 requires checking growth before allocation. These checks require counts and source provenance during parsing and resolution. A machine's memory budget or its number of temporary copies cannot change the accepted language or the selected diagnostic.

## 8. References — supplied partials

The `partials` option supplies the second namespace in the reference grammar.

```ebnf
reference     = "${" name { "." name } "}"
              | "$(" partial-name { "." name } ")" ;
partial-name  = name ;
```

A dot always starts a mapping path component, and the dot alone separates components. A colon and a slash are ordinary name characters in either namespace and in every component.

<!-- examples -->

| Document (JSON string) | Options | Result |
| --- | --- | --- |
| `"x: [$(_author), $(people/zoë)]"` | `{partials: {_author: "A", "people/zoë": "B"}}` | `{"x":["A","B"]}` |
| `"Autor/in: Kim\np:\n  a/b: Lee\nx: [${Autor/in}, ${p.a/b}, $(p/q.a/b)]"` | `{partials: {"p/q": {"a/b": "Roe"}}}` | `{"Autor/in":"Kim","p":{"a/b":"Lee"},"x":["Kim","Lee","Roe"]}` |

<!-- /examples -->

### 8.1 Validation order

Inspect data properties without calling accessors. For a host mapping use its own enumerable string-keyed data properties or their binding equivalent. In JavaScript recognise arrays and dates by their built-in types in every realm. For objects other than arrays and dates, recognise a plain object when its prototype is null or its prototype's prototype is null. A plain object must also be non-null. The usual prototypes of class instances and built-in types such as `Map` fail this test. In mappings, including the partial set, ignore inherited and non-enumerable properties. Reject an enumerable non-string key or accessor. Step 4 specifies which properties supply array elements.

1. After §2 has checked the partial set's type, reject excess members or a non-string name, counting every own enumerable key. Enumerate string names in ascending lexicographic order of numeric Unicode code points, shorter prefix first. For ordering ill-formed host strings only, compare an isolated surrogate by its numeric surrogate value. In that order check **all names** against `partial-name` and the length bound before examining any value. Report an invalid string name verbatim in `partial`, even when ill-formed or overlong. No value path exists yet.
2. Traverse the partial values:
   1. Visit values in that same name order.
   2. Start a path at the partial name.
   3. Visit each node before its children, array indices from zero upwards and mapping keys in the same code-point order.
   4. At each occurrence check its descriptor, then charge one node to the combined budget, then validate its value. Stop on the first failure.
   5. For a mapping member, validate its key before extending the path. A key may be any string of Unicode scalar values within the §7 key bound, including empty. Report an invalid key at the containing mapping's path.
   6. Otherwise append a literal dot and the entire key verbatim, even if it is empty or contains a dot or bracket.
   7. For an array element append a bracketed unsigned decimal index without leading zeros.
   8. Use the extended path for a descriptor failure. Reject an accessor on a named partial at its root path.
   9. For a collection with an own enumerable non-string key (a symbol in JavaScript), report the collection's path before visiting its children. At the outer partial set such a key is an invalid non-string name (step 1).
3. Accept null, booleans, finite binary64 floats, integers in −(2⁵³−1) through 2⁵³−1, strings of Unicode scalar values and valid instants. Preserve the supplied numeric kind. JavaScript supplies every `number` as a float. Normalise negative zero and reject strings exceeding the §7 bound. A caller needing a particular text spelling supplies a string. For an instant validate the UTC year and round down to a whole second.
4. Check host value representations:
   1. For a container, reject a direct array element that is itself an array, a cycle on the current ancestor path, or depth over the §7 maximum. Count the partial's outermost container at depth one and report the first excess container at its own path upon entry.
   2. Accept an ordered, dense array of Lima values or a plain string-keyed mapping of Lima values.
   3. In an array each index must hold an own data element, enumerable or non-enumerable. A missing element or accessor fails at that index.
   4. After the symbol-key check, ignore non-index string properties without reading them.
   5. Reject class instances other than the binding's instant representation, functions, symbols, non-finite numbers, invalid dates and other unrepresentable values. Do not coerce a host value to a string.
5. Copy every accepted value into the Lima value model. Shared acyclic host values count and copy once per occurrence. After validation, resolution operates only on the copies. Deterministic validation costs a traversal even for unused partials and requires an ordering step for unordered host mappings.

<!-- examples -->

| Document (JSON string) | Options | Result |
| --- | --- | --- |
| `"d: $(p)"` | `{partials: {p: new Date(-100)}}` | `{"d":{"$instant":"1969-12-31T23:59:59Z"}}` |
| `""` | `{partials: {"\ud800": 0}}` | Error `{"code":"INVALID_PARTIAL","partial":"\ud800"}` |
| `""` | `{partials: {p: Array.from({length: 16}).reduce(v => ({k: v}), {})}}` | Error `{"code":"INVALID_PARTIAL","partial":"p","path":"p.k.k.k.k.k.k.k.k.k.k.k.k.k.k.k.k"}` |

<!-- /examples -->

## 9. References — evaluation

### 9.1 Token activity

1. During syntactic reading, associate each string with its origin. Keys, comments and partials supply no active tokens. Scan the surviving source characters of inline string values, block scalars and strings retained by non-strict recovery. In a quoted value scan the characters between the delimiters, one physical line at a time (§5.5). Each escape or doubled apostrophe ends the preceding span and contributes only literal text. Start a new span after it. Each scanned character keeps its physical position. The recovery strings include whole-string fallbacks, the text kept after an invalid object-item key (§5.2), and the entire item or member value kept after trailing text in a flow collection (§4.2 step 6). Treat each such recovery as one plain string, even if it starts with a quote or bracket. Never infer activity by searching arbitrary decoded output.
2. Scan source spans:
   1. In each eligible span, scan left to right.
   2. A pair `$$` contributes one literal dollar, following the Docker Compose and GNU Make convention. Consume both characters together.
   3. At `${` or `$(`, take a complete `reference` if possible, recording its original spelling and position. Otherwise mark the two-character opener as invalid and continue after it.
   4. After Core has completed, before lookup, visit invalid openers in surviving strings in physical order.
   5. The §7 Core string bound applies before dollar escapes shrink a string.
   6. Strict mode reports the first as `INVALID_REFERENCE_SYNTAX`. Non-strict mode warns at each and keeps its two characters.
   7. All other characters are literal.
   8. A token cannot cross a line break or synthetic joining space.
   9. References never scans substitutions again.
3. If one active token of the `reference` production fills an unquoted string exactly, it is a **pure reference**. Otherwise use string **interpolation** (§9.3), emitting literal characters and dollar escapes as in step 2. Apply the same test to a block scalar after §5.3, without another trim. Always interpolate a quoted value, including one consisting of a single reference.

A continuation line reports the position on that physical line, even after dedenting and joining. An escaped dollar never starts a lookup. To put an interpolated sentence containing both a comma and a key separator in a sequence, quote the sequence item.

<!-- examples -->

| Document (JSON string) | Strictness | Result | Warnings |
| --- | --- | --- | --- |
| `"n: 2\ns:\n  - @step ${n}: Preheat"` | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":3}` | |
| | Non-strict | `{"n":2,"s":["@step 2: Preheat"]}` | `{"code":"UNRECOGNIZED_LINE","line":3}` |
| `"tag: x\nv: {title: [${tag}] my post}\n"` | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":2}` | |
| | Non-strict | `{"tag":"x","v":{"title":"[x] my post"}}` | `{"code":"INVALID_FLOW_SYNTAX","line":2}` |
| `"count: 2\npure: \u007c-\n  ${count}\ntext: \u007c\n  ${count}"` | | `{"count":2,"pure":2,"text":"2\n"}` | |
| `"count: 2\nx: [${count}"` | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":2}` | |
| | Non-strict | `{"count":2,"x":"[2"}` | `{"code":"INVALID_FLOW_SYNTAX","line":2}` |
| `"count: 2\nx: \"${count}\" extra"` | Strict | Error `{"code":"INVALID_QUOTE","line":2}` | |
| | Non-strict | `{"count":2,"x":"\"2\" extra"}` | `{"code":"INVALID_QUOTE","line":2}` |
| `"a: 2\nquoted: \"${a}\"\npure: ${a} # note\ntext: ${a}#note\nold: [($name), (%name), ($old)]"` | | `{"a":2,"quoted":"2","pure":2,"text":"2#note","old":["($name)","(%name)","($old)"]}` | |
| `"shell: \u007c\n  echo $${HOME}\nprice: $$"` | | `{"shell":"echo ${HOME}\n","price":"$"}` | |
| `"tags: [a, b]\nx: [\"${tags}\"]"` | | `{"tags":["a","b"],"x":["a, b"]}` | |
| `"a: 2\nx: \"\\u0024{a} ${a}\""` | | `{"a":2,"x":"${a} 2"}` | |

<!-- /examples -->

### 9.2 Selecting and copying a value

Work from the parsed document as an immutable tree. Forward and backward references use the same tree. A fresh evaluation of a document value has the §7 edge budget. Following a token spends one edge on that dependency branch, including a partial lookup. Descending through a mapping or visiting collection children spends none. Each sibling item, member or interpolated token inherits its parent's remaining budget independently.

1. Select the first component from the document root for `${…}`, or from the partial set for `$(…)`. To select each later component, expose the current value just far enough to obtain its mapping, following any pure reference with the remaining budget. Select the exact member and carry the reduced budget forward. Sibling members contribute no dependencies to this selection. A missing component, an array or scalar where a mapping is required, or an edge required with zero budget makes the lookup unresolved. Digits may name mapping keys, never array indices. A dot cannot occur in a segment. A slash is a name character in every segment.
2. Track dependency demands:
   1. Track unfinished demands on the current dependency branch.
   2. Exposing a pure reference follows aliases until the outer kind of its target is known. A repeated demand for that same source occurrence's still-unknown kind is a cycle.
   3. Once a container is exposed, field selection can use it even while its full value is being evaluated.
   4. Completing a value requires completing every member, element and scalar substitution it contains. Requiring the same source value's completion again before it finishes is a cycle, including when that value was being evaluated in place in the document. Detect cycles explicitly. Separate branches can visit the same source value.
3. Resolve the selected target:
   1. For interpolation check the selected target's shape by §9.3 first.
   2. For a permitted shape, or for a pure reference, resolve the selected value completely.
   3. Examine all required branches for hard failures (step 5), even after finding an unresolved part.
   4. Only a target selected in step 1 can block a caller. A lookup that failed during path selection is unresolved.
   5. For an unblocked target, a missing lookup, cycle or exhausted edge budget in the required value makes the **requesting token** unresolved.
   6. For a blocked or unresolved token, discard any tentative copy or replacement.
   7. In non-strict mode keep an unresolved token’s entire original spelling. §9.4 step 6 warns at it if the call returns a value.
   8. Other resolvable tokens in the same string still substitute.
   9. In strict mode record the unresolved occurrence at its source site when it survives in the document. A failed trial evaluation of a target supplies no additional unresolved candidate inside the discarded copy.
   10. Each definition in the document is also evaluated at its own site, where its other members and tokens may succeed.
4. A successful pure reference inserts a structural copy with the target's type, including numeric kind. Preserve original token positions and insertion sites on the copied root and descendants. Attach the inserting token's position and spelling to the root. When a path traverses a mapping exposed through a pure reference, the selected subtree inherits the insertion sites through which it was obtained, even if a traversed pure reference fails to complete at its own site. A successful interpolation uses the text in §9.3.
5. An invalid interpolation or an overlong interpolated string is a **hard failure** at its origin. A token is **blocked** if any part of the value it requires has a hard failure, directly or through another blocked token. Determine hard failures at each required value’s own site with the full edge budget. Blocking through selected values has no edge limit. Propagate a failure at its original source position. A blocked token contributes no unresolved candidate.

<!-- examples -->

| Document (JSON string) | Options | Strictness | Result | Warnings |
| --- | --- | --- | --- | --- |
| `"a: ${b}\nb:\n  x: ${c}\nc: ${d}\nd: ${e}\ne: 7"` | | | `{"a":{"x":7},"b":{"x":7},"c":7,"d":7,"e":7}` | |
| `"list:\n  - ${list}\n"` | | Strict | Error `{"code":"UNRESOLVED_REFERENCE","line":2,"column":5,"token":"${list}"}` | |
| | | Non-strict | `{"list":["${list}"]}` | `{"code":"UNRESOLVED_REFERENCE","line":2,"column":5,"token":"${list}"}` |
| `"x: ${y}\ny:\n  k: ${x}\n"` | | Strict | Error `{"code":"UNRESOLVED_REFERENCE","line":1,"column":4,"token":"${y}"}` | |
| | | Non-strict | `{"x":"${y}","y":{"k":"${x}"}}` | `{"code":"UNRESOLVED_REFERENCE","line":1,"column":4,"token":"${y}"}`, `{"code":"UNRESOLVED_REFERENCE","line":3,"column":6,"token":"${x}"}` |
| `"ok: 1\na: ${ok} and ${missing}\n"` | | Strict | Error `{"code":"UNRESOLVED_REFERENCE","line":2,"column":14,"token":"${missing}"}` | |
| | | Non-strict | `{"ok":1,"a":"1 and ${missing}"}` | `{"code":"UNRESOLVED_REFERENCE","line":2,"column":14,"token":"${missing}"}` |
| `"a: ${b}\nb:\n  x: ${missing}\n  y: see ${m}\nm:\n  k: 1\n"` | | Strict | Error `{"code":"UNRESOLVED_REFERENCE","line":3,"column":6,"token":"${missing}"}` | |
| | | Non-strict | Error `{"code":"INVALID_INTERPOLATION","line":4,"column":10,"token":"${m}"}` | |
| `"a: ${b}\nb: see ${m}\nm:\n  k: 1\n"` | | | Error `{"code":"INVALID_INTERPOLATION","line":2,"column":8,"token":"${m}"}` | |
| `"copy: ${record}\nrecord:\n  number: 7\n  label: ${copy.number}\n"` | | | `{"copy":{"number":7,"label":7},"record":{"number":7,"label":7}}` | |
| `"copy: ${record}\nrecord:\n  number: 7\n  label: ${copy.number}\n  missing: ${absent}\npicked: ${copy.number}"` | | Strict | Error `{"code":"UNRESOLVED_REFERENCE","line":1,"column":7,"token":"${record}"}` | |
| | | Non-strict | `{"copy":"${record}","record":{"number":7,"label":7,"missing":"${absent}"},"picked":7}` | `{"code":"UNRESOLVED_REFERENCE","line":1,"column":7,"token":"${record}"}`, `{"code":"UNRESOLVED_REFERENCE","line":5,"column":12,"token":"${absent}"}` |
| `"c: ${d} ${m}\nd: ${c}\nm: {}"` | | | Error `{"code":"INVALID_INTERPOLATION","line":1,"column":9,"token":"${m}"}` | |
| `"c: ${d} ${m}\nd: ${c}\nm: ${n}\nn: {}"` | | | Error `{"code":"INVALID_INTERPOLATION","line":1,"column":9,"token":"${m}"}` | |
| `"author: $(people/main)\nname: ${author.name}\nbyline: By ${name}\nsummary: ${byline}."` | `{partials: {"people/main": {name: "Editor"}}}` | | `{"author":{"name":"Editor"},"name":"Editor","byline":"By Editor","summary":"By Editor."}` | |

<!-- /examples -->

The path through `copy` requires only the selected number. Copying the whole record additionally requires its label and every other member.

### 9.3 Interpolation

1. Expose the selected value's outer kind under §9.2. A mapping gives `INVALID_INTERPOLATION` in both modes. A mapping's members have no semantic order, so a mapping has no text representation.
2. For an array, examine the outer kind of each element, following pure references as needed within the edge budget. If any element is known to be a mapping or an array, record `INVALID_INTERPOLATION` at the interpolating token, even if another element is unresolved. A missing or unresolved element cannot end this shape check early.
3. After the shape passes, apply the completeness rule of §9.2. For a resolved target use the table below. A document number, boolean or instant retains its trimmed unquoted source spelling through every pure copy. A partial has no source spelling. Preserve literal characters between tokens.

| Target | String |
| --- | --- |
| String | Its characters verbatim |
| Null | Empty string |
| Boolean | Source spelling, or `true` or `false` for a partial |
| Integer | Source spelling, or base-ten integer for a partial |
| Float | Source spelling, or the canonical binary64 spelling below for a partial |
| UTC Instant | Source spelling, or for a partial `YYYY-MM-DDTHH:MM:SSZ` in UTC, including seconds and four-digit year |
| Array | Scalar elements in order, converted by these same rules and joined by comma and one space. An empty array yields an empty string. |

A pure insertion uses §9.2 and never spreads an array's elements.

For a supplied float use ECMAScript `Number::toString` in radix ten on its finite binary64 value. Remove the plus sign in a positive exponent. The specified conversion already uses lowercase `e` and unpadded exponent digits. Decimal exponents −6 through 20 use fixed notation. This requires other bindings to reproduce both the selected digits and the notation threshold. In the safe integer range, integral floats and integers supplied by a partial yield the same text.

<!-- examples -->

| Document (JSON string) | Strictness | Result |
| --- | --- | --- |
| `"x: see ${arr}\narr: [${missing}, {a: 1}]\n"` | | Error `{"code":"INVALID_INTERPOLATION","line":1,"column":8,"token":"${arr}"}` |
| `"m:\n  a: ${missing}\nx: see ${m}\n"` | Strict | Error `{"code":"UNRESOLVED_REFERENCE","line":2,"column":6,"token":"${missing}"}` |
| | Non-strict | Error `{"code":"INVALID_INTERPOLATION","line":3,"column":8,"token":"${m}"}` |
| `"n: [0.0, 1e-6, 1e-7, 1e20, 1e21, 0.30000000000000004]\nx: values ${n}"` | | `{"n":[0.0,0.000001,1e-7,1e20,1e21,0.30000000000000004],"x":"values 0.0, 1e-6, 1e-7, 1e20, 1e21, 0.30000000000000004"}` |

<!-- /examples -->

### 9.4 Expansion limits, attribution and precedence

1. Evaluate all surviving document values with their own budgets. Check expansion lengths and node counts **during** expansion, before building an oversized string or materialising an oversized copy. Counts may saturate above the bound. A reader may share immutable subtrees internally and compute summaries instead of allocating repeated values. It must still account for each occurrence and its provenance in the logical result.
2. Check interpolation shape and length:
   1. Record an invalid interpolation at the token requesting the disallowed string conversion.
   2. Measure the emitted literal text (one dollar for each escape), successful replacements and any unresolved spellings retained by recovery.
   3. Count a retained spelling only when evaluating the string at its own site with the full edge budget. A discarded trial contributes no length diagnostic.
   4. A hard-failed or blocked substitution contributes zero code points.
   5. If that length exceeds the bound, take the earliest **successfully substituted** token in that overflowing scalar by physical position, excluding tokens left literally unresolved.
   6. For a cycle in the dependency graph of values, including one longer than the edge budget, first check invalid interpolations, external blockers and length without the cyclic spellings. Any such failure or blocker blocks the whole cycle.
   7. Otherwise the cyclic tokens are unresolved.
   8. In non-strict mode retain their spellings and check each member’s length again. Record any resulting overflow at that member and block callers outside the cycle.
3. Examine the logical result, including under non-strict recovery. For final depth and node count, represent a failed or blocked pure reference, an overflowing scalar, or one containing a hard-failed or blocked substitution by one scalar placeholder, regardless of how many tokens it contains. For a direct array element which is an array, record `INVALID_REFERENCE_SHAPE` at the pure token that inserted it **as that element**. If the array came through several copies, use the element site, even when an earlier token originally copied a legal array. For computing final depth and node count include the inserted array at this site.
4. Check final depth and node count by §7. For depth, take every chain of collections attaining maximum depth, including chains ending in empty collections. The participants are the pure insertions of collections on those chains, including prior insertion sites inherited by copied collections (§9.2 step 4). For node count use all collection insertions in the result, including inherited insertion sites by the same rule. In each case attribute the error to the earliest participating source token. An internal copy-work threshold may neither manufacture a limit error nor short-circuit error selection.
5. Put these errors and strict unresolved-token candidates in **one** ordering. Select lowest physical line, then lowest column. At the same insertion site, invalid reference shape takes precedence over a final depth or node-count excess. A strict unresolved candidate also precedes a final limit attributed to that same token. In non-strict mode only the limit remains in that tie. Equivalent occurrences of one diagnostic yield one error.
6. With no candidate, return the resolved value. In non-strict mode first warn `UNRESOLVED_REFERENCE` at each unresolved token whose spelling that value keeps, in physical order: lowest line, then lowest column. A call that ends in an error reports none of these warnings.

<!-- examples -->

| Document (JSON string) | Options | Strictness | Result | Warnings |
| --- | --- | --- | --- | --- |
| `"k0: $(p)\nk1: $(p)\nk2: $(p)\nk3: $(p)\nk4: $(p)\nk5: $(p)\nk6: $(p)\nk7: $(p)\nk8: $(p)\nk9: $(p)\nk10: $(p)\nk11: $(p)\nk12: $(p)\nk13: $(p)\nk14: $(p)\nk15: $(p)\nk16: $(p)\nx: ${missing}"` | `{partials: {p: Array(4095).fill(0)}}` | | Error `{"code":"RESOURCE_LIMIT","line":1,"column":5,"token":"$(p)"}` | |
| `"x: ${missing}\nk0: $(p)\nk1: $(p)\nk2: $(p)\nk3: $(p)\nk4: $(p)\nk5: $(p)\nk6: $(p)\nk7: $(p)\nk8: $(p)\nk9: $(p)\nk10: $(p)\nk11: $(p)\nk12: $(p)\nk13: $(p)\nk14: $(p)\nk15: $(p)\nk16: $(p)"` | `{partials: {p: Array(4095).fill(0)}}` | Strict | Error `{"code":"UNRESOLVED_REFERENCE","line":1,"column":4,"token":"${missing}"}` | |
| | | Non-strict | Error `{"code":"RESOURCE_LIMIT","line":2,"column":5,"token":"$(p)"}` | |
| `"label: ${summary}\nsummary: $(p) $(p)"` | `{partials: {p: "x".repeat(9000)}}` | | Error `{"code":"RESOURCE_LIMIT","line":2,"column":10,"token":"$(p)"}` | |
| `"mid: ${array}\narray: [1]\nl:\n  - ${mid}"` | | | Error `{"code":"INVALID_REFERENCE_SHAPE","line":4,"column":5,"token":"${mid}"}` | |
| `"m: {}\nx: $(p)${m}"` | `{partials: {p: "x".repeat(16384)}}` | | Error `{"code":"INVALID_INTERPOLATION","line":2,"column":8,"token":"${m}"}` | |
| `"e: ${d}\nd: $(p)${w}\nw: ${r}\nr: ${s}\ns: ${t}\nt: ${u}\nu: ${v}\nv: ${y}\ny: ${z}\nz: null"` | `{partials: {p: "y".repeat(16382)}}` | Strict | Error `{"code":"UNRESOLVED_REFERENCE","line":1,"column":4,"token":"${d}"}` | |
| | | Non-strict | `{"e":"${d}","d":"y".repeat(16382),"w":null,"r":null,"s":null,"t":null,"u":null,"v":null,"y":null,"z":null}` | `{"code":"UNRESOLVED_REFERENCE","line":1,"column":4,"token":"${d}"}` |

<!-- /examples -->

## 10. Diagnostics

Every error and warning carries `code` and a descriptive `message`. The fields column below lists **all** additional language fields. A dash means no additional field. A document message includes `at line N` for its reported line. A token message includes the original spelling identified by `token`. A duplicate message identifies the decoded key, a bad escape its spelling, a date or number error the offending value, and a limit error the quantity and its maximum. The choice of prose and host error class is free (an error in JavaScript is an `Error`). A conformance runner compares the code and the fields of a diagnostic, and whether a call error is one. It compares no message text. A binding's message still names its subject as this paragraph requires, and the binding's own tests check that. Call-contract failures are ordinary host argument errors (§2).

A diagnostic's `line` is the physical line of the occurrence identified in the table. `key` is the decoded duplicate key. For a reference, `token` is the complete spelling of a recognised reference or the two-character opener of a malformed one and `column` is the column of its original `$` (§1). `partial` is the name exactly as supplied, intentionally including an invalid name. `path` is the value path from §8.1. A warning uses the code and fields in the same row. The strict-mode conditions listed here are exhaustive. All other conditions have the same behaviour in both modes. Every recovery warns: a row that does not throw in non-strict mode emits one warning for each occurrence, as its recovery is applied or, for an unresolved reference, when the call returns (§9.4 step 6). A recovery written “string” takes the spelling specified by §4.1. All Core rows throw in strict mode. The row of §5.5 does not arise there: strict mode reads the opening line alone, and the row of that line applies.

| Core condition | Code | Fields and occurrence | Non-strict | Rule |
| --- | --- | --- | --- | --- |
| Ill-formed input text | `INVALID_DOCUMENT` | `line`, first malformed character | Throw | §2 step 3 |
| Original document byte limit | `RESOURCE_LIMIT` | `line` = 1 | Throw | §2 step 3, §7 |
| Top-level entry limit, including duplicates | `RESOURCE_LIMIT` | `line` = 1 | Throw | §2 step 4, §7 |
| Core depth limit | `RESOURCE_LIMIT` | `line` = 1 | Throw | §2 step 5, §7 |
| Decoded key length | `RESOURCE_LIMIT` | `line`, offending key | Throw | §3, §7 |
| Produced inline or fallback string length | `RESOURCE_LIMIT` | `line`, source scalar | Throw | §2 step 5, §7 |
| Block scalar string length | `RESOURCE_LIMIT` | `line`, header key, even if a body line crosses the bound | Throw | §5.3, §7 |
| Duplicate in any mapping | `DUPLICATE_KEY` | `line`, later occurrence, and `key` | **Warn**, last wins | §3 step 3 |
| Tab in structural indentation | `INVALID_INDENTATION` | `line`, tabbed line | **Warn**, skip line (§5.1) | §5.1 step 1 |
| Misaligned content, including a line deeper than any structure that can own it | `INVALID_INDENTATION` | `line`, misaligned line | **Warn**, skip | §5.1 |
| Entry/item of wrong kind at an open non-root base, or item at an object item's key offset | `INVALID_INDENTATION` | `line`, wrong-kind line | **Warn**, skip | §5.1 steps 3–5 |
| At root offset zero, a mapping or undecided block's base, or an object item's key offset, an other line with a malformed key candidate (including an unclosed quoted key) | `UNRECOGNIZED_LINE` | `line`, other line | **Warn**, skip | §3, §5.1 |
| Any remaining unrecognised line at root offset zero (including an item outside a compact sequence) | `UNRECOGNIZED_LINE` | `line`, other line or dash | **Warn**, skip | §5.1 steps 4–5 |
| Remaining other line at a non-root base or object item's key offset, including indented free text | `INVALID_INDENTATION` | `line`, other line | **Warn**, skip | §5.1 steps 3–5 |
| Item looking like an entry, separator present but invalid key | `UNRECOGNIZED_LINE` | `line`, dash | **Warn**, keep item as string | §5.2 step 3 |
| Nested block sequence introduced by second dash | `INVALID_INDENTATION` | `line`, outer dash | **Warn**, one null for nested sequence and its body | §5.2 step 2 |
| Flow sequence as a block sequence item | `INVALID_FLOW_SYNTAX` | `line`, dash | **Warn**, one null | §5.2 step 2 |
| Bare block scalar marker (`\|` or `\|-`) as a block sequence item | `UNSUPPORTED_YAML` | `line`, dash, whether or not further lines follow | **Warn**, keep marker as string | §5.2 step 4 |
| Unclosed value quote or text after closing quote | `INVALID_QUOTE` | `line`, opening quote | **Warn**, string | §4.1 step 4 |
| Invalid double-quoted escape in key or value, including any surrogate | `INVALID_ESCAPE` | `line`, escape | **Warn**, preserve escape (§3.1) | §3.1 |
| Mismatched or missing flow closer, or trailing content after the outer close | `INVALID_FLOW_SYNTAX` | `line`, outer opener | **Warn**, whole value as string | §4.2 step 3 |
| Trailing text after a matched collection in a visited flow item or member value | `INVALID_FLOW_SYNTAX` | `line`, child opener | **Warn**, entire item value or member value as string | §4.2 step 6 |
| Forbidden flow child occupying an entire value visited in §4.2 step 6 | `INVALID_FLOW_SYNTAX` | `line`, child opener | Throw | §4.2 step 6 |
| Leading or interior empty flow item | `INVALID_FLOW_SYNTAX` | `line`, comma terminating empty item | **Warn**, sequence null, mapping skip | §4.2 step 4 |
| Trailing comma | `INVALID_FLOW_SYNTAX` | `line`, last comma | **Warn**, ignore | §4.2 step 4 |
| Missing flow-mapping separator | `INVALID_FLOW_SYNTAX` | `line`, mapping item | **Warn**, whole mapping as string | §4.2 step 5 |
| Invalid flow-mapping key with separator | `INVALID_FLOW_SYNTAX` | `line`, mapping item | **Warn**, skip item | §4.2 step 5 |
| Unsupported YAML header, anchor, alias or tag in a scalar position (§6) | `UNSUPPORTED_YAML` | `line`, value | **Warn**, string | §6 step 1 |
| Float overflow or nonzero underflow to zero | `INVALID_NUMBER` | `line`, number | **Warn**, string | §6 step 3 |
| Invalid component, offset or resulting UTC year in a `date` | `INVALID_DATE` | `line`, date | **Warn**, string | §6 step 4 |
| Other `timestamp-shape` (§6 step 5), including a date-time missing seconds or a zone | `INVALID_DATE` | `line`, date-time | **Warn**, instant for a `loose-date-time` with valid components, otherwise string | §6 step 5 |
| Integer outside the safe range | `INVALID_NUMBER` | `line`, number | **Warn**, string | §6 step 3 |
| YAML core scalar spelling outside Lima’s grammar | `UNSUPPORTED_YAML` | `line`, scalar | **Warn**, the YAML value for a `yaml-shared-scalar`, otherwise string | §6 step 6 |
| Comment after keyed block scalar marker (`\|` or `\|-`) | `UNSUPPORTED_YAML` | `line`, header | **Warn**, string | §4.1 step 1 |
| Implicit mapping in flow sequence | `INVALID_FLOW_SYNTAX` | `line`, item | **Warn**, mapping of an implicit pair, otherwise string | §4.2 step 5 |
| Explicit YAML key indicator | `UNSUPPORTED_YAML` | `line`, indicator | **Warn**, recover by position | §3 |
| Literal header in flow position | `UNSUPPORTED_YAML` | `line`, header | **Warn**, string | §6 step 1 |
| Unquoted key requiring quotes, a typed scalar candidate or a plain key candidate, in a block entry, an object item, a flow mapping or an implicit pair | `UNSUPPORTED_YAML` | `line`, key | **Warn**, use the spelling | §3 steps 3–4 |
| Whitespace other than padding at a structural boundary | `UNSUPPORTED_YAML` | `line`, offending character identified by U+ number | **Warn** and read it as text (§1) | §§1, 3–5 |
| Tab on an empty literal body line, or excess indentation on a leading empty body line | `INVALID_INDENTATION` | `line`, offending line | **Warn**, keep dedented text | §5.3 step 2 |
| Keyed folded header (`>` or `>-`) | `UNSUPPORTED_YAML` | `line`, header | **Warn**, read the folded body, or the header as a string where YAML rejects the body | §4.1 step 1, §5.3 step 5 |
| Quoted value of a block mapping entry or block sequence item that §5.5 reads over several lines | `INVALID_QUOTE` | `line`, opening quote | **Warn**, read the scalar over its lines | §4.1 step 1, §5.5 |

For the other-line rows a malformed key candidate is a line beginning at the content offset with a quote, or containing a block separator before a comment without a valid key. A key that requires quotes is valid, so its line is an entry and takes the row of §3 steps 3–4. A remaining unrecognised line at a non-root **sequence** base is a wrong-kind/other line (invalid indentation), since no mapping key is expected there. A block awaiting its first member can accept a key. At a wrong indentation the indentation row applies first.

| References condition | Code | Fields and occurrence | Behaviour | Rule |
| --- | --- | --- | --- | --- |
| Partial-count or combined partial-node limit, or non-string name in partial set | `INVALID_PARTIAL` | — | Throw in both modes | §7, §8.1 |
| Invalid partial name, including name length | `INVALID_PARTIAL` | `partial` only | Throw in both | §8.1 step 1 |
| Invalid host value, property, key, cycle, array shape, instant, depth, key length or string length in a partial | `INVALID_PARTIAL` | `partial, path` by §8.1 (containing mapping for an invalid key, failing index for a hole, first excess container for depth) | Throw in both | §8.1 steps 2–4 |
| Missing path or component, wrong traversal type, cycle, edge exhaustion or dependency on an unresolved part of the selected value, without a blocking hard failure | `UNRESOLVED_REFERENCE` | `line, column, token` at unresolved occurrence | Strict throws, non-strict keeps token and **warns** if the call returns | §9.2, §9.4 step 6 |
| Mapping or nonscalar array element in string conversion | `INVALID_INTERPOLATION` | `line, column, token` at interpolating token | Throw in both | §9.3 |
| Array directly inserted as an array element | `INVALID_REFERENCE_SHAPE` | `line, column, token` at element insertion | Throw in both | §9.4 step 3 |
| Interpolation string length | `RESOURCE_LIMIT` | `line, column, token` at first successful substitution in the offending scalar | Throw in both | §9.4 step 2 |
| Final depth or final node count | `RESOURCE_LIMIT` | `line, column, token` at earliest participant for that limit | Throw in both | §9.4 step 4 |
| Invalid reference opener in an active span | `INVALID_REFERENCE_SYNTAX` | `line, column, token` identifying the two-character opener | Strict throws, non-strict **warns** and retains opener | §9.1 step 2 |

### 10.1 Hints

Implementations SHOULD include the applicable hint in errors and warnings for these forms. The wording is free. Conformance cases check structured diagnostics and do not test hint wording.

| Source condition | What the hint conveys | Rule |
| --- | --- | --- |
| Indentation tab, or another whitespace character before a key | Identify the character by U+ number and use spaces for indentation. | §5.1 |
| A valid unquoted key followed by U+FF1A FULLWIDTH COLON in place of its separator | Use U+003A followed by space, tab or line end. | §3 |
| Spaced key, dotted key, or YAML merge key `<<`, where the candidate is malformed | Quote a spaced key. For dotted structure show the first component as a key and the next indented below it. Identify a YAML merge key as unsupported. | §3 |
| Directive beginning with `%` or document marker `---` or `...` as an unrecognised line | Identify the directive or marker. Strip surrounding front matter delimiters before parsing. | §5.1 |
| An inline scalar followed by an unowned deeper text line, or an unterminated quoted value | For multiline text write a mapping key with `\|` or `\|-`. Quoted values close on their physical line. | §4.1, §5.1 |
| Text after a matched collection in a value or item | Quote the entire value to keep the trailing text. | §4.2 |
| Unclosed inline collection | Close it on the line. For a multiline sequence write dash items, for a mapping write indented entries. | §4.2 |
| Initial `&`, `*` or `!` in a scalar | Quote the value to keep its text. | §6 step 1 |
| Folded header, keep indicator (`\|+`), explicit indentation, or a comment after a keyed header | Use a keyed `\|` or `\|-` for multiline text and `^^` to join lines. | §4.1, §6 |
| Bare block scalar item (`- \|` or `- \|-`), or an unsupported YAML header after a dash or in flow position | Put multiline text under a mapping key with `\|` or `\|-`, or quote a one-line string. | §5.2, §6 |
| Surrogate escape, including a pair of `\u` escapes | Write the scalar literally or with one eight-digit `\U` escape. | §3.1 |
| `\0` | Use `\u0000` for U+0000. | §3.1 |
| Date-time spelling rejected by §6 step 5 | Use `T` and a zone such as `Z` or `+01:00`. Add seconds (`:00`) if omitted, or quote the value for text. For a `loose-date-time` give its `date` spelling, such as `2024-01-01T10:00:00+01:00`, and say when a fraction is dropped. If a component of that spelling is out of range, say so and suggest correcting it or quoting the value. | §6 step 5 |
| Implicit mapping in flow sequence | Quote the item or write an explicit flow mapping in braces. | §4.2 |
| Typed unquoted key | Quote the key to keep its spelling. | §3 step 3 |
| Malformed reference opener | Use `$$` for a literal dollar. | §9.1 step 2 |
| Quoted value over several lines that non-strict mode reads | Use a literal block where the value fits, or write one line with `\n` for line breaks in double quotes. | §5.5 |
| Plain key candidate | Quote the key to keep its spelling. For a dotted key the hint may also show the first component as a key and the next indented below it. For the first key of a sequence item name both ways: quote the key for a mapping, or quote the whole item for a string. | §3 step 4, §5.2 step 3 |

## 11. Versions and the YAML boundary

Lima has one version number for Core and References. An implementation carries the major version of the language it implements. A conforming call is a document, entry point, mode and partial set for which strict mode returns a value. Lima 2 is not yet declared stable. Until it is, a minor version may change the value of a conforming call or refuse it, change a diagnostic or a §7 maximum, and admit a form specified as an error, and §12 lists every changed value and every newly refused call with an example. Non-strict recovery values and warnings may change in any minor version. When the language is declared stable, this section says so, and from then on the value of a conforming call is frozen within its major version: a changed value or a newly refused call requires a major version.

1. When an implementation deviates from a decision in the text, correct the implementation in a patch release. The language version does not change.
2. When the text left behaviour open, a minor version may decide it.
3. When the text made a decision and that decision proves wrong, a minor version replaces it, and §12 lists the change with an example.

Lima reads your YAML front matter the way YAML does — or tells you why not. References (`${…}` in quoted, plain and block values, with `$$` for a literal `$`), partials (`$(…)`) and line joins (`^^`) are Lima's own additions on top. The table below lists differences from the baseline, including readings that give no diagnostic. For `"x: |\n  a"`, Lima returns `"a\n"` in both modes without a diagnostic (§5.3 step 4), following the YAML test suite’s reading of literal clip at end of input (tag `data-2022-01-17`, case L24T). Readers that follow YAML 1.2.2 §8.1.1.2, production 165, return `"a"`.

For strict Core reading, the baseline is the YAML 1.2 core schema with the YAML 1.1 timestamp type. A new form must see use in real front matter, add no second spelling of something Lima already provides, and introduce no new concept. Authors use `|-` in real front matter to strip the final line break. With `|` keeping one break, the two headers express distinct values using the same literal body. Lima takes clip and strip from YAML 1.2.2 §8.1.1.2 as the YAML test suite reads them where it has a case, and follows the text of that section elsewhere. The keep indicator (`|+`), explicit indentation indicators, folded headers, block scalar items in sequences, explicit keys, implicit mappings in flow sequences, surrogate-pair `\u` escapes and a space separator in ISO date-time remain excluded from strict mode. Diagnostics for excluded forms are specified in §10.

Non-strict mode reads front matter that already exists: a site moving from YAML, or a tool that reports instead of stopping. Every recovery warns (§10), so a call that reports no warning returns exactly what strict mode returns. Non-strict mode reads six forms that strict mode refuses, and warns at each. A keyed folded block scalar has the extent and the value that YAML 1.2.2 gives it, and where YAML rejects its body the header stays a string (§5.3 step 5). A `loose-date-time` with valid components is an instant in whole seconds (§6 step 5). An implicit pair in a flow sequence, which needs Lima's separator, a colon followed by padding, is a mapping with that one member: its key and value keep Lima's conversion and recovery, so `[a: 007]` holds the string `"007"` and warns twice (§4.2 step 5). A quoted value of a block entry or item that closes on a later line has the extent and the line folding that YAML 1.2.2 gives it, and where YAML rejects its extent or its folding the opening line is read alone. No escape decides either: the escapes stay those of §3.1, so `\e` keeps its spelling and warns, and so does an escape that YAML rejects (§5.5). A scalar spelled as a `yaml-shared-scalar` has the value that YAML 1.1 and the YAML 1.2 core schema both give it, within Lima's range of numbers: `True`, `NULL`, `+3`, `1.` and `0x10` are true, null, 3, 1.0 and 16. The production is chosen by form, so `007`, `+.5`, `+1.5e+3` and `.inf` stay strings, and so does a number outside that range, such as `0x20000000000000` (§6 step 6). A plain key candidate, such as `long name`, `/docs/a/`, `a.b` or `2 words`, is the key of that spelling in a block entry, an object item, a flow mapping and an implicit pair (§3 step 4). Its test promises that no key which a YAML processor reads as anything other than the string of its spelling is a plain key candidate. It does not promise to admit every key that the processors read as that string: `_1.5` and `-0x` stay malformed. Wide whitespace is text, as in YAML (§1). That is a lexical guarantee: such a character ends no key, value or item and starts no comment. It is no guarantee about block structure. After a dash it begins no item, and before a key it belongs to a candidate that §3 may refuse. §5 then skips the line where YAML continues a plain scalar or reads a key. Every other recovery keeps Lima's reading, which may differ from YAML's, and warns.

| Difference from the baseline | What an author or consumer gains |
| --- | --- |
| Single document mapping, bounded keys, explicit indentation and restricted flow nesting | A small metadata tree with predictable ownership and finite resource bounds |
| Literal block scalars (`\|`, `\|-`) with opt-in `^^` joins | Authors choose which lines to join and whether the value ends with a line break |
| Fixed scalar grammar, calendar days at UTC midnight and date-times with explicit zones | Portable values independent of locale and local time zone. YAML 1.2 core scalar spellings outside Lima’s grammar are diagnosed, and non-strict mode gives YAML's value to a `yaml-shared-scalar` (§6 step 6). In strict mode a YAML 1.1 timestamp gives the same instant or a date error. |
| Space and tab delimit inline text. Other whitespace at these boundaries and tabs on whitespace-only literal body lines give a diagnostic | Invisible characters cannot silently change a field name, scalar type or body indentation |
| Like the YAML test suite (tag `data-2022-01-17`, case L24T), Lima supplies a final LF for a nonempty `\|` body at end of input without a diagnostic. Readers that follow YAML 1.2.2 §8.1.1.2, production 165, supply none where the input has none. | The value is independent of whether the caller retained the last physical line break |
| In non-strict mode a `loose-date-time` loses its fraction, and an offset may omit its colon (`+0100`), which the YAML 1.1 timestamp type reads as text | An instant has whole seconds in every binding. Jekyll's date spelling gives the instant Jekyll publishes |
| In non-strict mode a quoted value over several lines keeps the escapes of §3.1. YAML's further escapes, such as `\a`, `\e` and an escaped space, keep their spelling and warn, and so does an escape that YAML rejects the scalar for | Authors can wrap a quoted value without learning another set of escapes, and an unknown escape stays visible with a warning |
| Mapping entries use a key and separator. In strict mode a flow sequence item that holds a mapping requires braces. Strict mode excludes explicit YAML keys and implicit flow mappings. Non-strict mode reads an implicit pair as a mapping and warns (§4.2 step 5) | Braces distinguish a mapping item from text containing a colon |
| A plain scalar may start with `@`, `` ` `` or `%`. It may also start with `\|` or `>` when its trimmed spelling after comment removal matches none of `\|`, `\|-` and `yaml-header` (§4.1 step 1, §6 step 1). In block form `,`, `]` and `}` may start the text. In flow form they delimit items and collections (§4.2). A block or flow mapping value may start with `- ` or `: ` and may contain `: `. A flow sequence item may also start with `- `. These uses give no diagnostic (§4.1 step 2.6, §4.2 step 5, §5.2, §6 step 7). YAML processors may refuse such text or read another value. The explicit key indicator (`?` followed by padding or the end of the slice) and the prefixes `&`, `*` and `!` give `UNSUPPORTED_YAML` in a scalar value (§3, §6 step 1). | In a mapping value, prose starting with `@`, `` ` `` or `%`, or containing `: `, needs no quotes, as in `handle: @mko` or `title: Chapter 1: Start`. The other starts bring no gain of their own. Whether they should give a diagnostic is open. |
| Keys are text. Names such as `2024`, `true` and `null` keep their spelling. Quote a float, an instant, a spelling changed by scalar conversion, or one refused by the scalar rules, and every key that is no `name`. Non-strict mode reads a plain key candidate, which no YAML processor reads as anything other than the string of its spelling, and warns (§3 step 4). | Portable member names and exact lookup by their spelling |
| No tags, anchors, merge keys, sequence spreading or general expression evaluation | Values can be read without constructing host objects, executing code or retaining aliases |
| Optional document and partial lookup with bounded chains and a literal dollar escape | Authors can reuse metadata with forward lookup and predictable copy and interpolation rules |

## 12. Changes from Core 1.3 and References 2.1

Correcting an implementation that deviated from the earlier specifications does not change the language. The two parts now share one version. Both editions use the example notation of §2. The last columns give the readings for Lima 2.1, which are unchanged in Lima 2.2 (§12.3) and Lima 2.3 (§12.4). §12.2 lists what changed since Lima 2.0. §12.5 shows how Lima 2.4 reads quoted references and, in non-strict mode, the scalars and keys that YAML processors read alike. In bindings with distinct numeric kinds, a pure copy of a supplied safe integer now retains its integer kind (§8.1). JavaScript supplies a float in both editions. Earlier errors are identified by their equivalent §10 codes. Where the earlier text left behaviour open, the earlier column gives the TypeScript reading. Core 1.3 read the alternate timestamp spellings below as text without a diagnostic, apart from ISO date-times with an omitted zone or seconds. It used UTC for an omitted zone and zero for omitted seconds after component validation.

<!-- examples -->

| Changed reading and rule | Document (JSON string) | Options | Strictness | Earlier reading | Lima 2.1 | Lima 2.1 warnings |
| --- | --- | --- | --- | --- | --- | --- |
| A quote in plain text is literal (§4.1) | `"title: Don't panic # draft"` | | | `{"title":"Don't panic # draft"}` | `{"title":"Don't panic"}` | |
| A quote in a plain flow item is literal (§4.2) | `"tags: [don't, panic]"` | | | `{"tags":["don't, panic"]}` | `{"tags":["don't","panic"]}` | |
| Padding before the separator is allowed at every key (§3) | `"\"long name\" : 2"` | | Strict | Error `{"code":"INVALID_QUOTE","line":1}` | `{"long name":2}` | |
| | | | Non-strict | `{}` | `{"long name":2}` | |
| Padding before an unquoted key separator (§3) | `"a : b"` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | `{"a":"b"}` | |
| | | | Non-strict | `{}` | `{"a":"b"}` | |
| Invalid flow key (§4.2) | `"x: {@y: 1, b: 2}"` | | Strict | `{"x":{"b":2}}` | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | | Non-strict | `{"x":{"b":2}}` | `{"x":{"b":2}}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| Invalid key in an entry-like sequence item (§5.2) | `"s:\n  - @alice: review"` | | Strict | `{"s":["@alice: review"]}` | Error `{"code":"UNRECOGNIZED_LINE","line":2}` | |
| | | | Non-strict | `{"s":["@alice: review"]}` | `{"s":["@alice: review"]}` | `{"code":"UNRECOGNIZED_LINE","line":2}` |
| Bare scalar header in a sequence item (§5.2) | `"s:\n  - \u007c"` | | Strict | `{"s":["\u007c"]}` | Error `{"code":"UNSUPPORTED_YAML","line":2}` | |
| | | | Non-strict | `{"s":["\u007c"]}` | `{"s":["\u007c"]}` | `{"code":"UNSUPPORTED_YAML","line":2}` |
| Omitted strictness selects strict mode (§2) | `"stray"` | `{}` | As called | `{}` | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | |
| Doubled apostrophes in values (§3.1) | `"x: 'it''s'"` | | Strict | Error `{"code":"INVALID_QUOTE","line":1}` | `{"x":"it's"}` | |
| | | | Non-strict | `{"x":"'it''s'"}` | `{"x":"it's"}` | |
| Doubled apostrophes in keys (§3.1) | `"'isn''t': true"` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | `{"isn't":true}` | |
| | | | Non-strict | `{}` | `{"isn't":true}` | |
| Backslash before an apostrophe in a single-quoted value (§3.1) | `"x: 'it\\'s'"` | | Strict | `{"x":"it's"}` | Error `{"code":"INVALID_QUOTE","line":1}` | |
| | | | Non-strict | `{"x":"it's"}` | `{"x":"'it\\'s'"}` | `{"code":"INVALID_QUOTE","line":1}` |
| A final backslash in a single-quoted value (§3.1) | `"x: 'end\\'"` | | Strict | Error `{"code":"INVALID_QUOTE","line":1}` | `{"x":"end\\"}` | |
| | | | Non-strict | `{"x":"'end\\'"}` | `{"x":"end\\"}` | |
| Unquoted backslash before a hash (§4.1) | `"a: part\\#one"` | | | `{"a":"part#one"}` | `{"a":"part\\#one"}` | |
| Tab in structural indentation (§5.1) | `"a:\n\tk: 1"` | | Strict | `{"a":{"k":1}}` | Error `{"code":"INVALID_INDENTATION","line":2}` | |
| | | | Non-strict | `{"a":{"k":1}}` | `{"a":null}` | `{"code":"INVALID_INDENTATION","line":2}` |
| Tab before text in a scalar body (§5.3) | `"d: \u007c\n  first\n\tsecond"` | | Strict | `{"d":"first\nsecond"}` | Error `{"code":"INVALID_INDENTATION","line":3}` | |
| | | | Non-strict | `{"d":"first\nsecond"}` | `{"d":"first\n"}` | `{"code":"INVALID_INDENTATION","line":3}` |
| German dates and times (§6) | `"x: [01.02.2024, 1.2.2024, 01.02.2024 03:04:05]"` | | | `{"x":[{"$instant":"2024-02-01T00:00:00Z"},{"$instant":"2024-02-01T00:00:00Z"},{"$instant":"2024-02-01T03:04:05Z"}]}` | `{"x":["01.02.2024","1.2.2024","01.02.2024 03:04:05"]}` | |
| Slash dates and times (§6) | `"x: [2024/03/01, 2024/03/01 03:04]"` | | | `{"x":[{"$instant":"2024-03-01T00:00:00Z"},{"$instant":"2024-03-01T03:04:00Z"}]}` | `{"x":["2024/03/01","2024/03/01 03:04"]}` | |
| A date-time without a zone (§6) | `"d: 2024-03-01T09:00:00"` | | Strict | `{"d":{"$instant":"2024-03-01T09:00:00Z"}}` | Error `{"code":"INVALID_DATE","line":1}` | |
| | | | Non-strict | `{"d":{"$instant":"2024-03-01T09:00:00Z"}}` | `{"d":"2024-03-01T09:00:00"}` | `{"code":"INVALID_DATE","line":1}` |
| Invalid components in a zone-less date-time (§6) | `"d: 2024-02-30T09:00:00"` | | Strict | Error `{"code":"INVALID_DATE","line":1}` | Error `{"code":"INVALID_DATE","line":1}` | |
| | | | Non-strict | `{"d":"2024-02-30T09:00:00"}` | `{"d":"2024-02-30T09:00:00"}` | `{"code":"INVALID_DATE","line":1}` |
| Space separator (§6) | `"d: 2024-03-01 09:00:00Z"` | | Strict | `{"d":"2024-03-01 09:00:00Z"}` | Error `{"code":"INVALID_DATE","line":1}` | |
| | | | Non-strict | `{"d":"2024-03-01 09:00:00Z"}` | `{"d":{"$instant":"2024-03-01T09:00:00Z"}}` | `{"code":"INVALID_DATE","line":1}` |
| Tab separator (§6) | `"d: 2024-03-01\t09:00:00Z"` | | Strict | `{"d":"2024-03-01\t09:00:00Z"}` | Error `{"code":"INVALID_DATE","line":1}` | |
| | | | Non-strict | `{"d":"2024-03-01\t09:00:00Z"}` | `{"d":"2024-03-01\t09:00:00Z"}` | `{"code":"INVALID_DATE","line":1}` |
| Lowercase time separator (§6) | `"d: 2024-03-01t09:00:00Z"` | | Strict | `{"d":"2024-03-01t09:00:00Z"}` | Error `{"code":"INVALID_DATE","line":1}` | |
| | | | Non-strict | `{"d":"2024-03-01t09:00:00Z"}` | `{"d":"2024-03-01t09:00:00Z"}` | `{"code":"INVALID_DATE","line":1}` |
| Fractional seconds (§6) | `"d: 2024-03-01T09:00:00.5Z"` | | Strict | `{"d":"2024-03-01T09:00:00.5Z"}` | Error `{"code":"INVALID_DATE","line":1}` | |
| | | | Non-strict | `{"d":"2024-03-01T09:00:00.5Z"}` | `{"d":{"$instant":"2024-03-01T09:00:00Z"}}` | `{"code":"INVALID_DATE","line":1}` |
| One-digit month (§6) | `"d: 2024-3-01T09:00:00Z"` | | Strict | `{"d":"2024-3-01T09:00:00Z"}` | Error `{"code":"INVALID_DATE","line":1}` | |
| | | | Non-strict | `{"d":"2024-3-01T09:00:00Z"}` | `{"d":"2024-3-01T09:00:00Z"}` | `{"code":"INVALID_DATE","line":1}` |
| One-digit day (§6) | `"d: 2024-03-1T09:00:00Z"` | | Strict | `{"d":"2024-03-1T09:00:00Z"}` | Error `{"code":"INVALID_DATE","line":1}` | |
| | | | Non-strict | `{"d":"2024-03-1T09:00:00Z"}` | `{"d":"2024-03-1T09:00:00Z"}` | `{"code":"INVALID_DATE","line":1}` |
| One-digit hour (§6) | `"d: 2024-03-01T9:00:00Z"` | | Strict | `{"d":"2024-03-01T9:00:00Z"}` | Error `{"code":"INVALID_DATE","line":1}` | |
| | | | Non-strict | `{"d":"2024-03-01T9:00:00Z"}` | `{"d":"2024-03-01T9:00:00Z"}` | `{"code":"INVALID_DATE","line":1}` |
| Zone without minutes (§6) | `"d: 2024-03-01T09:00:00+01"` | | Strict | `{"d":"2024-03-01T09:00:00+01"}` | Error `{"code":"INVALID_DATE","line":1}` | |
| | | | Non-strict | `{"d":"2024-03-01T09:00:00+01"}` | `{"d":"2024-03-01T09:00:00+01"}` | `{"code":"INVALID_DATE","line":1}` |
| One-digit zone hour (§6) | `"d: 2024-03-01T09:00:00+1:00"` | | Strict | `{"d":"2024-03-01T09:00:00+1:00"}` | Error `{"code":"INVALID_DATE","line":1}` | |
| | | | Non-strict | `{"d":"2024-03-01T09:00:00+1:00"}` | `{"d":"2024-03-01T09:00:00+1:00"}` | `{"code":"INVALID_DATE","line":1}` |
| Zone without a colon (§6) | `"d: 2024-03-01T09:00:00+0100"` | | Strict | `{"d":"2024-03-01T09:00:00+0100"}` | Error `{"code":"INVALID_DATE","line":1}` | |
| | | | Non-strict | `{"d":"2024-03-01T09:00:00+0100"}` | `{"d":{"$instant":"2024-03-01T08:00:00Z"}}` | `{"code":"INVALID_DATE","line":1}` |
| Whitespace before the zone (§6) | `"d: 2024-03-01T09:00:00 +01:00"` | | Strict | `{"d":"2024-03-01T09:00:00 +01:00"}` | Error `{"code":"INVALID_DATE","line":1}` | |
| | | | Non-strict | `{"d":"2024-03-01T09:00:00 +01:00"}` | `{"d":{"$instant":"2024-03-01T08:00:00Z"}}` | `{"code":"INVALID_DATE","line":1}` |
| Eight-digit escape for a surrogate (§3.1) | `"x: \"\\U0000D800\""` | | Strict | `{"x":"\ud800"}` | Error `{"code":"INVALID_ESCAPE","line":1}` | |
| | | | Non-strict | `{"x":"\ud800"}` | `{"x":"\\U0000D800"}` | `{"code":"INVALID_ESCAPE","line":1}` |
| Trailing text after a collection in a member (§4.2) | `"x: {title: [WIP] my post}"` | | Strict | `{"x":{"title":"[WIP] my post"}}` | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | | Non-strict | `{"x":{"title":"[WIP] my post"}}` | `{"x":{"title":"[WIP] my post"}}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| Trailing text after a collection in an item (§4.2) | `"x: [[1] x]"` | | Strict | `{"x":["[1] x"]}` | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | | Non-strict | `{"x":["[1] x"]}` | `{"x":["[1] x"]}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| First matching closer ends a collection (§4.2) | `"x: [a], [b]"` | | Strict | `{"x":["a], [b"]}` | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | | Non-strict | `{"x":["a], [b"]}` | `{"x":"[a], [b]"}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| An open quoted region hides a closer (§4.2) | `"x: [a, \"b]"` | | Strict | Error `{"code":"INVALID_QUOTE","line":1}` | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | | Non-strict | `{"x":["a","\"b"]}` | `{"x":"[a, \"b]"}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| An unmatched inner opener leaves the outer collection unclosed (§4.2) | `"x: [[x]"` | | Strict | `{"x":["[x"]}` | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | | Non-strict | `{"x":["[x"]}` | `{"x":"[[x]"}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| An inner closer must match its opener (§4.2) | `"x: {k: a]}"` | | Strict | `{"x":{"k":"a]"}}` | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | | Non-strict | `{"x":{"k":"a]"}}` | `{"x":"{k: a]}"}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| An empty line interrupts a join (§5.3) | `"d: \u007c\n  one\n\n  ^^two"` | | | `{"d":"one\n two"}` | `{"d":"one\n\ntwo\n"}` | |
| A path through a pure reference no longer forms a cycle with the container being copied (§9.2) | `"copy: ${record}\nrecord:\n  number: 7\n  label: ${copy.number}\n"` | | Strict | Error `{"code":"UNRESOLVED_REFERENCE","line":1,"column":7,"token":"${record}"}` | `{"copy":{"number":7,"label":7},"record":{"number":7,"label":7}}` | |
| | | | Non-strict | `{"copy":"${record}","record":{"number":7,"label":"${copy.number}"}}` | `{"copy":{"number":7,"label":7},"record":{"number":7,"label":7}}` | |
| A path through a pure reference can pass an unresolved sibling (§9.2) | `"r:\n  n: 7\n  m: ${absent}\nc: ${r}\nx: ${c.n}"` | | Strict | Error `{"code":"UNRESOLVED_REFERENCE","line":3,"column":6,"token":"${absent}"}` | Error `{"code":"UNRESOLVED_REFERENCE","line":3,"column":6,"token":"${absent}"}` | |
| | | | Non-strict | `{"r":{"n":7,"m":"${absent}"},"c":"${r}","x":"${c.n}"}` | `{"r":{"n":7,"m":"${absent}"},"c":"${r}","x":7}` | `{"code":"UNRESOLVED_REFERENCE","line":3,"column":6,"token":"${absent}"}`, `{"code":"UNRESOLVED_REFERENCE","line":4,"column":4,"token":"${r}"}` |
| A hard failure blocks a dependent token (§9.2) | `"a: ${b}\nb: see ${m}\nm:\n  k: 1\n"` | | Strict | Error `{"code":"UNRESOLVED_REFERENCE","line":1,"column":4,"token":"${b}"}` | Error `{"code":"INVALID_INTERPOLATION","line":2,"column":8,"token":"${m}"}` | |
| | | | Non-strict | Error `{"code":"INVALID_INTERPOLATION","line":2,"column":8,"token":"${m}"}` | Error `{"code":"INVALID_INTERPOLATION","line":2,"column":8,"token":"${m}"}` | |
| A hard failure also blocks a token with an unresolved dependency (§9.2) | `"a: ${b}\nb:\n  x: ${missing}\n  y: see ${m}\nm:\n  k: 1\n"` | | Strict | Error `{"code":"UNRESOLVED_REFERENCE","line":1,"column":4,"token":"${b}"}` | Error `{"code":"UNRESOLVED_REFERENCE","line":3,"column":6,"token":"${missing}"}` | |
| | | | Non-strict | Error `{"code":"INVALID_INTERPOLATION","line":4,"column":10,"token":"${m}"}` | Error `{"code":"INVALID_INTERPOLATION","line":4,"column":10,"token":"${m}"}` | |
| Mapping interpolation checks shape first (§9.3) | `"m:\n  a: ${missing}\nx: see ${m}\n"` | | Strict | Error `{"code":"UNRESOLVED_REFERENCE","line":2,"column":6,"token":"${missing}"}` | Error `{"code":"UNRESOLVED_REFERENCE","line":2,"column":6,"token":"${missing}"}` | |
| | | | Non-strict | `{"m":{"a":"${missing}"},"x":"see ${m}"}` | Error `{"code":"INVALID_INTERPOLATION","line":3,"column":8,"token":"${m}"}` | |
| Array interpolation checks every element's shape first (§9.3) | `"x: see ${arr}\narr: [${missing}, {a: 1}]\n"` | | Strict | Error `{"code":"UNRESOLVED_REFERENCE","line":1,"column":8,"token":"${arr}"}` | Error `{"code":"INVALID_INTERPOLATION","line":1,"column":8,"token":"${arr}"}` | |
| | | | Non-strict | `{"x":"see ${arr}","arr":["${missing}",{"a":1}]}` | Error `{"code":"INVALID_INTERPOLATION","line":1,"column":8,"token":"${arr}"}` | |
| A doubled dollar in active text (§9.1) | `"a: 1\nb: $${a}"` | | | `{"a":1,"b":"$1"}` | `{"a":1,"b":"${a}"}` | |
| Incomplete reference (§9.1) | `"s: ${a"` | | Strict | `{"s":"${a"}` | Error `{"code":"INVALID_REFERENCE_SYNTAX","line":1,"column":4,"token":"${"}` | |
| | | | Non-strict | `{"s":"${a"}` | `{"s":"${a"}` | `{"code":"INVALID_REFERENCE_SYNTAX","line":1,"column":4,"token":"${"}` |
| Spelling typed by the YAML core schema (§6) | `"n: 007"` | | Strict | `{"n":"007"}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{"n":"007"}` | `{"n":"007"}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| Integer outside the safe range (§6) | `"n: 9007199254740992"` | | Strict | `{"n":"9007199254740992"}` | Error `{"code":"INVALID_NUMBER","line":1}` | |
| | | | Non-strict | `{"n":"9007199254740992"}` | `{"n":"9007199254740992"}` | `{"code":"INVALID_NUMBER","line":1}` |
| Lowercase UTC zone (§6) | `"d: 2024-01-01T10:00:00z"` | | Strict | `{"d":"2024-01-01T10:00:00z"}` | Error `{"code":"INVALID_DATE","line":1}` | |
| | | | Non-strict | `{"d":"2024-01-01T10:00:00z"}` | `{"d":"2024-01-01T10:00:00z"}` | `{"code":"INVALID_DATE","line":1}` |
| Comment after a block header (§4.1) | `"k: \u007c # note"` | | Strict | `{"k":"\u007c"}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{"k":"\u007c"}` | `{"k":"\u007c"}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| Document spelling in interpolation through a copy (§9.3) | `"d: 2024-03-01\nv: 1.10\ncopy: ${v}\ns: on ${d} for ${copy}"` | | | `{"d":{"$instant":"2024-03-01T00:00:00Z"},"v":1.1,"copy":1.1,"s":"on 2024-03-01T00:00:00Z for 1.1"}` | `{"d":{"$instant":"2024-03-01T00:00:00Z"},"v":1.1,"copy":1.1,"s":"on 2024-03-01 for 1.10"}` | |
| Four-edge dependency (§7) | `"a: ${b}\nb: ${c}\nc: ${d}\nd: ${e}\ne: 7"` | | Strict | Error `{"code":"UNRESOLVED_REFERENCE","line":1,"column":4,"token":"${b}"}` | `{"a":7,"b":7,"c":7,"d":7,"e":7}` | |
| | | | Non-strict | `{"a":"${b}","b":7,"c":7,"d":7,"e":7}` | `{"a":7,"b":7,"c":7,"d":7,"e":7}` | |
| Complete forbidden sequence skips its contents (§5.2) | `"s:\n  - [[1]]"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":2}` | Error `{"code":"INVALID_FLOW_SYNTAX","line":2}` | |
| | | | Non-strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":2}` | `{"s":[null]}` | `{"code":"INVALID_FLOW_SYNTAX","line":2}` |
| Preserve trailing spaces and clip the literal body (§2, §5.3) | `"k: \u007c\n  text  \n"` | | | `{"k":"text"}` | `{"k":"text  \n"}` | |
| Strip the literal body (§5.3) | `"k: \u007c-\n  text\n"` | | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | `{"k":"text"}` | |
| | | | Non-strict | `{"k":"\u007c-"}` | `{"k":"text"}` | |
| A zoned date-time without seconds (§6) | `"d: 2024-03-01T09:00Z"` | | Strict | `{"d":{"$instant":"2024-03-01T09:00:00Z"}}` | Error `{"code":"INVALID_DATE","line":1}` | |
| | | | Non-strict | `{"d":{"$instant":"2024-03-01T09:00:00Z"}}` | `{"d":"2024-03-01T09:00Z"}` | `{"code":"INVALID_DATE","line":1}` |
| Implicit mapping in a flow sequence (§4.2) | `"tags: [lake, depth:]"` | | Strict | `{"tags":["lake","depth:"]}` | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | | Non-strict | `{"tags":["lake","depth:"]}` | `{"tags":["lake","depth:"]}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| Explicit key in a sequence (§3) | `"items:\n  - ? site"` | | Strict | `{"items":["? site"]}` | Error `{"code":"UNSUPPORTED_YAML","line":2}` | |
| | | | Non-strict | `{"items":["? site"]}` | `{"items":["? site"]}` | `{"code":"UNSUPPORTED_YAML","line":2}` |
| Literal header in a flow value (§6) | `"meta: {body: \u007c}"` | | Strict | `{"meta":{"body":"\u007c"}}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{"meta":{"body":"\u007c"}}` | `{"meta":{"body":"\u007c"}}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| Unquoted typed key (§3) | `"01: page"` | | Strict | `{"01":"page"}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{"01":"page"}` | `{"01":"page"}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| Whitespace on an inline edge (§4.1) | `"draft: false\u00a0"` | | Strict | `{"draft":false}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{"draft":false}` | `{"draft":"false\u00a0"}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| Whitespace before a hash (§4.1) | `"name: hill\u3000#east"` | | Strict | `{"name":"hill"}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{"name":"hill"}` | `{"name":"hill\u3000#east"}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| Whitespace before a key separator (§3) | `"name\u00a0: hill"` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{}` | `{"name\u00a0":"hill"}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| Whitespace after an item dash (§1) | `"tags:\n  -\u00a0east"` | | Strict | `{"tags":["east"]}` | Error `{"code":"UNSUPPORTED_YAML","line":2}` | |
| | | | Non-strict | `{"tags":["east"]}` | `{"tags":null}` | `{"code":"UNSUPPORTED_YAML","line":2}`, `{"code":"INVALID_INDENTATION","line":2}` |
| Whitespace on a comment line (§1) | `"\u3000# note\na: 1"` | | Strict | `{"a":1}` | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | |
| | | | Non-strict | `{"a":1}` | `{"a":1}` | `{"code":"UNRECOGNIZED_LINE","line":1}` |
| First text line sets literal indentation (§5.3) | `"note: \u007c\n    north\n  # detail\nend: yes"` | | | `{"note":"  north\n# detail","end":"yes"}` | `{"note":"north\n","end":"yes"}` | |
| Tab on a whitespace-only literal body line (§5.3) | `"note: \u007c\n  \t\n    north"` | | Strict | `{"note":"\nnorth"}` | Error `{"code":"INVALID_INDENTATION","line":2}` | |
| | | | Non-strict | `{"note":"\nnorth"}` | `{"note":"\nnorth\n"}` | `{"code":"INVALID_INDENTATION","line":2}` |
| Explicit block key (§3) | `"? page: value"` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{}` | `{}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| A float key containing a decimal point (§3) | `"3.75: v"` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{}` | `{"3.75":"v"}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| Strip header as a flow item (§6) | `"info: [\u007c-]"` | | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{"info":["\u007c-"]}` | `{"info":["\u007c-"]}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| Less-indented text after a literal (§5.3) | `"a: \u007c\n    ^^next\n  end"` | | Strict | `{"a":"  ^^next\nend"}` | Error `{"code":"INVALID_INDENTATION","line":3}` | |
| | | | Non-strict | `{"a":"  ^^next\nend"}` | `{"a":"next\n"}` | `{"code":"INVALID_INDENTATION","line":3}` |
| Clip at end of input (§5.3) | `"caption: \u007c\n  west"` | | | `{"caption":"west"}` | `{"caption":"west\n"}` | |
| Tab-led comment after a literal (§5.1, §5.3) | `"d: \u007c\n  first\n\t# c"` | | | `{"d":"first\n# c"}` | `{"d":"first\n"}` | |
| Excess indentation on a leading empty literal line (§5.3) | `"a: \u007c\n     \n  text\n"` | | Strict | `{"a":"\ntext"}` | Error `{"code":"INVALID_INDENTATION","line":2}` | |
| | | | Non-strict | `{"a":"\ntext"}` | `{"a":"   \ntext\n"}` | `{"code":"INVALID_INDENTATION","line":2}` |

<!-- /examples -->

### 12.1 Calls and diagnostics

The comparison uses JavaScript where a distinction concerns host values. In the public diagnostic fields row, the earlier code identifies the selected error. Only its message and line were required fields. A call error carries no Lima diagnostic code.

<!-- examples -->

| Changed reading and rule | Document (JSON string) | Entry point | Options | Strictness | Earlier reading | Lima 2.1 | Lima 2.1 warnings |
| --- | --- | --- | --- | --- | --- | --- | --- |
| An options argument must be a plain object unless omitted, null or undefined (§2) | `"a: 1"` | `parseCore` | `[]` | As called | `{"a":1}` | Call error | |
| A null partial set is a supplied value (§2) | `""` | | `{partials: null}` | | `{}` | Call error | |
| Class instance as options (§2) | `"a: 1"` | | `new (class Options {})()` | As called | `{"a":1}` | Call error | |
| Only own options count (§2) | `"x: ${missing}"` | | `{strict: true}`; inherited in this JavaScript realm: `Object.prototype.mode = "core"` | As called | `{"x":"${missing}"}` | Error `{"code":"UNRESOLVED_REFERENCE","line":1,"column":4,"token":"${missing}"}` | |
| An undefined property counts as omitted (§2) | `"a: 1"` | | `{mode: "core", partials: undefined}` | | Call error | `{"a":1}` | |
| A defined partial set must be a plain mapping (§2) | `""` | | `{partials: []}` | | `{}` | Call error | |
| Option type is checked before reading the document (§2) | `"a: 1"` | `parseCore` | `{strict: "yes"}` | As called | `{"a":1}` | Call error | |
| Ill-formed text in a partial string (§8.1) | `"x: $(p)"` | | `{partials: {p: "\ud800"}}` | | `{"x":"\ud800"}` | Error `{"code":"INVALID_PARTIAL","partial":"p","path":"p"}` | |
| Ill-formed partial key (§8.1) | `""` | | `{partials: {p: {"\ud800": 0}}}` | | `{}` | Error `{"code":"INVALID_PARTIAL","partial":"p","path":"p"}` | |
| Symbol name in the partial set (§8.1) | `""` | | `{partials: {[Symbol()]: 0}}` | | `{}` | Error `{"code":"INVALID_PARTIAL"}` | |
| Symbol key on a partial collection (§8.1) | `""` | | `{partials: {p: {[Symbol()]: 0}}}` | | `{}` | Error `{"code":"INVALID_PARTIAL","partial":"p","path":"p"}` | |
| A missing array element is invalid at its index (§8.1) | `""` | | `{partials: {p: Array(1)}}` | | `{}` | Error `{"code":"INVALID_PARTIAL","partial":"p","path":"p[0]"}` | |
| Invalid key reported at its containing mapping (§8.1) | `""` | | `{partials: {p: {["k".repeat(129)]: 0}}}` | | Error `{"code":"INVALID_PARTIAL","partial":"p","path":…}`, with `path` `"p." + "k".repeat(129)` | Error `{"code":"INVALID_PARTIAL","partial":"p","path":"p"}` | |
| Partial values checked in name order (§8.1) | `""` | | `{partials: {b: NaN, a: NaN}}` | | Error `{"code":"INVALID_PARTIAL","partial":"b","path":"b"}` | Error `{"code":"INVALID_PARTIAL","partial":"a","path":"a"}` | |
| Combined partial budget checked on descent (§8.1) | `""` | | `{partials: {a: Array(4096).fill(0), b: NaN}}` | | Error `{"code":"INVALID_PARTIAL","partial":"b","path":"b"}` | Error `{"code":"INVALID_PARTIAL"}` | |
| Top-level entry count precedes local errors (§2) | `"junk\n" + Array.from({length: 129}, (_, i) => i + ":").join("\n")` | | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | Error `{"code":"RESOURCE_LIMIT","line":1}` | |
| | | | | Non-strict | Error `{"code":"RESOURCE_LIMIT","line":1}` | Error `{"code":"RESOURCE_LIMIT","line":1}` | |
| Code and context fields required on public diagnostics (§10) | `"a: 1\na: 2"` | | | Strict | Error `{"code":"DUPLICATE_KEY","line":2}` | Error `{"code":"DUPLICATE_KEY","line":2,"key":"a"}` | |
| | | | | Non-strict | `{"a":2}` with warning `{"line":2}` | `{"a":2}` | `{"code":"DUPLICATE_KEY","line":2,"key":"a"}` |
| Malformed quoted key at an undecided block's base (§5.1, §10) | `"p:\n  \"bad: text"` | | | Strict | Error `{"code":"INVALID_INDENTATION","line":2}` | Error `{"code":"UNRECOGNIZED_LINE","line":2}` | |
| | | | | Non-strict | `{"p":null}` | `{"p":null}` | `{"code":"UNRECOGNIZED_LINE","line":2}` |
| An accessor for a declared option is a call error before document processing (§2 step 1) | `"junk"` | | `{get strict() { return false }}` | As called | `{}`, after invoking the getter | Call error | |
| Mapping keys within a partial are visited in code-point order (§8.1 step 2) | `""` | | `{partials: {p: {b: [[0]], a: [[0]]}}}` | | Error `{"code":"INVALID_PARTIAL","partial":"p","path":"p.b[0]"}` | Error `{"code":"INVALID_PARTIAL","partial":"p","path":"p.a[0]"}` | |
| The first successful substitution identifies an overflowing string (§9.4 step 2) | `"x: ${missing} $(p) $(p)"` | | `{partials: {p: "x".repeat(9000)}}` | Strict | Error `{"code":"RESOURCE_LIMIT","line":1,"column":4,"token":"${missing}"}` | Error `{"code":"UNRESOLVED_REFERENCE","line":1,"column":4,"token":"${missing}"}` | |
| | | | | Non-strict | Error `{"code":"RESOURCE_LIMIT","line":1,"column":4,"token":"${missing}"}` | Error `{"code":"RESOURCE_LIMIT","line":1,"column":15,"token":"$(p)"}` | |
| A failed scalar counts as the 65,537th result node (§9.4 step 3) | `Array.from({length: 17}, (_, i) => "k" + i + ": $(p)").concat("m: {}", "s: [" + Array(15).fill(0).join(",") + "]", "x: text ${m}").join("\n")` | | `{partials: {p: Array(3853).fill(0)}}` | | Error `{"code":"INVALID_INTERPOLATION","line":20,"column":9,"token":"${m}"}` | Error `{"code":"RESOURCE_LIMIT","line":1,"column":5,"token":"$(p)"}` | |
| The array inserted at the invalid element site brings final depth to 17 (§9.4 step 3) | `"x: $(p)\ns:\n- ${x}"` | | `{partials: {p: [Array.from({length: 14}).reduce(v => ({k: v}), {})]}}` | | Error `{"code":"INVALID_REFERENCE_SHAPE","line":3,"column":3,"token":"${x}"}` | Error `{"code":"RESOURCE_LIMIT","line":1,"column":4,"token":"$(p)"}` | |
| A failed string conversion supplies zero characters (§9.2 step 5, §9.4 step 2) | `"m: {}\nx: $(p)${m}"` | | `{partials: {p: "x".repeat(16384)}}` | | Error `{"code":"RESOURCE_LIMIT","line":2,"column":4,"token":"$(p)"}` | Error `{"code":"INVALID_INTERPOLATION","line":2,"column":8,"token":"${m}"}` | |
| Unknown enumerable option (§2) | `"a: 1"` | | `{Strict: false}` | | `{"a":1}` | Call error | |
| Only collection insertions participate in depth attribution (§9.4) | `"one: 1\nbox:\n  leaf: ${one}\nk0:\n  k1:\n    k2:\n      k3:\n        k4:\n          k5:\n            k6:\n              k7:\n                k8:\n                  k9:\n                    k10:\n                      k11:\n                        k12:\n                          k13:\n                            k14:\n                              k15:\n                                end: ${box}"` | | | | Error `{"code":"RESOURCE_LIMIT","line":3,"column":9,"token":"${one}"}` | Error `{"code":"RESOURCE_LIMIT","line":20,"column":38,"token":"${box}"}` | |
| Only collection insertions participate in node-count attribution (§9.4) | `"z: 1\nfirst: ${z}\nk0: $(p)\nk1: $(p)\nk2: $(p)\nk3: $(p)\nk4: $(p)\nk5: $(p)\nk6: $(p)\nk7: $(p)\nk8: $(p)\nk9: $(p)\nk10: $(p)\nk11: $(p)\nk12: $(p)\nk13: $(p)\nk14: $(p)\nk15: $(p)\nk16: $(p)"` | | `{partials: {p: Array(4095).fill(0)}}` | | Error `{"code":"RESOURCE_LIMIT","line":2,"column":8,"token":"${z}"}` | Error `{"code":"RESOURCE_LIMIT","line":3,"column":5,"token":"$(p)"}` | |
| A colon inside a comment cannot introduce an entry (§3) | `"a:\n  foo # note: text"` | | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":2}` | Error `{"code":"INVALID_INDENTATION","line":2}` | |
| | | | | Non-strict | `{"a":null}` | `{"a":null}` | `{"code":"INVALID_INDENTATION","line":2}` |
| Cyclic spelling contributes to length only on recovery (§9.4) | `"v: $(p)${v}"` | | `{partials: {p: "x".repeat(16384)}}` | Strict | Error `{"code":"RESOURCE_LIMIT","line":1,"column":4,"token":"$(p)"}` | Error `{"code":"UNRESOLVED_REFERENCE","line":1,"column":8,"token":"${v}"}` | |
| | | | | Non-strict | Error `{"code":"RESOURCE_LIMIT","line":1,"column":4,"token":"$(p)"}` | Error `{"code":"RESOURCE_LIMIT","line":1,"column":4,"token":"$(p)"}` | |
| A non-enumerable option is omitted (§2) | `"junk"` | | `Object.defineProperty({}, "strict", {value: false})` | As called | `{}` | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | |

<!-- /examples -->

### 12.2 Changes in 2.1

Lima 2.1 changes non-strict reading. Strict mode accepts the same documents with the same values as Lima 2.0. For a document that strict mode refuses, the selected error can differ where a rule below changes which check comes first, as §11 allows in a minor version.

- **Every recovery warns** (§10). Lima 2.0 gave no warning for a skipped line (§5.1), a nested block sequence or a flow sequence as a block item (§5.2), an unclosed quote or text after a closing quote (§4.1), an invalid escape (§3.1), a malformed flow collection, text after a collection, an empty flow item, a trailing comma or a missing flow-mapping separator (§4.2), an unsupported YAML header, anchor, alias or tag, a float outside the binary64 range or an invalid component in a `date` (§6), or an unresolved reference (§9.4).
- **Folded block scalars.** Non-strict mode reads a keyed `>` or `>-` with the extent and the value that YAML 1.2.2 defines (§5.3 step 5). Where YAML rejects the body, and in Lima 2.0 always, the header is a string and its body is skipped.
- **Loose date-times.** Non-strict mode reads a `loose-date-time` with valid components as an instant (§6 step 5). Lima 2.0 read a string.
- **Implicit pairs.** Non-strict mode reads an implicit pair in a flow sequence, a recognised key and Lima's separator before a value that opens no collection, as a mapping, and a quote can open its value (§4.1 step 2, §4.2 step 5). Lima 2.0 read the item as a string.
- **Wide whitespace is text** in non-strict mode (§1), a lexical guarantee (§11). Lima 2.0 passed over wide whitespace after an item dash and before a block key, treated a line of wide whitespace, or one with wide whitespace before its first `#`, as an empty or comment line, began a comment at a hash after a closing quote or bracket and wide whitespace, and trimmed wide whitespace after a delimited value or key. Strict mode refuses the same documents. In some cases of wide whitespace it now reports another code or line, which §11 allows in a minor version, as the table shows for a dash after a compact sequence. Line breaks are no longer called wide.
- **Checks made explicit.** The trailing edge of a flow mapping item without a separator is checked before the fallback (§4.2 step 5), so strict mode reports `UNSUPPORTED_YAML` there. A recognised block key reports wide whitespace before a hash inside it (§3 step 2). §3 step 2 now says that recognition sets aside the whole run of whitespace at each end of a key, which Lima 2.0 left open for a mixed run. §5.4 names the padding after a dash. §1 and §5.1 name the two places where the dash-gap check runs, the base of a block and the start of an item's text, and §5.1 step 3 says that it does not run at the key offset of an object item, where the key checks of §3 apply.
- **The warning callback is called as a plain function** (§2), with the diagnostic as its only argument. Lima 2.0 did not say how a reader calls it. Its TypeScript reader called `onWarning` as a method of the reader's state, which a callback written as an ordinary function received as `this`. The plain call hands it no receiver, and what `this` then is, the host language decides.
- **Go represents an instant by `time.Time`** in UTC with zero nanoseconds (§2). Lima 2.0 prescribed a signed 64-bit count of seconds for Go, `Instant.EpochSeconds`, beside `Instant.epoch_seconds` for Rust. No Go module that implements Lima 2.0 was released: Lima 2.1 is the first release of the `/v2` module, and it has `time.Time`, whose `Unix()` is that count. The Go module released before it, for the earlier Core and References specifications, returns the count. The abstract value is the same.

Three corrections of the TypeScript reader of Lima 2.0 change no rule (§11 rule 1). A comment that starts inside an unclosed flow collection ends the value, also where the comment holds another hash after whitespace (§4.1 step 3): for `k: [x # # note` non-strict mode returns `"[x"`, where that reader returned `"[x #"` without a warning, and for wide whitespace before the second hash strict mode reports the unclosed collection, where that reader reported `UNSUPPORTED_YAML`. A sequence item with an invalid key and wide whitespace before it (§5.2 step 3) has one warning for that leading edge, where that reader checked the same edge a second time when it kept the item as a string. The diagnostics of a literal body come before its length (§5.3 step 2). Lima 2.0 already read a value before it checked the length of the string produced (§2 step 5) and measured a block scalar after joining its lines (§7), but its reader checked the bound while it read the body, so a body that had crossed the bound hid the diagnostic of a later line. For `x: |` over a line of 16,384 characters, which its final line break takes over the bound, and an empty line that holds a tab, strict mode reports `INVALID_INDENTATION` at line 3, where that reader reported `RESOURCE_LIMIT` at line 1, and non-strict mode warns at line 3 before the `RESOURCE_LIMIT` error.

The table gives the new readings in both modes. Three of its documents read differently from YAML by the block rules of §5 and the key grammar of §3: for `"tags:\n  -\u00a0east"`, `"\u00a0-1: 2"` and `"x: {a\u00a0}"` YAML reads `{"tags":"-\u00a0east"}`, `{"\u00a0-1":2}` and `{"x":{"a\u00a0":null}}`.

<!-- examples -->

| Changed reading and rule | Document (JSON string) | Strictness | Lima 2.0 | Lima 2.1 | Lima 2.1 warnings |
| --- | --- | --- | --- | --- | --- |
| A skipped line warns (§5.1) | `"a: 1\nstray\nb: 2"` | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":2}` | Error `{"code":"UNRECOGNIZED_LINE","line":2}` | |
| | | Non-strict | `{"a":1,"b":2}` | `{"a":1,"b":2}` | `{"code":"UNRECOGNIZED_LINE","line":2}` |
| A kept unresolved token warns (§9.4) | `"a: ${missing}"` | Strict | Error `{"code":"UNRESOLVED_REFERENCE","line":1,"column":4,"token":"${missing}"}` | Error `{"code":"UNRESOLVED_REFERENCE","line":1,"column":4,"token":"${missing}"}` | |
| | | Non-strict | `{"a":"${missing}"}` | `{"a":"${missing}"}` | `{"code":"UNRESOLVED_REFERENCE","line":1,"column":4,"token":"${missing}"}` |
| Folded clip keeps the breaks around a more indented line (§5.3) | `"note: >\n  one\n  two\n\n  three\n    four\n  five\n"` | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | Non-strict | `{"note":">"}` | `{"note":"one two\nthree\n  four\nfive\n"}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| Folded strip, where `^^` is text (§5.3) | `"note: >-\n\n  one\n  ^^two\n\n"` | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | Non-strict | `{"note":">-"}` | `{"note":"\none ^^two"}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| A space for `T` and an offset without its colon (§6) | `"date: 2024-01-01 10:00:00 +0100"` | Strict | Error `{"code":"INVALID_DATE","line":1}` | Error `{"code":"INVALID_DATE","line":1}` | |
| | | Non-strict | `{"date":"2024-01-01 10:00:00 +0100"}` | `{"date":{"$instant":"2024-01-01T09:00:00Z"}}` | `{"code":"INVALID_DATE","line":1}` |
| A fraction is truncated (§6) | `"at: 2024-01-01 10:00:00.75Z"` | Strict | Error `{"code":"INVALID_DATE","line":1}` | Error `{"code":"INVALID_DATE","line":1}` | |
| | | Non-strict | `{"at":"2024-01-01 10:00:00.75Z"}` | `{"at":{"$instant":"2024-01-01T10:00:00Z"}}` | `{"code":"INVALID_DATE","line":1}` |
| An invalid component leaves a loose date-time as text (§6) | `"at: 2024-02-30 10:00:00 +01:00"` | Strict | Error `{"code":"INVALID_DATE","line":1}` | Error `{"code":"INVALID_DATE","line":1}` | |
| | | Non-strict | `{"at":"2024-02-30 10:00:00 +01:00"}` | `{"at":"2024-02-30 10:00:00 +01:00"}` | `{"code":"INVALID_DATE","line":1}` |
| An implicit pair is a mapping (§4.2) | `"tags: [lake, depth: 3]"` | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | Non-strict | `{"tags":["lake","depth: 3"]}` | `{"tags":["lake",{"depth":3}]}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| A recognised block key reports wide whitespace before a hash (§3) | `"\u00a0\"k\u2009#h\": 1"` | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | Non-strict | `{}` | `{"\u00a0\"k\u2009#h\"":1}` | `{"code":"UNSUPPORTED_YAML","line":1}`, `{"code":"UNSUPPORTED_YAML","line":1}` |
| A mixed whitespace run before a key belongs to its spelling (§3) | `"\u00a0 k: 3"` | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | Non-strict | `{}` | `{"\u00a0 k":3}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| Wide whitespace after a dash begins no item (§1, §5.1) | `"tags:\n  -\u00a0east"` | Strict | Error `{"code":"UNSUPPORTED_YAML","line":2}` | Error `{"code":"UNSUPPORTED_YAML","line":2}` | |
| | | Non-strict | `{"tags":["east"]}` | `{"tags":null}` | `{"code":"UNSUPPORTED_YAML","line":2}`, `{"code":"INVALID_INDENTATION","line":2}` |
| A dash before wide whitespace closes a compact sequence (§5.1) | `"s:\n- k:\n  - x\n  -\u00a0z"` | Strict | Error `{"code":"UNSUPPORTED_YAML","line":4}` | Error `{"code":"INVALID_INDENTATION","line":4}` | |
| | | Non-strict | `{"s":[{"k":["x","z"]}]}` | `{"s":[{"k":["x"]}]}` | `{"code":"INVALID_INDENTATION","line":4}` |
| Wide whitespace before a dash belongs to an invalid key candidate (§3) | `"\u00a0-1: 2"` | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | Non-strict | `{}` | `{}` | `{"code":"UNSUPPORTED_YAML","line":1}`, `{"code":"UNRECOGNIZED_LINE","line":1}` |
| The trailing edge of a flow mapping item without a separator (§4.2) | `"x: {a\u00a0}"` | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | Non-strict | `{"x":"{a\u00a0}"}` | `{"x":"{a\u00a0}"}` | `{"code":"UNSUPPORTED_YAML","line":1}`, `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| An implicit pair with an invalid key stays text (§4.2) | `"x: [@two: 1]"` | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | Non-strict | `{"x":["@two: 1"]}` | `{"x":["@two: 1"]}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |

<!-- /examples -->

### 12.3 Changes in 2.2

Lima 2.2 adds canonical Core writing (§13), with bindings for TypeScript, Python, Rust and Go.
The canonical UTF-8 bytes for a previously accepted ordered, typed value are frozen within Lima 2.x.
In strict and non-strict modes, every reading call has the same outcome, including values, errors, warnings
and diagnostic order, as in Lima 2.1.

### 12.4 Changes in 2.3

Lima 2.3 admits `/` as a `key-char` (§3), so an unquoted key such as `Autor/in` reads as YAML reads it. Through
`name`, every component of a reference takes the slash as well (§8), so `${Autor/in}` reaches that key, and
`partial-name` is the same language as `name`. A slash is no `initial`: `/a: 1` stays refused, and the writer still
quotes a value such as `/path` (§13 step 5.2).

Every call whose strict outcome changes was refused in Lima 2.2, and §11 lets a minor version admit a form
specified as an error. Strict mode now accepts a key that contains a slash as a block key at every level, as the
first key of a sequence item and as a flow mapping key. It accepts a reference with a slash in a document component
or in a component after the partial name. A call that stays refused can select another diagnostic, which §11 also
allows. Such a key is measured against the key length and counted among the top-level entries, each a
`RESOURCE_LIMIT` (§7). Its second occurrence in a mapping is a `DUPLICATE_KEY` (§3 step 3). A reference with a slash
that selects nothing is an `UNRESOLVED_REFERENCE` with its whole token, where Lima 2.2 reported the opener as
`INVALID_REFERENCE_SYNTAX`. For a call that strict mode refuses, the non-strict recovery value and warnings follow
the new readings: a line that Lima 2.2 skipped supplies its member, an implicit pair with such a key is a mapping, and
an error that both modes throw, such as a limit or an invalid interpolation, takes the place of a recovery.

Canonical writing writes such a key without quotes, as YAML reads it (§13 step 5.8): Lima 2.2 wrote the key
`Autor/in` as `"Autor/in"`, Lima 2.3 writes `Autor/in`. A key that starts with `/` stays quoted, since `/` is no
`initial`. Strict Core reads both spellings as the same key.

Lima 2.3 no longer freezes values within 2.x (§11). Until the language is declared stable, a minor version may change
the value of a document that strict mode accepts, and this section lists each such change with an example. No value
that strict mode accepts changes in 2.3.

Non-strict mode reads a fourth form of YAML (§11): a quoted value of a block mapping entry or a block sequence item
that closes on a later line (§5.5). Lima 2.2 kept the opening line as a string with its quote and skipped the lines
after it. The value now has the extent and the line folding of YAML 1.2.2, with one `INVALID_QUOTE` warning at the
opening line. Strict mode reads the opening line alone as before, so no strict outcome changes, and the change is to
a recovery value (§11). Three things follow from the new reading. Lima 2.3 read it as
quoted text and treated its tokens as literal text. From Lima 2.4 they interpolate (§12.5). Its escapes are those of §3.1, each refused one with its own
warning, and no escape decides the extent, so one that YAML rejects does not reject the scalar. Its length is bounded
as a whole, so for a value over the string length non-strict mode throws `RESOURCE_LIMIT` after that warning, where
Lima 2.2 returned the opening line. A quote inside a flow collection, the quote of a key, and a scalar whose extent or
folding YAML rejects keep the reading of Lima 2.2.

<!-- examples -->

| Changed reading and rule | Document (JSON string) | Options | Strictness | Lima 2.2 | Lima 2.3 | Lima 2.3 warnings |
| --- | --- | --- | --- | --- | --- | --- |
| A slash in a block key (§3) | `"Autor/in: x\nAutor/-in: y"` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | `{"Autor/in":"x","Autor/-in":"y"}` | |
| | | | Non-strict | `{}` | `{"Autor/in":"x","Autor/-in":"y"}` | |
| In a nested block key (§5.1) | `"p:\n  a/b: 1"` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":2}` | `{"p":{"a/b":1}}` | |
| | | | Non-strict | `{"p":null}` | `{"p":{"a/b":1}}` | |
| In the first key of a sequence item (§5.2) | `"s:\n  - a/b: 1"` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":2}` | `{"s":[{"a/b":1}]}` | |
| | | | Non-strict | `{"s":["a/b: 1"]}` | `{"s":[{"a/b":1}]}` | |
| In a flow mapping key (§4.2) | `"x: {a/b: 1}"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | `{"x":{"a/b":1}}` | |
| | | | Non-strict | `{"x":{}}` | `{"x":{"a/b":1}}` | |
| In the key of an implicit pair, which strict mode refuses (§4.2) | `"x: [a/b: 1]"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | | Non-strict | `{"x":["a/b: 1"]}` | `{"x":[{"a/b":1}]}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}` |
| A reference reaches a key that holds a slash (§8) | `"\"Autor/in\": x\ny: ${Autor/in}"` | | Strict | Error `{"code":"INVALID_REFERENCE_SYNTAX","line":2,"column":4,"token":"${"}` | `{"Autor/in":"x","y":"x"}` | |
| | | | Non-strict | `{"Autor/in":"x","y":"${Autor/in}"}` | `{"Autor/in":"x","y":"x"}` | |
| A slash in a component after the partial name (§8) | `"y: $(p/q.a/b)"` | `{partials: {"p/q": {"a/b": "x"}}}` | Strict | Error `{"code":"INVALID_REFERENCE_SYNTAX","line":1,"column":4,"token":"$("}` | `{"y":"x"}` | |
| | | | Non-strict | `{"y":"$(p/q.a/b)"}` | `{"y":"x"}` | |
| A reference with a slash that selects nothing is unresolved (§9.2) | `"x: $(p.a/b) ${a/b}"` | | Strict | Error `{"code":"INVALID_REFERENCE_SYNTAX","line":1,"column":4,"token":"$("}` | Error `{"code":"UNRESOLVED_REFERENCE","line":1,"column":4,"token":"$(p.a/b)"}` | |
| | | | Non-strict | `{"x":"$(p.a/b) ${a/b}"}` | `{"x":"$(p.a/b) ${a/b}"}` | `{"code":"UNRESOLVED_REFERENCE","line":1,"column":4,"token":"$(p.a/b)"}`, `{"code":"UNRESOLVED_REFERENCE","line":1,"column":13,"token":"${a/b}"}` |
| A second occurrence of such a key is a duplicate (§3) | `"a/b: 1\na/b: 2"` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | Error `{"code":"DUPLICATE_KEY","line":2,"key":"a/b"}` | |
| | | | Non-strict | `{}` | `{"a/b":2}` | `{"code":"DUPLICATE_KEY","line":2,"key":"a/b"}` |
| An error of both modes takes the place of a recovery (§9.3) | `"\"a/b\": {}\nx: see ${a/b}"` | | Strict | Error `{"code":"INVALID_REFERENCE_SYNTAX","line":2,"column":8,"token":"${"}` | Error `{"code":"INVALID_INTERPOLATION","line":2,"column":8,"token":"${a/b}"}` | |
| | | | Non-strict | `{"a/b":{},"x":"see ${a/b}"}` | Error `{"code":"INVALID_INTERPOLATION","line":2,"column":8,"token":"${a/b}"}` | |
| A quoted value that closes on a later line is the string YAML reads, in non-strict mode (§5.5) | `"intro: 'A sentence that its author\n  wrapped by hand.'\n"` | | Strict | Error `{"code":"INVALID_QUOTE","line":1}` | Error `{"code":"INVALID_QUOTE","line":1}` | |
| | | | Non-strict | `{"intro":"'A sentence that its author"}` | `{"intro":"A sentence that its author wrapped by hand."}` | `{"code":"INVALID_QUOTE","line":1}` |
| Its escapes are those of §3.1, and one that §3.1 refuses keeps its spelling (§5.5 step 7) | `"k: \"one\n  \\e two\"\n"` | | Strict | Error `{"code":"INVALID_QUOTE","line":1}` | Error `{"code":"INVALID_QUOTE","line":1}` | |
| | | | Non-strict | `{"k":"\"one"}` | `{"k":"one \\e two"}` | `{"code":"INVALID_QUOTE","line":1}`, `{"code":"INVALID_ESCAPE","line":2}` |
| The multiline string decodes its escapes (§5.5) | `"x: 1\nk: \"a \\u0024{x}\n  b\"\n"` | | Strict | Error `{"code":"INVALID_QUOTE","line":2}` | Error `{"code":"INVALID_QUOTE","line":2}` | |
| | | | Non-strict | `{"x":1,"k":"\"a \\u0024{x}"}` | `{"x":1,"k":"a ${x} b"}` | `{"code":"INVALID_QUOTE","line":2}` |

<!-- /examples -->

### 12.5 Changes in 2.4

References now interpolates quoted string values in block and flow collections, including a quoted value that
non-strict mode reads over several lines. A complete reference in quotes produces text under §9.3, which also
brings its lookup, conversion and resource errors to quoted values. A malformed opener in quotes receives the
usual syntax diagnostic. Core continues to decode quotes without evaluating references.

Non-strict mode reads two further forms of YAML (§11), each with an `UNSUPPORTED_YAML` warning. A value spelled
as a `yaml-shared-scalar` has the value that YAML gives it, in a block entry, a sequence item, a flow collection and
an implicit pair, where its number is in Lima's range (§6 step 6.6). Lima 2.3 warned with the same code and returned
the spelling. Every other `yaml-core-scalar` still returns its spelling, as `007` does, and so does a spelling of the
shared production outside that range, as `0x20000000000000` does. A number has no bound on its spelling, so a
spelling of the shared production that is longer than the string bound of §7 and names a number in that range, as
zeros before the digits of a hexadecimal number make one, is now that number, where Lima 2.3 reported
`RESOURCE_LIMIT` for the string. Outside the range the spelling is a string and keeps that bound. A plain key
candidate is the key of its spelling in a block entry, an object item, a flow mapping and an implicit pair (§3
step 4). Lima 2.3 warned `UNRECOGNIZED_LINE` or `INVALID_FLOW_SYNTAX`, skipped the block line or the flow member and
kept the sequence item or the pair as a string. Such a key counts among the top-level entries, is measured against
the key length (§7), and its second occurrence in a mapping is a `DUPLICATE_KEY` (§3 step 3). The test of a plain
key candidate promises that it admits no key which a YAML processor reads as anything other than the string of its
spelling. It does not admit every key that the processors read as that string. A candidate that fails the test
stays malformed, as `<<`, `@type`, `-1`, `_1.5` and `-0x` do, and as a key does whose colon stands more than 1024
characters beyond its start.

Where a line or a member is now read, what follows from reading it changes too. Its value is read, so an error
that both modes throw, such as a forbidden flow child, takes the place of a recovery. An entry decides the kind of
an undecided block (§5.1 step 5): under `p:` the lines `a.b: 1` and `- item` are a mapping whose item is skipped,
where Lima 2.3 skipped the entry and read the sequence. Each physical line is recognised by itself: after a quoted
key that does not close on its line, a later line such as `c": 1` holds the plain key candidate `c"`.

The two forms leave strict mode with the calls it accepted, their values, and the calls it refused. Its changes in
this edition are those of the quoted references above. For a refused call with a plain key candidate the code
changes, as §11 allows: strict mode reports `UNSUPPORTED_YAML`, the code of every unquoted key that requires quotes
(§3 step 3), where Lima 2.3 reported `UNRECOGNIZED_LINE` for a block line or a sequence item and
`INVALID_FLOW_SYNTAX` for a flow mapping member. An implicit pair still reports its implicit mapping first, with
`INVALID_FLOW_SYNTAX`. A document whose top-level entries exceed the limit only with such a key reports
`RESOURCE_LIMIT` in both modes, before any diagnostic of a line (§2 step 4).

<!-- examples -->

| Changed reading and rule | Document (JSON string) | Options | Strictness | Lima 2.3 | Lima 2.4 | Lima 2.4 warnings |
| --- | --- | --- | --- | --- | --- | --- |
| A quoted sentence interpolates (§9.1) | `"n: 2\nx: 'item ${n}'"` | | | `{"n":2,"x":"item ${n}"}` | `{"n":2,"x":"item 2"}` | |
| A quoted flow item interpolates an array (§9.3) | `"tags: [a, b]\nx: [\"${tags}\"]"` | | | `{"tags":["a","b"],"x":["${tags}"]}` | `{"tags":["a","b"],"x":["a, b"]}` | |
| A reference on a later physical line interpolates (§5.5) | `"n: 2\nx: \"item\n  ${n}\""` | | Strict | Error `{"code":"INVALID_QUOTE","line":2}` | Error `{"code":"INVALID_QUOTE","line":2}` | |
| | | | Non-strict | `{"n":2,"x":"item ${n}"}` | `{"n":2,"x":"item 2"}` | `{"code":"INVALID_QUOTE","line":2}` |
| Two source dollars contribute one (§9.1) | `"x: \"$$\""` | | | `{"x":"$$"}` | `{"x":"$"}` | |
| A reference filling a quoted string interpolates the number (§9.1) | `"source: 42\nvalue: \"${source}\"\n"` | | | `{"source":42,"value":"${source}"}` | `{"source":42,"value":"42"}` | |
| A quoted reference to a mapping raises an interpolation error (§9.3) | `"record: {}\nx: \"${record}\""` | | | `{"record":{},"x":"${record}"}` | Error `{"code":"INVALID_INTERPOLATION","line":2,"column":5,"token":"${record}"}` | |
| Only a source dollar starts a reference (§9.1) | `"a: 2\nx: \"\\u0024{a} ${a}\""` | | | `{"a":2,"x":"${a} ${a}"}` | `{"a":2,"x":"${a} 2"}` | |
| An escape cannot complete an opener (§9.1) | `"x: \"${a\\x7d\""` | | Strict | `{"x":"${a}"}` | Error `{"code":"INVALID_REFERENCE_SYNTAX","line":1,"column":5,"token":"${"}` | |
| | | | Non-strict | `{"x":"${a}"}` | `{"x":"${a}"}` | `{"code":"INVALID_REFERENCE_SYNTAX","line":1,"column":5,"token":"${"}` |
| An unresolved quoted reference warns or fails lookup (§9.2) | `"x: \"${missing}\""` | | Strict | `{"x":"${missing}"}` | Error `{"code":"UNRESOLVED_REFERENCE","line":1,"column":5,"token":"${missing}"}` | |
| | | | Non-strict | `{"x":"${missing}"}` | `{"x":"${missing}"}` | `{"code":"UNRESOLVED_REFERENCE","line":1,"column":5,"token":"${missing}"}` |
| Quoted interpolation obeys the string bound (§9.4) | `"x: '!$(p)'"` | `{partials: {p: "a".repeat(16384)}}` | | `{"x":"!$(p)"}` | Error `{"code":"RESOURCE_LIMIT","line":1,"column":6,"token":"$(p)"}` | |
| A malformed opener in quotes warns or fails (§9.1) | `"x: \"${\""` | | Strict | `{"x":"${"}` | Error `{"code":"INVALID_REFERENCE_SYNTAX","line":1,"column":5,"token":"${"}` | |
| | | | Non-strict | `{"x":"${"}` | `{"x":"${"}` | `{"code":"INVALID_REFERENCE_SYNTAX","line":1,"column":5,"token":"${"}` |
| A capitalised boolean is the boolean, in non-strict mode (§6) | `"draft: True\nlive: FALSE"` | | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{"draft":"True","live":"FALSE"}` | `{"draft":true,"live":false}` | `{"code":"UNSUPPORTED_YAML","line":1}`, `{"code":"UNSUPPORTED_YAML","line":2}` |
| A capitalised null is null (§6) | `"x: [Null, NULL]"` | | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{"x":["Null","NULL"]}` | `{"x":[null,null]}` | `{"code":"UNSUPPORTED_YAML","line":1}`, `{"code":"UNSUPPORTED_YAML","line":1}` |
| A number after a plus sign (§6) | `"x: [+3, +1.5]"` | | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{"x":["+3","+1.5"]}` | `{"x":[3,1.5]}` | `{"code":"UNSUPPORTED_YAML","line":1}`, `{"code":"UNSUPPORTED_YAML","line":1}` |
| A number that ends with its point is a float (§6) | `"x: [1., -1.]"` | | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{"x":["1.","-1."]}` | `{"x":[1.0,-1.0]}` | `{"code":"UNSUPPORTED_YAML","line":1}`, `{"code":"UNSUPPORTED_YAML","line":1}` |
| A hexadecimal integer (§6) | `"x: 0x10"` | | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{"x":"0x10"}` | `{"x":16}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| A key that holds a space is the key YAML reads, in non-strict mode (§3) | `"long name: x"` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{}` | `{"long name":"x"}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| A key that starts with a slash (§3) | `"see:\n  /docs/a/: A"` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":2}` | Error `{"code":"UNSUPPORTED_YAML","line":2}` | |
| | | | Non-strict | `{"see":null}` | `{"see":{"/docs/a/":"A"}}` | `{"code":"UNSUPPORTED_YAML","line":2}` |
| Such a key after a dash starts an object item (§5.2) | `"s:\n  - long name: x"` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":2}` | Error `{"code":"UNSUPPORTED_YAML","line":2}` | |
| | | | Non-strict | `{"s":["long name: x"]}` | `{"s":[{"long name":"x"}]}` | `{"code":"UNSUPPORTED_YAML","line":2}` |
| In a flow mapping (§4.2) | `"x: {a b: 1}"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{"x":{}}` | `{"x":{"a b":1}}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| In the key of an implicit pair, which strict mode refuses as before (§4.2) | `"x: [a b: 1]"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | |
| | | | Non-strict | `{"x":["a b: 1"]}` | `{"x":[{"a b":1}]}` | `{"code":"INVALID_FLOW_SYNTAX","line":1}`, `{"code":"UNSUPPORTED_YAML","line":1}` |
| A leading zero stays text, where YAML processors read 7 (§6) | `"x: 007"` | | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{"x":"007"}` | `{"x":"007"}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| The merge key stays malformed (§3) | `"<<: x"` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | |
| | | | Non-strict | `{}` | `{}` | `{"code":"UNRECOGNIZED_LINE","line":1}` |
| A key that YAML refuses stays malformed (§3) | `"@type: x"` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | |
| | | | Non-strict | `{}` | `{}` | `{"code":"UNRECOGNIZED_LINE","line":1}` |
| An error of both modes takes the place of a recovery (§4.2) | `"x: {x.y: [1], b: 2}"` | | Strict | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{"x":{"b":2}}` | Error `{"code":"INVALID_FLOW_SYNTAX","line":1}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| A key that starts with a digit, a sign or a point and passes the test of a plain key candidate (§3) | `"1.2.3: a\n-a1: b\n.v2: c"` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | `{}` | `{"1.2.3":"a","-a1":"b",".v2":"c"}` | `{"code":"UNSUPPORTED_YAML","line":1}`, `{"code":"UNSUPPORTED_YAML","line":2}`, `{"code":"UNSUPPORTED_YAML","line":3}` |
| A key that a YAML processor reads as a number stays malformed (§3) | `"-1: a\n1:30.5: b"` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | |
| | | | Non-strict | `{}` | `{}` | `{"code":"UNRECOGNIZED_LINE","line":1}`, `{"code":"UNRECOGNIZED_LINE","line":2}` |
| An entry with such a key decides the kind of its block (§5.1) | `"p:\n  a.b: 1\n  - item"` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":2}` | Error `{"code":"UNSUPPORTED_YAML","line":2}` | |
| | | | Non-strict | `{"p":["item"]}` | `{"p":{"a.b":1}}` | `{"code":"UNSUPPORTED_YAML","line":2}`, `{"code":"INVALID_INDENTATION","line":3}` |
| A later line of a quoted key that does not close holds a key of its own (§3) | `"\"a\nc\": 1"` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | |
| | | | Non-strict | `{}` | `{"c\"":1}` | `{"code":"UNRECOGNIZED_LINE","line":1}`, `{"code":"UNSUPPORTED_YAML","line":2}` |
| A hexadecimal integer has no bound on its spelling (§6) | `"x: 0x" + "0".repeat(16384) + "1"` | | Strict | Error `{"code":"UNSUPPORTED_YAML","line":1}` | Error `{"code":"UNSUPPORTED_YAML","line":1}` | |
| | | | Non-strict | Error `{"code":"RESOURCE_LIMIT","line":1}` | `{"x":1}` | `{"code":"UNSUPPORTED_YAML","line":1}` |
| Such a key counts among the top-level entries (§2) | `"long name: 1\n" + "k: 1\n".repeat(128)` | | Strict | Error `{"code":"UNRECOGNIZED_LINE","line":1}` | Error `{"code":"RESOURCE_LIMIT","line":1}` | |
| | | | Non-strict | `{"k":1}` | Error `{"code":"RESOURCE_LIMIT","line":1}` | |

<!-- /examples -->

## 13. Canonical Core writing

`stringifyCore(mapping) → text` writes a Core document. The input supplies an order for every mapping and a kind for
every scalar. The same ordered, typed value produces the same UTF-8 bytes in every binding. Strict Core reads the
result to the supplied value without warnings. For a populated root, the YAML baseline of §11 returns the same
value with the same numeric tags and with string keys. Until the language is declared stable (§11), a minor version
may change the canonical bytes of a value, and §12 lists the change.

Writing checks the represented keys and measures each emitted line in UTF-8. Shared values cost one traversal
per occurrence. A native Go map requires sorting the keys that can be visited. Ordered pairs require recording
visited keys to detect repeats. Block indentation and quoting can make the output larger than another Core spelling
of the same value, so the byte limit can refuse a value read successfully from a compact document.

| Binding | Input and conversion to an ordered, typed value |
| --- | --- |
| TypeScript | `stringifyCore(value: Record<string, unknown> \| ReadonlyMap<string, unknown>): string` accepts §8.1 plain objects, dense arrays from any realm by `Array.isArray`, maps and dates from the writer's realm by `instanceof Map` and `instanceof Date`, primitive strings and booleans, `null`, finite numbers and `CoreNumber`. `Number.isSafeInteger` selects integer, including for `-0`. Any other finite `number` supplies float. |
| Python | `stringify_core(value: dict[str, Any], /) -> str` accepts exact built-in `dict`, `list`, `str`, `bool`, `int` and `float`, `None`, timezone-aware `datetime.datetime` and `CoreNumber`. Native integers and floats keep their kind. |
| Rust | `stringify_core(mapping: CoreMapping<'_>) -> Result<String, CoreWriteError>` takes a borrowed native, sorted or ordered mapping as its root. `CoreValue::Mapping` holds a `BTreeMap<String, CoreValue>`, `CoreValue::OrderedMapping` holds ordered pairs, and `CoreValue::Sequence` holds a list of `CoreValue` items. Native `Value` supplies mappings, sequences, null, booleans, Unicode scalar strings, whole-second `Instant` values, `Integer(i64)` and `Float(f64)`. Integers and floats keep their kind. |
| Go | `StringifyCore(mapping any) (string, error)` accepts string-keyed maps, slices of `Pair` (including `OrderedMapping` and other named types with that underlying type), arrays and slices, string, boolean, integer and floating-point kinds, `nil` and `time.Time`. A nil map or slice is an empty collection. Integer and floating-point kinds keep their kind. A `float32` supplies its exact value widened to binary64. |

TypeScript and Python provide one immutable leaf, `CoreNumber(kind, value)`, to carry an explicit number kind,
`"int"` or `"float"`. An ordinary mapping with members `kind` and `value` remains a mapping. The inspected value,
scalar kinds and key order of the TypeScript reader can be used to construct an ordered tree for writing again.

1. Check the call and visit entries in order:
   1. Require one mapping argument. Wrong arity or a non-mapping root raises the binding's ordinary call error (§2).
   2. Count the root entries, including enumerable JavaScript symbol properties. Exceeding the §7 maximum gives `RESOURCE_LIMIT` at the root before visiting any value.
   3. Return the empty string for a root with zero entries. This is the sole exception to the YAML reading guarantee. Strict Core reads an empty mapping and js-yaml reads zero documents. `loadAll` returns an empty list and `load` raises an empty-stream error.
   4. Visit the values depth first.
   5. Use host order for JavaScript and Python mappings. JavaScript plain objects supply own enumerable properties in host enumeration order. JavaScript maps and Python dictionaries supply insertion order.
   6. Visit ordered pairs in their listed order at every mapping level.
   7. Visit Rust `BTreeMap` and native Go map keys in ascending Unicode code-point order.
   8. Visit sequence indices from zero upwards.
   9. Report the first failure found in visit order. At each container or member, follow the order specified by the checks in step 2.
   10. Give a writer error a `code`, a descriptive `message` and a `path` of string keys and integer indices from the root. The root path is empty.
   11. Use `INVALID_VALUE` for unrepresentable data and `RESOURCE_LIMIT` for a §7 bound.
   12. Name the quantity and maximum in each limit message.
   13. Propagate exceptions raised by caller-controlled host operations unchanged.
2. Validate values and charge the output:
   1. Refuse a sequence directly inside a sequence before checking for excess depth.
   2. Refuse a cycle on the active ancestor path before checking for excess depth.
   3. Refuse excess container depth at the container before validating its keys or visiting its children. A top-level container has depth one and §7 sets the maximum.
   4. Visit shared acyclic values anew at every occurrence.
   5. Check for non-string mapping keys and enumerable JavaScript symbol properties on plain objects and arrays before visiting children.
   6. Validate each key before reading its value.
   7. Refuse a repeated key in ordered pairs at its later occurrence with `INVALID_VALUE`.
   8. Report key failures at the containing collection.
   9. Omit inherited and non-enumerable JavaScript object properties.
   10. Refuse represented accessors without invoking them.
   11. Require own data elements at every array index, enumerable or otherwise.
   12. Ignore string properties of arrays outside the indices.
   13. Use the intrinsic entries of a genuine JavaScript map.
   14. Recognize JavaScript arrays, maps and dates using `Array.isArray`, `instanceof Map` and `instanceof Date`, respectively. Arrays can come from any realm. A date or map from another realm without a mapping prototype is an unrepresentable member and gives `INVALID_VALUE`. Write a date or map whose prototype was replaced with `null` or a null-prototype object (including `Object.prototype`) as a mapping of its own enumerable properties when neither `instanceof` test matches.
   15. Require well-formed Unicode scalar text in keys and string values before checking their lengths.
   16. Limit keys and string values to their respective §7 code-point maxima.
   17. Require integers in the range ±9,007,199,254,740,991.
   18. Require finite binary64 floats.
   19. Require valid instants in UTC years 0001–9999.
   20. Require whole-second instants.
   21. Refuse host values outside the binding's representations, including subclasses of `CoreNumber`.
   22. Normalize numeric zero to positive zero of the selected kind.
   23. Honor an explicit numeric kind before native number inference.
   24. Require an explicit `"int"` payload to be exactly integral and in the safe range.
   25. Require an explicit `"float"` payload to supply a finite binary64 value.
   26. Require a Python integer supplied as a `"float"` to convert exactly to finite binary64.
   27. Refuse nonnumeric payloads, including strings and booleans, for either explicit kind.
   28. Report scalar failures at the scalar's path, including an invalid explicit leaf.
   29. Charge each physical line, including its LF, to the output's UTF-8 byte length.
   30. Validate the current key, descriptor and value before emitting their line.
   31. Emit a child block's parent header before visiting its children.
   32. Report `RESOURCE_LIMIT` at the root on the first line taking the total above the §7 byte maximum.
   33. Return text only on success.
3. Lay out collections:
   1. Write each mapping entry at its key offset, starting at zero in the root.
   2. Separate an inline value from its key with `: `.
   3. End a mapping key's line with `:` when its value is a nonempty collection.
   4. Begin a child block two spaces deeper than its key.
   5. Write each sequence element with `- ` at the sequence base.
   6. Put the first key of a nonempty mapping item immediately after the prefix.
   7. Align subsequent keys of that item with the first key.
   8. Write empty child collections inline as `[]` or `{}`. The direct-sequence-element check in 2.1 applies also to `[]`.
4. Spell typed scalars:
   1. Spell null and booleans `null`, `true` and `false`.
   2. Spell an integer in decimal with a minus only for a negative value, with no leading zeros, point or exponent.
   3. Spell a float using the supplied-float conversion of §9.3 on its normalized binary64 value.
   4. Append `.0` to a float spelling containing neither `.` nor `e`.
   5. Spell an instant at UTC midnight as `YYYY-MM-DD`.
   6. Spell any other instant as `YYYY-MM-DDTHH:MM:SSZ` in UTC.
   7. Pad the year to four digits and all other fields to two.
5. Choose a spelling for strings and keys:
   1. Treat these inline characters as requiring escapes: U+0000–001F, U+007F–00A0, U+2028, U+2029, U+FEFF, U+FFFE and U+FFFF. LF may separate literal body lines under step 6.
   2. Start a plain spelling with a §3 `initial` character other than an ASCII digit, or with `$`.
   3. Exclude characters from 5.1 from a plain spelling.
   4. Exclude §1 whitespace at either edge of a plain spelling.
   5. Exclude a colon before a space or at the end of a plain spelling.
   6. Exclude a hash immediately after §1 whitespace from a plain spelling.
   7. Exclude the whole words `y`, `n`, `yes`, `no`, `on`, `off`, `true`, `false` and `null` from a plain spelling in lowercase, initial-capital and uppercase ASCII spellings.
   8. Write a key plain only when it passes 5.2–5.7 and matches the entire §3 `name` production. Otherwise quote it by 5.10–5.14.
   9. Write a string value as a literal when 6.1–6.7 admit it, otherwise plain when it passes 5.2–5.7, otherwise quote it by 5.10–5.14.
   10. Enclose quoted text in double quotes on one physical line.
   11. Spell double quote, backslash, backspace, tab, LF, form feed and CR as `\"`, `\\`, `\b`, `\t`, `\n`, `\f` and `\r` respectively.
   12. Spell each remaining character from 5.1 as `\u` followed by four uppercase hexadecimal digits.
   13. Copy every other scalar literally, including apostrophes, slash, dollars and supplementary characters.
   14. Preserve code points without normalization.
6. Lay out literal bodies:
   1. Admit a literal only for a mapping value containing LF.
   2. Set aside exactly one final LF if present, then split the remainder at LF.
   3. Require a nonempty last line.
   4. Require the first nonempty line to start with a character other than space.
   5. Exclude escaped characters from literal body lines, using the set in 5.1.
   6. Exclude lines ending in space from literal bodies.
   7. Exclude lines starting with `^^` from literal bodies.
   8. Use the clip header `|` when 6.2 set aside a final LF.
   9. Use the strip header `|-` when 6.2 set aside no final LF.
   10. Put one space between the key's colon and the header.
   11. Indent each nonempty body line two spaces deeper than its key, including the first key after a dash.
   12. Write an empty body line as LF alone.
   13. Preserve the contents after indentation.
7. Finish the document:
   1. Return the physical lines in order.
   2. Terminate each physical line with one LF.
   3. Omit BOM, fences, document markers, comments and wrapping.
