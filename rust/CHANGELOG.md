# Changelog

All notable changes to `lima` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
The crate's major version follows the Lima language's major version. The
releases through 0.9.0 counted on their own. The last of them implemented
[Lima Core
1.3](https://github.com/limaformat/lima/blob/main/docs/lima-core-1.0-spec.md)
and [Lima References
2.1](https://github.com/limaformat/lima/blob/main/docs/lima-references-2.0-spec.md).

## [Unreleased]

- Lima 2.4 interpolates source references in quoted values as text. `$$` gives a literal dollar and a dollar
  decoded from an escape stays literal. A reference in quotes now reports what a reference inside unquoted
  text reports, where Lima 2.3 read it as text: an unresolved or malformed one is an error in strict mode and a
  warning that keeps its text in non-strict mode, and a mapping inserted into text is `INVALID_INTERPOLATION` in both
  modes. Under `record: {}`, `"${record}"` is that error, as `got ${record}` is, while `${record}` alone copies the
  mapping.
- In non-strict mode, Lima 2.4 reads two more YAML forms, each with an `UNSUPPORTED_YAML` warning. A scalar of the
  production `yaml-shared-scalar` (§6), which YAML 1.1 and the YAML 1.2 core schema read alike, has YAML's value
  where its number is in Lima's range: `True` and `FALSE` are booleans, `Null` is null, and `+3`, `+1.5`, `1.` and
  `0x10` are the numbers 3, 1.5, 1.0 and 16. Outside that range the spelling stays a string, as `0x20000000000000`
  does. The production names its spellings by their form, so `007` and `+1.5e+3`, which those readers read alike
  too, stay strings, as `0o17`, `+.5` and `.inf` do. A number has no bound on its spelling, so `0x` with enough
  zeros before its digits to pass the string bound is that number, where 2.3 reported `RESOURCE_LIMIT`.
- The second form is a plain key candidate (§3 step 4): an unquoted key that is no `name` and that YAML reads as a
  plain scalar, such as `long name`, `seo.title`, `/docs/a/` or `-a1`. It is the key of that spelling in a block
  entry, a sequence item, a flow mapping and a pair. A candidate that starts as a number or a date does stays
  malformed: with its underscores and commas removed, one whose first character after any signs is a digit or a
  point, such as `-1`, `1_0.5`, `2000-1-2 2:3:4 Z` or `+-5`. YAML 1.1, the YAML 1.2 core schema and the YAML readers
  of the common front matter tools start every number and date so. The test looks no further, so `2 words`, `1.2.3`
  and `.v2` stay malformed too, although YAML reads them as strings. So does a candidate with a tab, a control
  character, U+0085, U+2028 or U+2029, one whose colon stands more than 1024 characters beyond its start, and one at
  the start of a line that starts with `---`. A `name` such as `1_000` and a typed key such as `0x10` are read as in
  2.3. `- Step one: Preheat` is now the mapping that YAML reads, where 2.3 kept the
  item as a string, and a nested collection under such a key in a flow mapping is the error it is under any other
  key. Such a key is measured against the key length, so one of more than 128 code points reports
  `RESOURCE_LIMIT`, and its second occurrence in a mapping is a `DUPLICATE_KEY` that keeps the later value. An entry
  with such a key decides the kind of an undecided block: under `p:` the lines `a.b: 1` and `- item` are a mapping
  whose item is skipped, where 2.3 skipped the entry and read the sequence. A quoted key that its line leaves open
  can now be followed by such a key: of the lines `"a` and `c": 1`, the second gives the key `c"` with the value 1,
  where 2.3 read no entry.
- These two forms change no document that strict mode accepts or refuses. Strict mode reports such a key as
  `UNSUPPORTED_YAML`, where 2.3 reported `UNRECOGNIZED_LINE` in a block and `INVALID_FLOW_SYNTAX` in a flow mapping,
  and the message says to quote the key. An implicit pair with such a key, `[a b: 1]`, is still reported as the
  pair, with `INVALID_FLOW_SYNTAX`. A document whose top-level entries pass the limit only with such a key now
  reports `RESOURCE_LIMIT`.
- The hint of a dotted key offers the nested form only where strict mode reads each part as a key: `a.01` has the
  hint to quote the key alone, and so has a key with a part beyond the key length.
- In non-strict mode, a quoted value over several lines has the hint to use a literal block where the value fits, or one
  line with `\n` in double quotes. A plain key in a sequence item, as in `- Step one: Preheat`, has the hint to quote
  the key for a mapping or the whole item for a string.
- Repeated interpolation of an array reuses its shape check and rendered text, including through aliases.
- `Value::from` accepts an `Arc<str>` and reuses its allocation.

## [2.5.0] — 2026-12-18

### Changed

- The crate implements Lima 2.3, which admits `/` after the first character of an unquoted key and of every
  reference name: `Autor/in: x` reads as YAML reads it, and `${Autor/in}` reaches it. `/a: 1` stays refused. Every
  document that Lima 2.2 read without a diagnostic keeps its value.
- `stringify_core` writes a key containing `/` without quotes, as YAML reads it: `Autor/in: x`, where 2.2 wrote `"Autor/in": x`. A key
  starting with `/` stays quoted.
- Lima 2 is not yet declared stable, and the specification no longer freezes values within 2.x (§11). Until it is
  declared stable, a minor version may change the value of a document, and §12 lists every such change with an
  example. No value that strict mode accepts changes in Lima 2.3.
- An unquoted key starting with a character that a key admits only after its first, such as `-a` or `·a`, has a hint
  to quote the key, naming that character. `/a` is such a key now, and its hint says `Quote a key starting with "/"`
  instead of `Quote a key containing "/"`.
- The crate's description and its README open with the claim "YAML front matter, without surprises."
- In non-strict mode the crate reads a quoted value of a mapping entry or of a sequence item that closes on a later
  line, with the extent and the line folding of YAML 1.2.2, and warns `INVALID_QUOTE` once at its opening line
  (§5.5). Before, the opening line was a string with its quote and the lines after it were skipped. Strict mode
  refuses the value as before. The value holds no active reference, its escapes are Lima's and decide no extent, and
  the string bound applies to it as a whole. A quote in a flow collection, a quoted key and a value that YAML rejects
  are read as before.

## [2.3.0] — 2026-12-17

### Added

- The crate implements Lima 2.2, which adds canonical Core writing. Reading is unchanged.
- `stringify_core` takes a `CoreMapping` and writes canonical Core. `CoreValue` accepts native values
  and ordered pairs at any mapping level. Native maps write in ascending Unicode code-point order.

## [2.2.1] — 2026-12-15

- A malformed unquoted key such as `Autor/in` or `Autor+in` has a hint to
  quote the key, naming the first character outside the key grammar.
- A reference that copies a supplied partial's string shares the caller's
  `Arc<str>` allocation.

## [2.2.0] — 2026-12-14

### Added

- `split_front_matter(input)` splits a Markdown file at its front matter
  fences, as the companion specification says. [Front matter
  fences](https://github.com/limaformat/lima/blob/main/docs/front-matter-fences.md)
  It returns a `FrontMatterSplit` that borrows the input: `None` when the
  first line is no fence, `Present` with the document, the body and their
  offsets in UTF-8 bytes, or `Malformed` with a `FrontMatterFinding` whose
  `id` is `frontmatter/unclosed` when no fence closes. The document keeps the
  line break before the closing fence, and a byte order mark before the
  opening fence is passed over.

## [2.1.0] — 2026-12-09

The crate now implements [Lima
2.1](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md), one
specification for Core and References, and no longer Core 1.3 and References
2.1. It is rewritten as a port of the TypeScript reference, module by module,
and checked by the Lima 2.1 conformance corpus and by a differential run
against the reference. Documents read as Lima 2.1 reads them; the
specification lists where that differs from the earlier versions. The API
changed from 0.9.0 as follows.

### Added

- `parse` and `parse_core` take text or bytes, anything that is
  `AsRef<[u8]>`. Bytes are read as strict UTF-8, and bytes that are not are an
  `INVALID_DOCUMENT` error at their physical line.
- The diagnostic code `LimaDiagnosticCode::InvalidReferenceSyntax`
  (`INVALID_REFERENCE_SYNTAX`).
- `LimaDiagnosticCode::as_str` gives a code as the specification spells it,
  and the code implements `Display` and `Hash`.
- `Value::get`, `Value::as_mapping`, `Value::as_sequence` and
  `Value::as_str`.
- `From<&str>` and `From<String>` for `Value` build a string.
- `LICENSE-UNICODE`, the Unicode License v3, is part of the crate: the tables
  of the key grammar are generated from the Unicode Character Database.
- `Instant` implements `Display`, in Lima's spelling, and `Hash`.
- `LimaError` implements `PartialEq`, and `LimaError::into_diagnostic` gives
  its diagnostic by value.
- `WarningCallback` names the type of `on_warning`.

### Changed

- `LimaValue` is `Value`. Its variants are `Mapping`, `Sequence` (was
  `Array`), `String`, `Integer` (was `Int`), `Float`, `Boolean` (was `Bool`),
  `Null` and `Instant`.
- `Value::String` holds an `Arc<str>`. It held a `String`. A clone shares the
  text, and in a result a string and every copy that a reference made of it
  are one allocation: a document that copies a long text many times no
  longer takes memory for each copy.
- A mapping is `Mapping`, a `BTreeMap<String, Value>`. It was a
  `Vec<(String, LimaValue)>` in the order of the document; its members are
  now in the order of their keys.
- `strict` defaults to `true` in `CoreOptions::default()` and
  `ParseOptions::default()`, as the specification's default is. It was
  `false`.
- The partials are part of the mode: `ParseMode::References { partials }`
  borrows an `Option<&Mapping>`, and `ParseMode::Core` has none.
  `ParseOptions::partials` owned an `Option<Vec<(String, LimaValue)>>` and is
  removed. `ParseMode` has a lifetime and is no longer `Eq`; its default is
  the references mode without partials.
- `ParseMode::Core` together with partials, a call error of the
  specification, no longer compiles. It returned an `INVALID_PARTIAL` error.
- `CoreOptions` and `ParseOptions` have a lifetime, so that `on_warning` may
  borrow from its caller.
- A warning is a `Diagnostic` with every field of an error: `code`,
  `message`, `line`, `column`, `token`, `key`, `partial` and `path`. It had a
  message and a line. Every recovery of a non-strict call warns, not only a
  duplicate key.
- `LimaError` holds one `Diagnostic` and dereferences to it, so `error.code`
  and the other fields read as before. It is no longer built from its
  fields. `line` and `column` are `Option<usize>` (were `Option<u32>`), and
  `token`, `partial` and `path` are `Option<String>` (were
  `Option<Box<str>>`). `LimaError::diagnostic` is now the method that
  returns the diagnostic.
- `LimaDiagnosticCode` and `Diagnostic` are `#[non_exhaustive]`.
- A message no longer starts with `Lima: `. It names its subject and, where
  the specification has one, a hint.
- `serde_json`, a dev-dependency, is built with its `float_roundtrip`
  feature, which the conformance runner's protocol requires.

### Removed

- The readers of Core 1.3 and References 2.1, the private reader of
  References 1.0, and their tests.
- The public modules `block`, `core`, `errors`, `flow`, `normalize`,
  `references2`, `scalars` and `value`. The crate's API is what its root
  exports.
- `parse_core_with_positions`, the positioned values and the builders.
- `ReferencesOptions` (write `ParseOptions`), `From<bool>` for
  `CoreOptions`, `LimaValue::depth`, `Instant::to_iso_string` (use
  `to_string`), `LimaError::new` and the constructor
  `LimaError::diagnostic`.
- `benches/vs_yaml.rs` and its dev-dependency `yaml-rust2`.
- `examples/differential.rs`. `examples/probe.rs` speaks the conformance
  runner's protocol in its place.

`parse_references` stays as the deprecated alias of `parse` that it was.

## [0.9.0] — 2026-11-16

Lima Core 1.3: Lima reads five forms as YAML front matter writes
them, and strict mode names what to write for the YAML forms it does not
read (Core §10.2, Appendix E).

### Added

- The diagnostic code `LimaDiagnosticCode::UnsupportedYaml` (`UNSUPPORTED_YAML`).

### Changed

- A `#` begins a comment only at the start of a value or after whitespace
  (Core §4), in flow sequences and flow mappings too, decided once over the
  whole value: `https://example.org/x#top` and `C#` keep their `#`, and
  `[a,#x]` is `["a", "#x"]`. `\#` still yields `#`. A References token after
  such a `#` is active, and `${a}#x` is an interpolation.
- An entry whose value is only a comment, `key: # note`, is a bare key: the
  deeper lines after it are its block, at every level. `- # note` stays a
  `null` item, and `key: null` and `key: ''` have an inline value.
- A tab after the colon separates key and value as a space does, at the top
  level, in blocks, in sequence items and in flow mappings.
- A flow mapping finds its separator before the item is trimmed:
  `{k: }` is `{k: null}`; `{k:}` has no separator.
- Strict mode throws `UNSUPPORTED_YAML` for an unquoted value that starts
  with `&`, `*` or `!`, and for a YAML block scalar header other than `|`
  (`>`, `|-`, `>2`, …) at the header's own line, lines after it or not.
  Non-strict mode reads both as strings, as before.
- Error messages for YAML forms name the Lima form: quote the value, `|` and
  `^^`, `'It\'s'`, no merge keys or directives, a quoted key with spaces,
  nesting for `seo.title`, `|` for a value of several lines, a block
  sequence for a flow sequence that does not close.

### Fixed

- `{k: }` was the string `{k: }`, and an error in strict mode (Core §7.5).
- A flow value with a `#` after text took every `#` for `\#` in the position
  map of its References tokens.
- A value is trimmed after comment removal also when no comment is removed
  (Core §4): `x\#y` or `'#x'` followed by a tab kept the tab, and `'#x'`
  followed by a tab was no quoted value.
- In a sequence item, a single-quoted key that ends in `\` kept the comment
  of its value: `- 'a\': x # c` read `x # c`, and `- 'a\': # c` was no bare
  key. The key is read by the key rules first, which know no escape in
  single quotes (Core §5.2).

## [0.8.1] — 2026-11-06

No changes in this implementation; the release changes the JavaScript package only.

## [0.8.0] — 2026-11-05

No changes in this implementation; `outline()` is JavaScript-only.

## [0.7.1] — 2026-10-31

### Security

- A few KB of references could copy millions of nodes before the limit on the result stopped them, and interpolation
  kept growing a value past its limit. Resolution now counts what it copies and stops (References §4.1), with the
  error of an oversized result.

### Fixed

- Panics on short input: a last line of whitespace after a mapping in a sequence item, and a flow value in such a
  mapping with spaces or non-ASCII whitespace before it.
- A value or sequence item followed by whitespace other than spaces kept it at the top level (Core §4).
- `.0` and `-.0` are zero, not an underflow.

## [0.7.0] — 2026-10-30

Lima Core 1.2 and References 2.1: an unquoted key may be written in any
script. It starts with a letter or number of Unicode 18.0 or `_`, and after
its first character also holds marks, `*` and `·`, so keys can be written
in any language and gendered (`größe`, `題名`, `autor*in`, `autor·in`);
references reach every such key. Core 1.2 also states in one table what
each kind of line does where it stands (§7.1), without changing an outcome.

### Added

- Unquoted keys and reference names take Unicode letters, marks and numbers
  (Unicode 18.0, fixed by the specification) and `*` and `·` after their
  first character. The categories come from a generated table, not the
  host's Unicode support, and no dependency; ASCII keys are read as fast as
  before.
- Hints: whitespace other than spaces before a key, a FULLWIDTH COLON
  (U+FF1A) in place of `: `, and the key-grammar hint for a key such as
  `x y: 2` at every level.

### Changed

- A line whose key Core 1.1 rejected for its characters, and Core 1.2
  admits, is an entry now; non-strict mode skipped it, strict mode threw.

## [0.6.0] — 2026-10-28

Lima Core 1.1: strict mode rejects a content line that belongs to no
structure, which Core 1.0 skipped in both modes. Core 1.1 also settles
cases Core 1.0 left open, where the three implementations differed; some
non-strict results change with them (below).

### Changed

- Strict mode throws `INVALID_INDENTATION` for a line indented after a
  top-level key with an inline value — the lines after a YAML `>`, `|-` or
  `|+`, a key indented by a tab, freetext after a value — as it already did
  one level down; the message names the YAML marker and what Lima writes
  instead.
- Strict mode throws the new `UNRECOGNIZED_LINE` for an unindented line that
  matches no key pattern: a key without its `: `, a dotted or otherwise
  invalid key, a YAML `---` / `...` marker, a quoted key broken by a newline.
- A line of a block mapping whose key the key grammar rejects (`a.b: value`,
  `bad key: value`), skipped in strict mode until now, throws `UNRECOGNIZED_LINE`
  too; an indented line below a block mapping's base indentation, or after a
  `|` scalar a column-0 comment ended, throws `INVALID_INDENTATION`.
- `LimaDiagnosticCode` gains `UnrecognizedLine`; a `match` over it needs the new
  arm.
- A bare key's sequence may start at the key's own column, as YAML writes
  it (`tags:` / `- a` / `- b`), at any level (Core 1.1 §7.2). At the top
  level this was read so by accident; one level down the sequence and the
  keys after it were lost.
- An item whose value is a flow sequence (`- [a, b]`, `- []`) is a nested
  sequence (Core 1.1 §7.2): `null` in non-strict mode, `INVALID_FLOW_SYNTAX`
  in strict mode.
- Indentation is spaces only (Core 1.1 §7.1): a line whose spaces are followed
  by other whitespace, such as U+00A0, before its content is unrecognised —
  skipped in non-strict mode, an error in strict mode. Whitespace is defined
  once (§1), as the set every check already used.
  Rust read such a line at column 0 as part of the block before it.
- An object item's later keys stand at its first key's column (§7.2): a line
  of the item deeper than that is skipped in non-strict mode, and one less
  indented ends the item; strict mode throws `INVALID_INDENTATION` for
  either. Any deeper line was taken as a key of the item.

### Fixed

- A `|` scalar as an object item's first key measured its body from the dash
  plus two columns, so after wider whitespace (`-   a: |`) it took the item's
  next key as text; it measures from the key's column (§6.1.5, §7.2).
- In strict mode, a line deeper than a nested `|` scalar's key, after a line
  of other whitespace that ended the scalar, was dropped without an error; it
  throws `INVALID_INDENTATION`.
- A `|` with no content lines (`a: |` at the end of a block, or of the
  input) was the string `"|"`; it is `""` (Core 1.1 §6.1.5).
- A block of mapping entries with a sequence item in it, or the reverse, was
  an empty sequence in non-strict mode, all its entries lost; the first kind
  wins and a line of the other kind is skipped (Core 1.1 §7.1).
- An item value that begins with `[` but is no flow sequence (`- [x] done`),
  or with `{` and does not close (`- {a: 1`), throws `INVALID_FLOW_SYNTAX`
  in strict mode, as an inline value does.
- `key: | # c` below the top level, in a block mapping or an object item,
  was a block scalar; it is the string `"|"`, as at the top level — the
  marker stands alone (§6.1.5).

The shared conformance corpus is at 336 Core cases: the 218 Core 1.0 cases
without the 8 that Core 1.1 supersedes, plus 126 Core 1.1 cases
(`corpus/core-1.1/`).

## [0.5.1] — 2026-10-28

Core errata `1.0.10`: aligned top-level values are trimmed, as Core 1.0
always required.

### Fixed

- A top-level inline value kept every space after `: ` but the first:
  `title:   Hello` read `'  Hello'`, and `n:    42` the string `'   42'`
  instead of the integer 42 — against §4 step 3 and the §4 and §5.1
  examples. Nested keys were not affected. The top-level entry now skips the
  whitespace after the separator before reading the value, as the block
  mapping does; the References 2.0 columns it reports were already physical
  and are unchanged.

The shared conformance corpus grows to 218 Core cases (7 new, `since:
"1.0.10"`); TypeScript, Rust, and Go pass all of them.

## [0.5.0] — 2026-09-09

Scope cleanup, matching `@limaformat/lima` 0.5.0 and the Go module. The
frozen **References 1.0** resolver is confined to test builds and no longer
part of the published crate — it was never a public API and only served the
frozen 1.0 conformance corpus. The 1.0 specification and its 101-case
corpus stay in the repository as a frozen regression target.

No changes to Core 1.0 or References 2.0 syntax, semantics, or public API.
The crate version advances to `0.5.0` in step with the TypeScript package
and Go module.

### Changed

- Documentation de-emphasises References 1.0 throughout: a briefly-published,
  immediately-superseded early version, not a current target.

## [0.4.0] — 2026-09-08

First independent whole-repo review of Lima, then a second review of the
consolidated result. Nine rounds of Core 1.0 errata (`1.0.1`–`1.0.9`) and
a cross-implementation rework of References 2.0 error positions, all
fixing behaviour the specifications already required. The crate version
advances to `0.4.0` to align with the TypeScript package and Go module.
The Lima Core 1.0 and References 2.0 specification texts gain only
non-normative clarifications (§5, §5.2, §6.1.3, error-api); no rule
changed.

The shared conformance corpus grows to 211 Core and 136 References 2.0
cases (from 149 / 119). The frozen 1.0.0 baseline of 149 Core cases is
byte-identical; every added case carries a `since` revision marker.

### Changed

- An unquoted key must now match the Core §5.1 grammar
  (`[A-Za-z0-9_][A-Za-z0-9_:-]*`) in every mapping context — top level,
  nested, and flow. Keys such as `a.b`, `($x)`, `${x}`, or a key with a
  leading non-ASCII space are no longer recognised; the line or item is
  skipped in both modes. (errata 1.0.5)
- `parse_core` computes a value's source column only on the positioned
  path, restoring its hot path.

### Fixed

- `|` literal block scalars: recognised under a nested key, not only at the
  top level; the scalar ends at the first line indented to the key's column
  or less; indentation trimming removes exactly the smallest common indent.
  (errata 1.0.1)
- Quoted-string lexing is escape-aware in every value position: `"a\""` and
  `'a\''` are unterminated in flow and block contexts; `"a: b": v` parses
  as a single key; an unquoted key with interior whitespace makes its line
  or item unrecognised in nested and flow mappings. (errata 1.0.2)
- A comment line between a bare key and its nested block no longer drops
  the block. (errata 1.0.3)
- A block-sequence item's first bare key now aligns following sibling keys
  at the key's own column, not the dash column. (errata 1.0.6)
- U+2028 / U+2029 are ordinary quoted-key characters (Core §15.6 excludes
  only U+000A); Rust already accepted them, TypeScript now does too.
  (errata 1.0.9)
- `\#` is collapsed to `#` only in unquoted values (Core §6.1.4). Inside
  `"..."` it is now an unknown escape (non-strict keeps the backslash,
  strict throws `INVALID_ESCAPE`); inside `'...'` a literal backslash.
  (errata 1.0.9)
- The whitespace between a value and a trailing `#` comment is stripped
  with the project whitespace set (`is_trim_whitespace`), not Rust's
  `str::trim_end` (`char::is_whitespace`) — so a U+FEFF before a comment
  is now trimmed and a U+0085 is now kept as content, matching TypeScript
  and Go. (errata 1.0.9)
- References 2.0 error positions: `line` and `column` are the physical
  position in the original source text, counted in Unicode code points and
  identical across the TypeScript, Rust, and Go implementations.
  Leading-tab expansion and `\#` escapes no longer shift a later token's
  reported column — including inside a flow `[...]` / `{...}`. A
  block-sequence continuation-key value's raw anchor now uses the project
  whitespace boundary, not Rust's, matching the other implementations.
- References 2.0 diagnostic ordering: an unresolved-reference or structural
  error is attributed to the earliest participating source token, including
  across flow-collection elements on one line and across a second
  pure-reference copy.

### Performance

- `parse_core` carries a ~10–20% regression from the §5.1 per-key
  validation and the physical-position token scan, accepted as the cost of
  spec conformance. Realistic frontmatter still parses several times faster
  than `yaml-rust2`.

## [0.3.0] — 2026-08-14

### Added

- Full Lima References 2.0 support: dotted document and partial paths,
  transitive three-edge resolution, cycle handling, structural copies,
  canonical interpolation, ordered diagnostics, and final resource checks.
- Primary `parse(input, ParseOptions)` entry point and `ParseMode`.
- Options-based Core parsing with duplicate-key warning callbacks.
- Structured reference diagnostic fields and References 2.0 benchmarks.

### Changed

- `parse_references` is now a deprecated alias for `parse` and has References
  2.0 semantics. References 1.0 tokens are literal text.
- `parse_core` accepts `CoreOptions`; `bool` remains supported through a
  compatibility conversion.
- Warning collection and duplicate-key lookup are bypassed entirely when no
  callback is supplied, preserving the Core hot path.
- The crate version advances to 0.3.0 to align with the TypeScript 0.3.x
  release line.
- The conformance test pins and executes all 369 shared cases: 149 Core,
  101 References 1.0, and 119 References 2.0.

## [0.1.1] — 2026-08-06

Initial release. (0.1.0 was reserved on crates.io as a placeholder with no
working implementation; this is the first version with real content.)

### Added

- `parse_core(input, strict)` — Lima Core 1.0 only, no reference
  resolution.
- `parse_references(input, options)` — Core plus the References 1.0
  extension (`($key)` document references, `(%key)` external partials).
- Zero runtime dependencies.
- Verified against the shared, implementation-independent conformance
  corpus (250 cases as of this release; count pinned by `tests/corpus.rs`)
  — see [`docs/guide.md`](https://github.com/limaformat/lima/blob/main/docs/guide.md)
  and
  [`docs/corpus-design/`](https://github.com/limaformat/lima/tree/main/docs/corpus-design).
