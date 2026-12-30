# Changelog

All notable changes to `@limaformat/lima` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
The package's major version follows the Lima language's major version.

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
- `inspectCore` gives a scalar of YAML the kind of the value read, and lists a plain key with the span of its
  spelling. `outline` lists such a key, and a reference in a quoted value with its span and its target.
- Repeated interpolation of an array reuses its shape check and rendered text, including through aliases.

## [2.5.0] — 2026-12-18

- The package implements Lima 2.3, which admits `/` after the first character of an unquoted key and of every
  reference name: `Autor/in: x` reads as YAML reads it, and `${Autor/in}` reaches it. `/a: 1` stays refused. Every
  document that Lima 2.2 read without a diagnostic keeps its value.
- `stringifyCore` writes a key containing `/` without quotes, as YAML reads it: `Autor/in: x`, where 2.2 wrote `"Autor/in": x`. A key
  starting with `/` stays quoted.
- Lima 2 is not yet declared stable, and the specification no longer freezes values within 2.x (§11). Until it is
  declared stable, a minor version may change the value of a document, and §12 lists every such change with an
  example. No value that strict mode accepts changes in Lima 2.3.
- An unquoted key starting with a character that a key admits only after its first, such as `-a` or `·a`, has a hint
  to quote the key, naming that character. `/a` is such a key now, and its hint says `Quote a key starting with "/"`
  instead of `Quote a key containing "/"`.
- `@limaformat/lima/gray-matter` exports `limaEngine(options?)`, an engine for gray-matter: with `language: 'lima'`
  in gray-matter's options, `matter()` reads front matter with `parse` and these options, and `matter.stringify`
  writes it with `stringifyCore`. It reads Core unless `mode: 'references'` is given. gray-matter, not Lima, finds
  the front matter and handles the file around it, and the README says what follows. [gray-matter](https://github.com/limaformat/lima/blob/main/js/README.md#read-and-write-front-matter-with-gray-matter)
- The package's description and its README open with the claim "YAML front matter, without surprises."
- In non-strict mode the package reads a quoted value of a mapping entry or of a sequence item that closes on a later
  line, with the extent and the line folding of YAML 1.2.2, and warns `INVALID_QUOTE` once at its opening line
  (§5.5). Before, the opening line was a string with its quote and the lines after it were skipped. Strict mode
  refuses the value as before. The value holds no active reference, its escapes are Lima's and decide no extent, and
  the string bound applies to it as a whole. A quote in a flow collection, a quoted key and a value that YAML rejects
  are read as before.
- `inspectCore` gives such a scalar its `lines`: the span of each line's text, what joins it to the line before, and
  its decoded text.

## [2.3.1] — 2026-12-17

- `instanceof LimaError` and `instanceof CoreWriteError` recognize errors from other loaded copies of the same
  package version, including Bun imports that resolve through both short and long Windows paths.

## [2.3.0] — 2026-12-17

- The package implements Lima 2.2, which adds canonical Core writing. Reading is unchanged.
- `stringifyCore` writes an ordered mapping as canonical strict Core. `CoreNumber` preserves an explicit
  integer or float kind, and `CoreWriteError` reports invalid values and resource limits by value path.
- `parseCore` and `parse` read faster, most under Node. Values, diagnostics and their order are unchanged.

## [2.2.1] — 2026-12-15

- A malformed unquoted key such as `Autor/in` or `Autor+in` has a hint to quote the key, naming the first
  character outside the key grammar.
- An error whose diagnostic has a field, such as the key of a duplicate key, is made where `Object.prototype` has a
  field of that name that cannot be written; making it threw a `TypeError`.

## [2.2.0] — 2026-12-14

- Bun can import `.lima` files as parsed values using `@limaformat/lima/bun/preload` for `bun run` and `bun test`,
  or the `@limaformat/lima/bun` plugin for `Bun.build()`. The package includes an opt-in TypeScript declaration for
  `.lima` imports. [Bun imports](https://github.com/limaformat/lima/blob/main/js/README.md#import-lima-files-in-bun)
- `splitFrontMatter(input)` splits a Markdown file at its front matter fences, as the new companion specification
  says. [Front matter fences](https://github.com/limaformat/lima/blob/main/docs/front-matter-fences.md) It returns
  `none` when the first line is no fence, `present` with the document, the body and their positions, or
  `malformed` with the finding `frontmatter/unclosed` when no fence closes. The document keeps the line break before
  the closing fence, and a byte order mark before the opening fence is passed over.
- `inspectCore(input)` reads a document exactly as `parseCore(input, { strict: false })` does and returns its value,
  its diagnostics and the keys and scalars of the value with their places, for a tool that checks front matter. It is
  a tooling interface outside the language specification. Each diagnostic keeps its fields and adds its `severity`
  (a warning, or the error that `parseCore` throws), its `position` with the column of the occurrence, or `'document'`
  for a limit of the whole document, and the two parts of its message as fields of their own: its `detail`, which is
  the message without `Lima: `, the line and the hint, and its `hint`. Each key of a mapping member has its `path`
  and its `span`. Each scalar has its `path`, `kind`, `spelling` as the input has it and `span`: `version: 1.10` is
  the float `1.1` with the spelling `1.10`. A position is a line, a column in code points and a UTF-16 offset, as
  `splitFrontMatter` gives its boundaries.
  [Core inspection](https://github.com/limaformat/lima/blob/main/js/README.md#core-inspection)

## [2.1.0] — 2026-12-09

Lima 2.1 changes non-strict mode: it reads three YAML forms that strict mode refuses, and every recovery warns. Strict
mode accepts the same documents with the same values. [Changes in 2.1](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md#122-changes-in-21)

- Every recovery warns. With `strict: false`, a skipped line, a nested block sequence, a flow sequence as a block
  item, an unclosed quote or text after a closing quote, an invalid escape, a malformed flow collection, text after
  a collection, an empty flow item, a trailing comma, a missing flow-mapping separator, an unsupported YAML header,
  anchor, alias or tag, a float outside the binary64 range and an invalid date component now reach `onWarning`.
  So does each unresolved reference the result keeps, as `UNRESOLVED_REFERENCE` with its line, column and token,
  when the call returns. A call that reports no warning returns what strict mode returns.
- Non-strict mode reads a folded block scalar under a key (`>` or `>-`) as YAML 1.2.2 defines it and warns once at
  the header: YAML's indentation and folding, a final line break under `>` only where the input has one, and a line
  with a tab as text. Where YAML rejects the body, a leading empty line with more spaces than the first line of
  text, the header stays the string `>` or `>-` and each line of text under it is skipped with its own warning, as
  in Lima 2.0. Strict mode refuses the header as before.
- Non-strict mode reads a date-time with a space for `T`, fractional seconds, a space before the zone or an offset
  without its colon, such as Jekyll's `2024-01-01 10:00:00 +0100`, as an instant and warns once. The fraction is
  dropped, and the message gives Lima's spelling (`2024-01-01T10:00:00+01:00`). Strict mode reports `INVALID_DATE`
  with that hint. Where a component of such a date-time is out of range, the value stays text and the message says so.
- Non-strict mode reads a `key: value` pair in a flow sequence, as in `[a: b]`, as the mapping YAML reads and warns.
  The pair needs a space or tab after its colon, and its key and value are still read by Lima's rules, so
  `[a: True]` holds the text `True` and warns again. An item with an invalid key, a collection as its value or no
  padding after the colon stays text. Strict mode reports `INVALID_FLOW_SYNTAX` as before.
- A literal block scalar reports a tab on an empty line before the length of the string, also where that line
  comes after the one that takes the body over the string bound: strict mode gives `INVALID_INDENTATION` there, and
  non-strict mode that warning before the `RESOURCE_LIMIT` error. The reader stopped at the bound before it read
  such a line, where the specification measures a block scalar once it is read.
- `onWarning` is called as a plain function with the diagnostic alone. A callback written as a method no longer
  receives the reader's state as `this`.
- A flow mapping item without a separator reports whitespace other than padding at its trailing edge before the
  whole mapping becomes text: `x: {a\u00a0}` gives `UNSUPPORTED_YAML` in strict mode, and that warning first in
  non-strict mode.
- A recognised block key reports whitespace other than padding before a hash inside it: `\u00a0"k\u2009#h": 1` has
  two warnings, as the same key has in a flow mapping.
- A comment that starts inside an unclosed flow collection ends the value, even when the comment holds another
  hash after whitespace. Strict mode reports the unclosed collection rather than whitespace inside the comment,
  and non-strict mode keeps the text before the comment.
- A sequence item with an invalid key and whitespace other than padding before it warns about that whitespace
  once, not again when the item is kept as text.
- A sequence item whose key candidate starts with a hash after whitespace other than padding, as in
  `- \u00a0#c: v`, reports its invalid key. The hash starts no comment there, so the separator stays visible.
- Non-strict mode reads whitespace other than space and tab as text, as YAML does (Lima 2.1, §1 and §12.2). It
  starts no comment after a closing quote or bracket, is not trimmed after a quoted value or key, opens no item after
  a dash, makes no line empty or a comment line, and no longer keeps a key from being recognised: `\u00a0k: v` reads
  `{"\u00a0k":"v"}` with one warning. Each place where strict mode reports it still warns. Strict mode refuses the
  same documents, some with another error code.
- The specification's example tables give the entry point, the options, the strictness and the warnings their own
  columns instead of stacking them in one cell with HTML line breaks, so they read the same in every renderer.
- The call error for an unknown option quotes the option's name as a JSON string, so an empty name shows:
  `Lima: unknown option ""`.
- The package carries `LICENSE-UNICODE`, the Unicode License v3: the tables of the key grammar are generated from
  the Unicode Character Database.

## [2.0.0] — 2026-12-08

Upgrading from 0.9.0 brings Core and References under one specification. The following
reading changes are illustrated side by side in [§12](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md#12-changes-from-core-13-and-references-21).

- Both entry points now default to strict. To request the specified recoveries, pass `strict: false`.
- Single quotes double an apostrophe (`'it''s'`). Backslashes in single quotes and plain text are literal,
  including before `'` and `#`. Quotes inside plain words no longer hide comments or flow delimiters.
  A colon inside a comment cannot introduce an entry. Double-quoted Unicode escapes reject surrogates.
- Whitespace may precede the key separator. Tabs in structural indentation are errors and tabs in
  block scalar content survive. Invalid flow keys and entry-like items with invalid keys are diagnosed.
- Flow delimiters must balance and close on the line. Quotes shield delimiters at the start of a value.
  Trailing text after the matching close is an error, including in child values. A forbidden sequence
  in a block sequence item recovers as one null in non-strict mode.
- Keyed `|` now keeps one final line break for nonempty text. `|-` strips it. Body lines keep trailing
  spaces and an empty line interrupts a `^^` join. A commented header or a bare header after a dash is
  a strict error.
- German and slash dates are text. A calendar day still reads at UTC midnight. Date-times require
  zero-padded fields, uppercase `T`, whole seconds and `Z` or a colon-separated numeric offset.
  Alternate timestamp spellings raise `INVALID_DATE`. YAML-typed boolean, null and numeric spellings
  outside the grammar raise `UNSUPPORTED_YAML`. Integers beyond the safe range raise `INVALID_NUMBER`.
- In active text `$$` gives a literal dollar. An incomplete `${` or `$(` is a syntax error. Lookup
  allows eight edges per dependency path. A path through a copy can select a resolved member even
  when a sibling is unresolved. Document numbers and instants retain their spelling in interpolation,
  including through copies. Interpolation checks the target shape, and hard failures block dependent
  references. Validation and expansion rules specify which error and position win.
- Use `parse` for References and `parseCore` or `parse(input, { mode: 'core' })` for Core.
  `parseReferences` is a deprecated exact alias of `parse`. Bad calls throw `TypeError`. Options are
  checked as own enumerable data properties on a plain object. Unknown options, wrong types and
  defined partials in Core mode are call errors. An undefined option counts as omitted.
- All partials are validated in a defined order, including their keys, text, dense array elements and
  combined budget. Top-level entry count is checked before local document errors. `LimaError` and
  warnings expose a diagnostic code and the applicable source, key, token or partial fields.
- The VS Code extension and language server use the public API, including `outline`. The tree-sitter
  grammar, Zed extension, JetBrains plugin, Emacs mode and Sublime syntax are shelved. Rust and Go
  stay on Core 1.3 and References 2.1 until their Lima 2.0 ports.
- Require Node.js 24.18.0 or later and test that minimum in CI.
- Published declarations use relative `.ts` specifiers. TypeScript 5.9.3 and 7.0.2 read them with
  `nodenext` or `bundler` resolution and the default `allowImportingTsExtensions` setting.

## [0.9.0] — 2026-11-16

Lima Core 1.3: Lima reads five forms as YAML front matter writes
them, and strict mode names what to write for the YAML forms it does not
read (Core §10.2, Appendix E).

### Added

- The diagnostic code `UNSUPPORTED_YAML`.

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

- A tab after U+2028 or U+2029 was expanded as leading indentation, and the
  References columns of every later line moved (Core §3 erratum).
- A flow value with a `#` after text and a References token, `[a#b,${x}]`,
  threw an internal error: the position map took every `#` for `\#`.
- `outline()` follows the new comment boundary, bare keys after a comment,
  and a tab separator.
- A value is trimmed after comment removal also when no comment is removed
  (Core §4): `x\#y` or `'#x'` followed by a tab, and a value followed by
  U+00A0 before a comment line, kept that whitespace, and `'#x'` followed by
  a tab was no quoted value.
- In a sequence item, a single-quoted key that ends in `\` kept the comment
  of its value: `- 'a\': x # c` read `x # c`, and `- 'a\': # c` was no bare
  key. The key is read by the key rules first, which know no escape in
  single quotes (Core §5.2).

## [0.8.1] — 2026-11-06

### Changed

- `outline()` takes the positions of keys and comments from the parser's own readers as they read, instead of
  matching the parsed tree to the lines afterwards. It grows linearly with its input (2,048 malformed lines in 15 ms
  instead of 527); `parse` and `parseCore` keep their speed. For a few malformed inputs the result is now right where
  the old matching took a key from another line.

## [0.8.0] — 2026-11-05

### Added

- `outline(input)` returns decoded key paths, key and separator spans, comments,
  and parser diagnostics for editors. Positions use UTF-16 code units in the
  BOM-free physical input, with tolerant recovery for unfinished documents.

## [0.7.1] — 2026-10-31

### Security

- A few KB of references could copy millions of nodes before the limit on the result stopped them, and interpolation
  kept growing a value past its limit. Resolution now counts what it copies and stops (References §4.1), with the
  error of an oversized result.

### Fixed

- A value or sequence item followed by whitespace other than spaces kept it at the top level: `draft: false` with a no-break space
  after it is now the boolean, as in a block (Core §4).
- `.0` and `-.0` are zero, not an underflow.
- A line with an empty key in a block is an unrecognised line.
- Spaces before a flow value in a sequence item threw an error without a Lima code.
- Messages no longer quote control or direction characters of the source, and shorten a long line.

### Added

- `LimaError` is exported.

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
- A document with a lone surrogate is rejected with `INVALID_DOCUMENT` and
  the line it is on (Core §1), in both modes.
- Node.js 22 or later (`String.prototype.isWellFormed`).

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
- `LimaDiagnosticCode` gains `'UNRECOGNIZED_LINE'`.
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
  TypeScript counted such whitespace as indentation.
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
- A top-level `key:` at the very end of the input, without a line
  terminator, was no key at all and vanished; it is `null`, as at any nested
  level and in the Rust and Go implementations, and as Core 1.1 §4 now says.
  This changes a non-strict result too.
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

A unit test in `src/block.test.ts` had asserted the defect (`key:  value`
→ `' value'`); it now asserts the specified `'value'`.

## [0.5.0] — 2026-09-09

Scope cleanup. The frozen **References 1.0** resolver is no longer bundled in
the published package — it was never a public entry point (`parseReferences`
and `parse` are References 2.0) and only existed to run the frozen 1.0
conformance corpus, which now does so against the repository source. The
1.0 specification and its 101-case corpus stay in the repository as a
frozen regression target.

No changes to Core 1.0 or References 2.0 syntax, semantics, or public API.
The version advances to `0.5.0` in step with the Rust crate and Go module.

### Changed

- The published tarball drops from ~59.3 KB to ~53.4 KB — the internal
  References 1.0 resolver (`references.ts`) is excluded from the build.
- Documentation de-emphasises References 1.0 throughout: it is presented as
  a briefly-published, immediately-superseded early version, not a current
  target. The "Migrating References 1.0 to 2.0" guide is removed (see git
  history if you need it).

## [0.4.0] — 2026-09-08

First independent whole-repo review of Lima, then a second review of the
consolidated result. Nine rounds of Core 1.0 errata (`1.0.1`–`1.0.9`) and
a cross-implementation rework of References 2.0 error positions, all
fixing behaviour the specifications already required. The npm package
version advances to `0.4.0` to align with the Rust crate and Go module.
The Lima Core 1.0 and References 2.0 specification texts gain only
non-normative clarifications (§5, §5.2, §6.1.3, error-api); no rule
changed.

The shared conformance corpus grows to 211 Core and 136 References 2.0
cases (from 149 / 119). The frozen 1.0.0 baseline of 149 Core cases is
byte-identical; every added case carries a `since` revision marker.

### Changed

- An unquoted key must now match the Core §5.1 grammar
  (`[A-Za-z0-9_][A-Za-z0-9_:-]*`) in **every** mapping context — top level,
  nested, and flow. Keys such as `a.b`, `($x)`, `${x}`, or a key with a
  leading non-ASCII space are no longer recognised; the line or item is
  skipped in both strict and non-strict mode. Previously some of these
  were accepted as literal keys in nested or flow mappings. (errata 1.0.5)
- `parseCore` no longer builds reference-position metadata — that work is
  now confined to the `parse` / positioned path — restoring the Core hot
  path to its pre-errata baseline.

### Fixed

- `|` literal block scalars: recognised under a nested key, not only at the
  top level; the scalar now ends at the first line indented to the key's
  column or less, so a dedented comment or freetext is no longer absorbed;
  indentation trimming removes exactly the smallest common indent (no
  `key.length + 2` cap, a one-space indent is handled). (errata 1.0.1)
- Quoted-string lexing is escape-aware in every value position: `"a\""` and
  `'a\''` are unterminated in flow and block contexts too; `"a: b": v` and
  `"say \"hi\"": v` parse as a single key; an unquoted key with interior
  whitespace makes its line or item unrecognised in nested and flow
  mappings, matching the top level. (errata 1.0.2)
- A comment line between a bare key and its nested block no longer drops
  the block. (errata 1.0.3)
- A block-sequence item's first bare key now aligns following sibling keys
  at the key's own column, not the dash column. (errata 1.0.6)
- A raw U+000A inside a quoted key is rejected (Core §15.6), the `\n`
  escape is unaffected, and — corrected in 1.0.9 — U+2028 / U+2029 are
  ordinary quoted-key characters (§15.6 excludes only U+000A), matching
  the Rust and Go implementations. (errata 1.0.8 / 1.0.9)
- A block-scalar line whose only content is a non-ASCII space (U+00A0,
  U+2028, …) is no longer treated as blank in the Go implementation; it
  ends the scalar, matching TypeScript and Rust. (errata 1.0.9)
- `\#` is collapsed to `#` only in unquoted values (Core §6.1.4). Inside
  `"..."` it is now an unknown escape — non-strict keeps the backslash,
  strict throws `INVALID_ESCAPE` — and inside `'...'` a literal backslash.
  (errata 1.0.9)
- The whitespace between a value and a trailing `#` comment is stripped
  with the full project whitespace set in all three implementations, so a
  U+00A0 or U+FEFF before a comment no longer stays attached to the value
  (Go and Rust previously used narrower sets). U+0085 is not in the set
  and remains literal content. (errata 1.0.9)
- References 2.0 error positions: `line` and `column` are the physical
  position in the original source text, counted in Unicode code points and
  identical across the TypeScript, Rust, and Go implementations.
  Leading-tab expansion and `\#` escapes no longer shift a later token's
  reported column — including inside a flow `[...]` / `{...}`.
  `LimaError.column` is now populated on reference errors.
- References 2.0 diagnostic ordering: an unresolved-reference or structural
  error is attributed to the earliest participating source token,
  including across flow-collection elements on one line and across a second
  pure-reference copy.

## [0.3.1] — 2026-08-12

### Fixed

- References 2.0 document references now resolve correctly when the source
  and target share a top-level mapping, including sibling fields and separate
  nested branches. Genuine self-references and dependency cycles remain
  unresolved.

## [0.3.0] — 2026-08-12

### Changed

- **Breaking:** References 2.0 document references now use `${key}`, while
  partial references use `$(key)`. The briefly published `$(key)` document
  syntax is therefore reinterpreted as a partial reference; `$(:key)` is
  literal text.

## [0.2.0] — 2026-08-11

### Changed

- **Breaking:** `parse(input, options?)` now implements Lima References 2.0.
  Document references use `$(key)` instead of `($key)`, and partial
  references use `$(:key)` instead of `(%key)`. References 1.0 tokens are
  literal text through the public 2.0 API.
- `parseReferences(input, options?)` is now a deprecated compatibility alias
  for `parse` with identical References 2.0 results and diagnostics. It is not
  a References 1.0 mode.
- `ParseOptions.mode` selects `"references"` (the default) or `"core"`.
  Core mode uses the same reference-unaware path as `parseCore`; supplying
  `partials` in Core mode is invalid. `parseCore` itself is unchanged.
- References 2.0 adds bounded transitive resolution (at most three reference
  edges), partial mapping traversal, and `$(:namespace/name.path)` partials.
- Error message prefix `LIMA:` → `Lima:` throughout (e.g. `LIMA: duplicate
  key "a" at line 3` → `Lima: duplicate key "a" at line 3`), plus internal
  code comments — naming-consistency fix, no functional change. `.code`
  (the stable, documented field for programmatic error handling) is
  unaffected; message text was never a documented stable API surface.

## [0.1.0] — 2026-08-05

Initial release.

### Added

- `parseCore(input, options?)` — Lima Core 1.0 only, no reference
  resolution.
- `parse(input, options?)` / `parseReferences(input, options?)` — Core plus
  the References 1.0 extension (`($key)` document references, `(%key)`
  external partials).
- Zero runtime dependencies.
- Verified against the shared, implementation-independent conformance
  corpus (250 cases as of this release; count pinned by a test — see
  [`docs/guide.md`](https://github.com/limaformat/lima/blob/main/docs/guide.md)
  and
  [`docs/corpus-design/`](https://github.com/limaformat/lima/tree/main/docs/corpus-design)).
