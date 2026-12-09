# limaformat

**Lima reads your YAML front matter the way YAML does — or tells you why not.**
References (`${…}`, with `$$` for a literal `$`), partials (`$(…)`) and line joins (`^^`) are Lima's own additions on top.
Not every difference from YAML has a diagnostic: where the last line of a `|` scalar's text ends the document without
a line break, the value ends with one in Lima and with none in YAML 1.2.2. [Differences from the YAML baseline](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md#11-versions-and-the-yaml-boundary)

`limaformat` implements Lima 2.1, Core and References, in pure Python 3.11 or later with no runtime
dependencies. It is a port of the TypeScript reference, module by module, and passes every case of the
Lima 2.1 conformance corpus that Python can express. [Specification](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md) ·
[Corpus](https://github.com/limaformat/lima/tree/main/corpus/lima-2) ·
[TypeScript package](https://github.com/limaformat/lima/tree/main/js)

## Install and parse

Install with `pip install limaformat`. Pass the text **between** the front matter delimiters. Your Markdown
reader handles the fences and body.

```python
from limaformat import parse, parse_core

text = 'title: Field notes\npublished: 2026-12-07\nbyline: ${title} by $(author)'
page = parse(text, partials={'author': 'Ada'})
# page['byline'] == 'Field notes by Ada'
# page['published'] == datetime(2026, 12, 7, tzinfo=timezone.utc)

core = parse_core(text)
# core['byline'] == '${title} by $(author)'
```

| Entry point | Options | Reading |
| --- | --- | --- |
| `parse(text, *, mode="references", partials=<omitted>, strict=True, on_warning=None)` | All keyword-only | A lone token copies its value. A token embedded in text interpolates it. `mode="core"` reads Core. |
| `parse_core(text, *, strict=True, on_warning=None)` | All keyword-only | Reads Core directly. Token spellings and `$$` stay literal. |

`text` is a `str`, or `bytes` decoded as strict UTF-8. A byte order mark stays U+FEFF, as the specification
requires. `strict=False` applies the specified recoveries and reports each to `on_warning`: every recovery warns.

## Values

| Lima | Python |
| --- | --- |
| Mapping | `dict` with `str` keys |
| Sequence | `list` |
| String, boolean, null | `str`, `bool`, `None` |
| Integer, float | `int`, `float`, kept apart |
| UTC instant | `datetime.datetime` with `tzinfo=timezone.utc` and whole seconds |

## Errors and warnings

A refused document or partial raises `LimaError`, a `ValueError` like `tomllib.TOMLDecodeError`. Its
attributes are the diagnostic's `code`, `message`, `line`, `column`, `token`, `key`, `partial` and `path`;
fields that do not apply are `None`. `error.diagnostic` holds the same fields as a `Diagnostic`, the value
`on_warning` receives for each warning, in order. An exception raised by the callback propagates. Without a
callback, warnings go nowhere.

```python
from limaformat import LimaError, parse

try:
    parse('a: 1\na: 2')
except LimaError as error:
    print(error.code, error.line, error.key)  # DUPLICATE_KEY 2 a

warnings = []
parse('a: 1\na: 2', strict=False, on_warning=warnings.append)  # {'a': 2}, one DUPLICATE_KEY warning
```

A bad call raises `TypeError` for a wrong type, including an unknown keyword or a partial set that is not a
`dict`, `None` among them, and `ValueError` for a wrong value: an unknown `mode`, or a `dict` of partials together
with `mode="core"`.

## Partials

Partials are built from exact built-in types: `dict` with `str` keys, `list`, `str`, `int`, `float`, `bool`,
`None` and timezone-aware `datetime.datetime`. Subclasses, tuples, `date`, `Decimal` and naive datetimes raise
`INVALID_PARTIAL` at their path rather than being converted. A non-`str` key raises it at its mapping. Integers
stay integers through copies and interpolate in base ten. Floats interpolate in ECMAScript's notation (§9.3),
so `1e21` reads `1e21` and `1e20` reads `100000000000000000000`. A datetime converts to UTC and rounds down
to a whole second. Its UTC year must be 1 through 9999. All partials are validated and copied in code point
order before the document is read, including unused entries.

## Where Python decides

The specification leaves these to the binding (§2).

| Choice | Python's reading |
| --- | --- |
| Names | `parse_core` and `on_warning` in snake case. Options are keyword-only, so an unknown option is the interpreter's `TypeError`. |
| Omitted options | Leave `partials` out for no partials. `partials=None` is a supplied null partial set, a call error (`TypeError`) in both modes, as §12.1 requires. `on_warning=None` means no callback, Python's idiom for an omitted keyword. |
| Error mechanism | `LimaError(ValueError)`. Call errors are `TypeError` or `ValueError` without a Lima `code`. |
| Text | Code points, as §1 counts them. A `str` holding a lone surrogate raises `INVALID_DOCUMENT` at its line, as do ill-formed `bytes`. |
| Host values | Exact built-in types (above). Python has no accessors, holes or inherited members, so those checks of §8.1 have nothing to inspect. |
| `parseReferences` | Not provided. §2 keeps the deprecated alias only for bindings that offered it before Lima 2.0. |
| `outline` | Not ported. The editor operation is outside the parse contract (§2). |

The reader keeps the open block structures on an explicit stack, and resolving references and measuring the
result run on one too. Neither the most deeply nested document the byte limit allows nor references that nest values
far beyond the depth limit approach Python's recursion limit, which the package never changes.

## Conformance and tests

The corpus runner executes every Lima 2.1 case through a probe of this package, as text and as UTF-8 bytes, in both
strict settings and as called, and compares values, selected errors and warnings. Calls that only JavaScript can
express, such as option accessors or array holes, are listed with the reason Python cannot express them. A
differential run compares the package with the TypeScript reference on generated documents. [Probe
protocol](https://github.com/limaformat/lima/blob/main/corpus/lima-2/protocol.md)

From `python/`, run the package's own tests with `python -m pytest`. From `corpus/runner/`, run
`bun src/lima-2.ts --probe python3 ../../python/tests/probe.py` for the corpus and
`bun src/lima-2/differential.ts --probe python3 ../../python/tests/probe.py` for the differential.

[ISC license](https://github.com/limaformat/lima/blob/main/python/LICENSE) · [Unicode license of the key tables](https://github.com/limaformat/lima/blob/main/python/LICENSE-UNICODE)
