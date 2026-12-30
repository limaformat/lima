# Changelog

All notable changes to `limaformat` are documented in this file.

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
- Validation of a wide partial mapping keeps only the reachable prefix of its sorted keys while copying values.
- Reading is faster: a line without a `:` is not searched for a block key, and a line without a `#` skips the
  comment scan of its key and of an inline value that is not a flow collection.

## [2.5.0] — 2026-12-18

- The package implements Lima 2.3, which admits `/` after the first character of an unquoted key and of every
  reference name: `Autor/in: x` reads as YAML reads it, and `${Autor/in}` reaches it. `/a: 1` stays refused. Every
  document that Lima 2.2 read without a diagnostic keeps its value.
- `stringify_core` writes a key containing `/` without quotes, as YAML reads it: `Autor/in: x`, where 2.2 wrote `"Autor/in": x`. A key
  starting with `/` stays quoted.
- Lima 2 is not yet declared stable, and the specification no longer freezes values within 2.x (§11). Until it is
  declared stable, a minor version may change the value of a document, and §12 lists every such change with an
  example. No value that strict mode accepts changes in Lima 2.3.
- `LimaHandler` is a handler for python-frontmatter: `frontmatter.load`, `loads` and `dumps` with
  `handler=LimaHandler()` read front matter with `parse` and the options given to the handler, Core by default, and
  write it with `stringify_core`, at the fences of `split_front_matter`. A load and a dump keep each value as it was
  read, its `${…}`, `$(…)` and `$$` spellings included. `LimaHandler(mode='references')` resolves references and
  partials, and `dumps` then writes the resolved values. An opening fence that no line closes raises `FrontMatterError`
  with the finding `frontmatter/unclosed`. The handler does not import python-frontmatter, so the package keeps no
  runtime dependency.
- An unquoted key starting with a character that a key admits only after its first, such as `-a` or `·a`, has a hint
  to quote the key, naming that character. `/a` is such a key now, and its hint says `Quote a key starting with "/"`
  instead of `Quote a key containing "/"`.
- The package's description and its README open with the claim "YAML front matter, without surprises."
- In non-strict mode the package reads a quoted value of a mapping entry or of a sequence item that closes on a later
  line, with the extent and the line folding of YAML 1.2.2, and warns `INVALID_QUOTE` once at its opening line
  (§5.5). Before, the opening line was a string with its quote and the lines after it were skipped. Strict mode
  refuses the value as before. The value holds no active reference, its escapes are Lima's and decide no extent, and
  the string bound applies to it as a whole. A quote in a flow collection, a quoted key and a value that YAML rejects
  are read as before.

## [2.3.0] — 2026-12-17

- The package implements Lima 2.2, which adds canonical Core writing. Reading is unchanged.
- `stringify_core` writes a dictionary as canonical strict Core in insertion order. `CoreNumber` supplies an explicit
  integer or float kind, and `CoreWriteError` reports invalid values and resource limits by value path.

## [2.2.1] — 2026-12-15

- A malformed unquoted key such as `Autor/in` or `Autor+in` has a hint to quote the key, naming the first
  character outside the key grammar.

## [2.2.0] — 2026-12-14

- `split_front_matter(text)` splits a Markdown file at its front matter fences, as the companion specification
  says, and as `splitFrontMatter` of the TypeScript package does.
  [Front matter fences](https://github.com/limaformat/lima/blob/main/docs/front-matter-fences.md) It returns
  `FrontMatterNone` when the first line is no fence, `FrontMatterPresent` with the document, the body and their
  offsets in code points, or `FrontMatterMalformed` with the finding `frontmatter/unclosed` when no fence closes.
  The document keeps the line break before the closing fence, and a byte order mark before the opening fence is
  passed over. The fences suite runs through the probe, and a differential run compares the split with TypeScript's.
- `parse` and `parse_core` read a subclass of `str` or `bytes` as its characters or bytes, without its own methods.
  Before, a subclass whose `isascii` or `encode` said otherwise could bring a document past the limit of 65,536
  bytes, and one whose `decode` returned other text was read as that text.

## [2.1.0] — 2026-12-09

The first Python release implements Lima 2.1, Core and References, as
[specified](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md).

- `parse(text, *, mode="references", partials=<omitted>, strict=True, on_warning=None)` and
  `parse_core(text, *, strict=True, on_warning=None)` read `str`, or `bytes` as strict UTF-8. Leave `partials`
  out for none: `partials=None` is a supplied null partial set, a call error.
- A refused document or partial raises `LimaError`, a `ValueError` with the diagnostic's `code`, `message`,
  `line`, `column`, `token`, `key`, `partial` and `path`. Warnings reach `on_warning` as `Diagnostic` values
  with the same fields. A bad call raises `TypeError` or `ValueError`.
- Results use `dict`, `list`, `str`, `int`, `float`, `bool`, `None` and `datetime` in UTC. Integers and
  floats stay apart, including supplied partial values copied by a reference.
- `strict=False` applies the specified recoveries, and every recovery warns: a call that reports no warning returns
  what strict mode returns. It reads three YAML forms that strict mode refuses, each with a warning: a folded
  block scalar under a key (`>` or `>-`) as YAML 1.2.2 defines it, or its header as a string where YAML rejects
  the body, a date-time such as Jekyll's `2024-01-01 10:00:00 +0100`, in whole seconds, and a `key: value` pair
  in a flow sequence as a mapping, whose key and value are still read by Lima's rules.
- Every case of the Lima 2.1 conformance corpus that Python can express passes, in both strict settings and as
  called. A differential run compares the package with the TypeScript reference.
- The sdist and the wheel carry `LICENSE-UNICODE`, the Unicode License v3, beside `LICENSE`: the tables of the key
  grammar are generated from the Unicode Character Database.
