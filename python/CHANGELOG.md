# Changelog

All notable changes to `limaformat` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
The package's major version follows the Lima language's major version.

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
