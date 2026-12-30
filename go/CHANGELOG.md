# Changelog

All notable changes to `github.com/limaformat/lima/go/v2` are documented in
this file, and those to `github.com/limaformat/lima/go`, the module's path
through 0.9.0.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
The module's major version follows the Lima language's major version. The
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

## [2.5.0] — 2026-12-18

### Changed

- The module implements Lima 2.3, which admits `/` after the first character of an unquoted key and of every
  reference name: `Autor/in: x` reads as YAML reads it, and `${Autor/in}` reaches it. `/a: 1` stays refused. Every
  document that Lima 2.2 read without a diagnostic keeps its value.
- `StringifyCore` writes a key containing `/` without quotes, as YAML reads it: `Autor/in: x`, where 2.2 wrote `"Autor/in": x`. A key
  starting with `/` stays quoted.
- Lima 2 is not yet declared stable, and the specification no longer freezes values within 2.x (§11). Until it is
  declared stable, a minor version may change the value of a document, and §12 lists every such change with an
  example. No value that strict mode accepts changes in Lima 2.3.
- An unquoted key starting with a character that a key admits only after its first, such as `-a` or `·a`, has a hint
  to quote the key, naming that character. `/a` is such a key now, and its hint says `Quote a key starting with "/"`
  instead of `Quote a key containing "/"`.
- The README opens with the claim "YAML front matter, without surprises."
- In non-strict mode the module reads a quoted value of a mapping entry or of a sequence item that closes on a later
  line, with the extent and the line folding of YAML 1.2.2, and warns `INVALID_QUOTE` once at its opening line
  (§5.5). Before, the opening line was a string with its quote and the lines after it were skipped. Strict mode
  refuses the value as before. The value holds no active reference, its escapes are Lima's and decide no extent, and
  the string bound applies to it as a whole. A quote in a flow collection, a quoted key and a value that YAML rejects
  are read as before.

## [2.3.0] — 2026-12-17

### Added

- The module implements Lima 2.2, which adds canonical Core writing. Reading is unchanged.
- `StringifyCore` writes canonical Core. `OrderedMapping` keeps the supplied order, and native maps write
  in ascending Unicode code-point order. Floats keep their kind, and `float32` widens exactly to binary64.

## [2.2.1] — 2026-12-15

- A malformed unquoted key such as `Autor/in` or `Autor+in` has a hint to
  quote the key, naming the first character outside the key grammar.

## [2.2.0] — 2026-12-14

### Added

- `SplitFrontMatter(input)` splits a Markdown file at its front matter fences,
  as the companion specification [Front matter
  fences](https://github.com/limaformat/lima/blob/main/docs/front-matter-fences.md)
  says and as the TypeScript package's `splitFrontMatter` does. Its
  `FrontMatterSplit` is of the kind `FrontMatterNone` when the first line is
  no fence, `FrontMatterPresent` with the document, the body and their byte
  offsets, or `FrontMatterMalformed` with the finding `frontmatter/unclosed`
  when no fence closes. The document keeps the line break before the closing
  fence, and a byte order mark before the opening fence is passed over. The
  input is a string or a byte slice, as for `Parse`, and every input splits.

## [2.1.0] — 2026-12-09

The module is now `github.com/limaformat/lima/go/v2` and implements Lima 2.1,
Core and References, as
[specified](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md).
It is a new implementation, ported file by file from the TypeScript
reference. Nothing of the Core 1.3 and References 2.1 readers remains.

### Changed

- The import path is `github.com/limaformat/lima/go/v2`. The package name
  stays `lima`.
- Strict mode is the default. The option `Strict` is gone and `Lenient: true`
  selects non-strict mode, so the zero value of an options struct gives every
  default of the specification. In non-strict mode every recovery warns: a
  call that reports no warning returns what strict mode returns.
- `Parse` and `ParseCore` return the root mapping as `map[string]any`, and
  the values are Go's own: `map[string]any`, `[]any`, `string`, `int64`,
  `float64`, `bool`, `nil` and `time.Time` in UTC. The interface `Value` and
  its types `Map`, `Entry`, `Array`, `String`, `Int64`, `Float64`, `Bool`,
  `Null` and `Instant` are gone, and with `Map` the order of a mapping's
  entries, which Lima gives no meaning. An instant is a `time.Time` in UTC
  with zero nanoseconds, which §2 of the specification now names for Go
  where it named `Instant.EpochSeconds`. That count is `time.Time.Unix()`.
- `ParseCore(input, CoreOptions{…})` replaces `ParseCore(input, strict)` and
  `ParseCoreWithOptions`.
- `Partials` is a `map[string]any` of host values, read by their kind: `nil`,
  strings, booleans, integers of every size, floats, `time.Time`, slices,
  arrays and maps with a string key type. A result of an earlier call is a
  partial as it is. Any other value is `INVALID_PARTIAL` at its path.
- `ParseMode` is an integer whose zero value is `ModeReferences`. It was a
  string, and its empty value selected References too.
- `Diagnostic`, the value a warning callback receives, has the fields of an
  error: `Code`, `Message`, `Line`, `Column`, `Token`, `Key`, `Partial` and
  `Path`. It had `Message` and `Line`. `LimaError` embeds it, so
  `err.Code` and the other fields read as before.
- A call that breaks the call contract returns a `*CallError`, which has no
  Lima code: a `Mode` that is neither constant, or a `Partials` map together
  with `ModeCore`. The code `InvalidOption` is gone.
- The codes, the messages and the conditions behind them are those of Lima
  2.1. [Changes from Core 1.3 and References
  2.1](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md#12-changes-from-core-13-and-references-21)

### Added

- `Parse`, `ParseCore` and `ParseReferences` read a `[]byte` as well as a
  `string`, and a value of a type defined on either, such as
  `json.RawMessage`. Bytes that are not UTF-8 are `INVALID_DOCUMENT` at their
  line in each. A byte slice over the document bound is refused without
  being copied.
- The fields `HasKey` and `HasPartial` of a `Diagnostic` say whether `Key`
  and `Partial` are there, since both can be the empty string.
- The code `InvalidReferenceSyntax` (`INVALID_REFERENCE_SYNTAX`).
- `LICENSE-UNICODE`, the Unicode License v3: the tables of the key grammar
  are generated from the Unicode Character Database.

### Deprecated

- `ReferencesOptions`. Use `ParseOptions`. `ParseReferences` stays
  deprecated in favour of `Parse`.

### Fixed

- A number with a fraction or an exponent is converted from its exact
  decimal value however long it is (§6). One with more than 800 digits and
  no point could be read a power of ten too small, and one with an exponent
  beyond 10,000 as if the exponent ended there: `1` followed by 10,000 zeros
  and `e-100000` read 1.

## [0.9.0] — 2026-11-16

Lima Core 1.3: Lima reads five forms as YAML front matter writes
them, and strict mode names what to write for the YAML forms it does not
read (Core §10.2, Appendix E).

### Added

- The diagnostic code `UnsupportedYAML` (`UNSUPPORTED_YAML`).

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
- A single-quoted key that ends in `\`, as in `'a\': 1`, was no entry, at
  the top level, in blocks and in flow mappings: its `\'` was read as an
  escape, which a single-quoted key does not know (Core §5.2, Core 1.2
  erratum). In a sequence item such a key also kept the comment of its
  value: `- 'a\': x # c` read `x # c`.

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

- Dates are only the forms of Core §15.9: a sign in a time, an offset on a German or slash date, a `T` in one, or a
  third digit in a German day read as a date.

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
- A document that is not valid UTF-8 is rejected with `INVALID_DOCUMENT`
  and the line it is on (Core §1), in both modes.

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
- New diagnostic code constant `UnrecognizedLine` (`"UNRECOGNIZED_LINE"`).
- A bare key's sequence may start at the key's own column, as YAML writes
  it (`tags:` / `- a` / `- b`), at any level (Core 1.1 §7.2); it was `null`.
- An item whose value is a flow sequence (`- [a, b]`, `- []`) was a
  sequence; it is a nested sequence (Core 1.1 §7.2): `null` in non-strict
  mode, `INVALID_FLOW_SYNTAX` in strict mode.
- Indentation is spaces only (Core 1.1 §7.1): a line whose spaces are followed
  by other whitespace, such as U+00A0, before its content is unrecognised —
  skipped in non-strict mode, an error in strict mode. Whitespace is defined
  once (§1), as the set every check already used.
- An object item's later keys stand at its first key's column (§7.2): a line
  of the item deeper than that is skipped in non-strict mode, and one less
  indented ends the item; strict mode throws `INVALID_INDENTATION` for
  either. Any deeper line was taken as a key of the item.

### Fixed

- A `|` scalar as an object item's first key measured its body from the dash
  plus two columns, so after wider whitespace (`-   a: |`) it took the item's
  next key as text; it measures from the key's column (§6.1.5, §7.2).
- A line of spaces only, in a block mapping or a sequence item, could panic
  (`slice bounds out of range`) on untrusted input; it is a blank line
  (§7.1 rule 6).
- An object item's keys after a blank or comment line were lost (`- a: 1` /
  blank / `  b: 2` read `{a: 1}`, and threw in strict mode); the item goes on
  past such a line, as in TypeScript and Rust.
- An item whose value is a negative number (`- -7`, `- -0.5`) was read as a
  nested sequence, `null` and an error in strict mode; it is the number.
- `b: |` with no content lines as a later key of an object item was `"|"`;
  it is `""`. `- a: | # c` was a block scalar; it is the string `"|"`, the
  marker stands alone (§6.1.5).
- A block whose first line is freetext or an invalid key was always a
  mapping; the first entry or item decides (Core 1.1 §7.1), so
  `a:` / `  freetext` / `  - item` is `["item"]`.
- More than 128 top-level key entries with a duplicate among them threw
  `DUPLICATE_KEY` in strict mode; the key count is checked before any entry is
  read, so it throws `RESOURCE_LIMIT`, as in TypeScript and Rust.
- A line non-strict mode skips — freetext, a marker, an invalid key, or a line
  at the dash's column that is no item — ended the object item before it, and
  its later keys were lost; it is as if absent (Core 1.1 §7.1).

The shared conformance corpus is at 336 Core cases: the 218 Core 1.0 cases
without the 8 that Core 1.1 supersedes, plus 126 Core 1.1 cases
(`corpus/core-1.1/`).

## [0.5.1] — 2026-10-28

Core errata `1.0.10`. The Go module already trimmed aligned top-level
values as Core 1.0 requires; this release only adds the 7 new corpus cases
(`since: "1.0.10"`, 218 Core cases in all), which it passes, in step with
`@limaformat/lima` and the Rust crate 0.5.1, where the defect was.

## [0.5.0] — 2026-09-09

Scope cleanup, matching `@limaformat/lima` 0.5.0 and the Rust crate. The
frozen **References 1.0** resolver (`parseReferencesV1`) is confined to a
`_test.go` file and is no longer compiled into consumer builds — it was
never exported and only served the frozen 1.0 conformance corpus. The 1.0
specification and its 101-case corpus stay in the repository as a frozen
regression target.

No changes to Core 1.0 or References 2.0 syntax, semantics, or public API.
The release line advances to `go/v0.5.0` in step with the TypeScript
package and Rust crate.

### Changed

- Documentation de-emphasises References 1.0 throughout: a briefly-published,
  immediately-superseded early version, not a current target.

## [0.4.0] — 2026-09-08

First independent whole-repo review of Lima, then a second review of the
consolidated result. Nine rounds of Core 1.0 errata (`1.0.1`–`1.0.9`) and
a cross-implementation rework of References 2.0 error positions, all
fixing behaviour the specifications already required. The release line
advances to `go/v0.4.0` to align with the TypeScript package and Rust
crate. The Lima Core 1.0 and References 2.0 specification texts gain only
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
- `ParseCore` computes a value's source column only on the positioned path,
  and `sourceLines` skips its pre-tab-expansion split when the document
  contains no tab, restoring the Core hot path.

### Fixed

- A bare key with a nested block is now supported as the first entry or a
  continuation key of a block-sequence item (`- key:` followed by an
  indented mapping); previously it parsed as the literal scalar `"key:"` or
  was silently dropped. (errata 1.0.4)
- `|` literal block scalars: recognised under a nested key, not only at the
  top level; the scalar ends at the first line indented to the key's column
  or less; indentation trimming removes exactly the smallest common indent.
  (errata 1.0.1)
- Quoted-string lexing is escape-aware in every value position: `"a\""` and
  `'a\''` are unterminated in flow and block contexts; `"a: b": v` parses
  as a single key; an unquoted key with interior whitespace makes its line
  or item unrecognised in nested and flow mappings. (errata 1.0.2)
- A comment line between a bare key and its nested block no longer drops
  the block; a bare blank line in the same position no longer breaks a
  nested mapping lookahead. (errata 1.0.3)
- A block-sequence item's first bare key now aligns following sibling keys
  at the key's own column, not the dash column. (errata 1.0.6)
- A `|` block-scalar line whose only content is a non-ASCII space (U+00A0,
  U+2028, …) is no longer treated as blank: it ends the scalar, matching
  TypeScript and Rust, and a multi-byte space is no longer sliced mid-rune
  into invalid UTF-8. (errata 1.0.9)
- U+2028 / U+2029 are ordinary quoted-key characters (Core §15.6 excludes
  only U+000A); Go already accepted them, TypeScript now does too.
  (errata 1.0.9)
- `\#` is collapsed to `#` only in unquoted values (Core §6.1.4). Inside
  `"..."` it is now an unknown escape (non-strict keeps the backslash,
  strict throws `INVALID_ESCAPE`); inside `'...'` a literal backslash.
  (errata 1.0.9)
- The whitespace between a value and a trailing `#` comment is stripped
  with the project whitespace set, not just ASCII space/tab — so a U+00A0
  or U+FEFF before a comment no longer stays attached to the value (which
  previously, for a flow collection, broke recognition of the `]`/`}`).
  (errata 1.0.9)
- References 2.0 error positions: `line` and `column` are the physical
  position in the original source text, counted in Unicode code points and
  identical across the TypeScript, Rust, and Go implementations.
  Leading-tab expansion and `\#` escapes no longer shift a later token's
  reported column — including inside a flow `[...]` / `{...}`. A
  block-sequence continuation-key value's raw anchor now uses the project
  whitespace boundary, not Go's `unicode.IsSpace`.
- References 2.0 diagnostic ordering: an unresolved-reference or structural
  error is attributed to the earliest participating source token, including
  across flow-collection elements on one line and across a second
  pure-reference copy.

### Performance

- `ParseCore` carries a ~10–20% regression from the §5.1 per-key validation
  and the physical-position token scan, accepted as the cost of spec
  conformance. Realistic frontmatter still parses several times faster than
  `go.yaml.in/yaml/v3`.

## [0.3.0] — 2026-08-14

### Added

- Full Lima References 2.0 support, including dotted paths, three-edge
  transitive resolution, cycles, structural copies, canonical interpolation,
  ordered diagnostics, and final resource validation.
- Primary `Parse(input, ParseOptions)` entry point and `ParseMode`.
- Core and References duplicate-key warning callbacks.
- References 2.0 conformance and performance scenarios.

### Changed

- `ParseReferences` is now the deprecated References 2.0 alias for `Parse`.
- The complete 369-case corpus is pinned: 149 Core, 101 References 1.0, and
  119 References 2.0, with zero skipped cases.
- The release line advances to `go/v0.3.0` to align with TypeScript and Rust.

## [0.1.0] — 2026-08-07

Initial release, tagged as `go/v0.1.0`.

### Added

- `ParseCore(input, strict)` — Lima Core 1.0 only, no reference
  resolution.
- `ParseReferences(input, options)` — Core plus the References 1.0
  extension (`($key)` document references, `(%key)` external partials).
- Zero runtime dependencies.
- Verified against the shared, implementation-independent conformance
  corpus (250 cases as of this release; count pinned by
  `corpus_test.go`) — see
  [`docs/guide.md`](https://github.com/limaformat/lima/blob/main/docs/guide.md)
  and
  [`docs/corpus-design/`](https://github.com/limaformat/lima/tree/main/docs/corpus-design).
