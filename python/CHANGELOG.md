# Changelog

All notable changes to `limaformat` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
The package's major version follows the Lima language's major version.

## [Unreleased]

Lima 2.1 changes non-strict mode: it reads three YAML forms as YAML reads them, and every recovery warns. Strict
mode accepts the same documents with the same values. [Changes in 2.1](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md#122-changes-in-21)

- Every recovery warns. With `strict=False`, a skipped line, a nested block sequence, a flow sequence as a block
  item, an unclosed quote or text after a closing quote, an invalid escape, a malformed flow collection, text after
  a collection, an empty flow item, a trailing comma, a missing flow-mapping separator, an unsupported YAML header,
  anchor, alias or tag, a float outside the binary64 range and an invalid date component now reach `on_warning`.
  So does each unresolved reference the result keeps, as `UNRESOLVED_REFERENCE` with its line, column and token,
  when the call returns. A call that reports no warning returns what strict mode returns.
- Non-strict mode reads a folded block scalar under a key (`>` or `>-`) with YAML's folding and warns once at the
  header. Strict mode refuses the header as before.
- Non-strict mode reads a date-time with a space for `T`, fractional seconds, a space before the zone or an offset
  without its colon, such as Jekyll's `2024-01-01 10:00:00 +0100`, as a `datetime` and warns once. The fraction is
  dropped, and the message gives Lima's spelling (`2024-01-01T10:00:00+01:00`). Strict mode reports `INVALID_DATE`
  with that hint.
- Non-strict mode reads a `key: value` pair in a flow sequence, as in `[a: b]`, as the mapping YAML reads and warns.
  An item with an invalid key or a collection as its value stays text. Strict mode reports `INVALID_FLOW_SYNTAX` as
  before.
- A flow mapping item without a separator reports whitespace other than padding at its trailing edge before the
  whole mapping becomes text, and a recognised block key reports such whitespace before a hash inside it.

## [2.0.0]

The first Python release implements Lima 2.0, Core and References, as
[specified](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md).

- `parse(text, *, mode="references", partials=<omitted>, strict=True, on_warning=None)` and
  `parse_core(text, *, strict=True, on_warning=None)` read `str`, or `bytes` as strict UTF-8. Leave `partials`
  out for none: `partials=None` is a supplied null partial set, a call error.
- A refused document or partial raises `LimaError`, a `ValueError` with the diagnostic's `code`, `message`,
  `line`, `column`, `token`, `key`, `partial` and `path`. Warnings reach `on_warning` as `Diagnostic` values
  with the same fields. A bad call raises `TypeError` or `ValueError`.
- Results use `dict`, `list`, `str`, `int`, `float`, `bool`, `None` and `datetime` in UTC. Integers and
  floats stay apart, including supplied partial values copied by a reference.
- Every case of the Lima 2.0 conformance corpus that Python can express passes, in both strict settings and as
  called. A differential run compares the package with the TypeScript reference.
