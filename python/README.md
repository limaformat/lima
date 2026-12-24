# limaformat

**YAML front matter, without surprises.**
Lima reads your YAML front matter the way YAML does — or tells you why not.
References (`${…}`, with `$$` for a literal `$`), partials (`$(…)`) and line joins (`^^`) are Lima's own additions on top.
Quoted values interpolate source references and keep the result as text.
Not every difference from YAML has a diagnostic: for `"x: |\n  a"`, a `|` body that ends the input without a line
break, Lima returns `"a\n"` where YAML 1.2.2 gives `"a"`. [Differences from the YAML baseline](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md#11-versions-and-the-yaml-boundary)

`limaformat` implements Lima 2.4, Core and References, in pure Python 3.11 or later with no runtime
dependencies. It is a port of the TypeScript reference, module by module, and passes every case of the
Lima 2.4 conformance corpus that Python can express. [Specification](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md) ·
[Corpus](https://github.com/limaformat/lima/tree/main/corpus/lima-2) ·
[TypeScript package](https://github.com/limaformat/lima/tree/main/js)

## Install and parse

Install with `pip install limaformat`. Pass the text **between** the front matter fences.
[`split_front_matter`](https://github.com/limaformat/lima/blob/main/python/README.md#front-matter-fences) finds them
in a Markdown file.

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
| `parse(text, *, mode="references", partials=<omitted>, strict=True, on_warning=None)` | All keyword-only | A lone unquoted reference copies its value. Quoted values always interpolate to text. `mode="core"` reads Core. |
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

## Write canonical Core

```python
from datetime import datetime, timezone
from limaformat import CoreNumber, stringify_core

text = stringify_core({
    'title': 'Field notes',
    'scale': CoreNumber('float', 1),
    'published': datetime(2026, 12, 7, tzinfo=timezone.utc),
})
assert text == 'title: Field notes\nscale: 1.0\npublished: 2026-12-07\n'
```

`stringify_core` accepts one `dict` with `str` keys as a positional argument, with the exact native value types
listed above. It preserves insertion order at every level. Integers and floats keep their kinds, so `1.0` writes
`1.0`. Use `CoreNumber('int', value)` or `CoreNumber('float', value)` to supply a numeric kind explicitly. Both
kinds normalize signed zero. Instants must be timezone-aware and land on a whole second in UTC. The writer refuses
cycles, direct sequences inside sequences and values outside the Core limits.

An empty root writes `''`. Other documents end with LF and are ready to place between front matter fences. The same
ordered, typed value produces the same canonical bytes across patch versions; until the language is declared stable,
a minor version may change them. A wrong call raises `TypeError`.
`CoreWriteError` carries `code` (`INVALID_VALUE` or `RESOURCE_LIMIT`), `message` and a `path` of string keys and integer
indices. The root path is `[]`. [Canonical Core writing](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md#13-canonical-core-writing)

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

## Front matter fences

```python
from limaformat import parse_core, split_front_matter

split = split_front_matter('---\ntitle: Field notes\n---\n# Field notes\n')
if split.kind == 'present':
    page = parse_core(split.document)
    # page['title'] == 'Field notes'. split.body == '# Field notes\n'.
```

`split_front_matter(text)` splits a Markdown file as the [front matter fences](https://github.com/limaformat/lima/blob/main/docs/front-matter-fences.md)
companion specifies. The first line opens when it is three hyphens and optional spaces or tabs, after one optional
byte order mark. The next line of three hyphens and optional spaces or tabs closes: a byte order mark is passed over
on the first line only. Lines end at CRLF, CR or LF, and at none of the other characters `str.splitlines()` takes.
The result is a frozen dataclass of one of three classes, each with its `kind`. `FrontMatterSplit` is their union.

| Class | `kind` | Fields |
| --- | --- | --- |
| `FrontMatterNone` | `'none'` | `body`, the whole input. The first line does not open. |
| `FrontMatterPresent` | `'present'` | `document` and `body`, `document_start_line` (always 2), and the zero-based offsets `document_start`, `document_end` (exclusive) and `body_start`. |
| `FrontMatterMalformed` | `'malformed'` | `finding`, a `FrontMatterFinding` with `id` `'frontmatter/unclosed'`, the one-based `line` and code-point `column` of the opener's first hyphen, and a `hint`. No line closes. |

The offsets count code points, the indices of the `str` passed in, so for a plain `str`
`text[split.document_start:split.document_end]` is `split.document`. The document keeps the line break before the
closing fence, which a `|` or `>` body at its end reads. A diagnostic at `line` of the document is at line
`document_start_line + line - 1` of the file, in the same column. The split neither checks nor changes the text.

`text` must be a `str`, and anything else, `bytes` among them, raises `TypeError`. A `str` subclass is read as the
plain `str` of its characters, without its own methods, and the results hold plain `str` values. Read a file with
`open(path, encoding='utf-8', newline='')`: the `utf-8` codec keeps a leading byte order mark as U+FEFF, which the
companion requires and `utf-8-sig` would drop, and `newline=''` keeps the line breaks that Python would otherwise turn
into LF, so that the body and the offsets are those of the file.

## python-frontmatter

A project that reads front matter with [python-frontmatter](https://pypi.org/project/python-frontmatter/) reads and
writes Lima through the same calls with `handler=LimaHandler()`. Install both, `pip install limaformat
python-frontmatter`: the handler does not import python-frontmatter, and `limaformat` keeps no runtime dependency. The
tests run it through python-frontmatter 1.3.0.

```python
import frontmatter
from limaformat import LimaHandler

# notes.md holds '---\ntitle: Field notes\ncountry: NO\nbyline: ${title} by Ada\n---\n\n# Field notes'.
post = frontmatter.load('notes.md', handler=LimaHandler())
assert post['country'] == 'NO'  # python-frontmatter's YAML handler reads False
assert post['byline'] == '${title} by Ada'  # Core keeps the reference as written

post['draft'] = False
# The post keeps its handler. Canonical Core quotes "NO", which YAML then reads as a string too.
assert frontmatter.dumps(post) == (
    '---\ntitle: Field notes\ncountry: "NO"\nbyline: ${title} by Ada\ndraft: false\n---\n\n# Field notes')
```

`LimaHandler(*, mode="core", partials=<omitted>, strict=True, on_warning=None)` reads each front matter with `parse`
and these options. A wrong option raises when the handler is made. Three decisions show:

- **Core by default.** python-frontmatter loads, changes and dumps a post, and strict Core reads the canonical text that
  `dumps` writes back to the value written (§13). A load and a dump keep each value as it was read, its `${…}`, `$(…)`
  and `$$` spellings included. `LimaHandler(mode="references", partials=…)` resolves references and partials, and
  `dumps` then writes the resolved values: `${title}` is gone from the file, and `$$$$10`, read as `$$10`, is written
  `$$10` and reads `$10` next time.
- **Values read as Lima reads them.** `country: NO` is the string `'NO'`, where python-frontmatter's YAML handler
  reads `False`, and `published: 2026-12-07` is a UTC `datetime`, where it reads a `date`. A refused document raises
  `LimaError`. Its line 1 is the first line after the opening fence.
- **An unclosed fence raises.** An opening `---` that no line closes raises `FrontMatterError`, whose `finding` is the
  `FrontMatterFinding` `frontmatter/unclosed`. The error is no `ValueError`, which python-frontmatter takes from a
  handler for a file without front matter. The YAML handler returns a file without a closing line as content, and it
  takes more lines as fences, such as four hyphens; a fence of Lima is `---` with optional spaces or tabs. A file whose
  first line is no fence is content with the caller's defaults.

The fences are those of `split_front_matter`, in the text python-frontmatter passes on: it turns CRLF into LF and strips
the whitespace around the file first. So `'\n---\nx: 1\n---'` has front matter through `frontmatter.loads`, where
`split_front_matter` finds none in the text as it is. `frontmatter.dumps` and `dump` write the metadata with
`stringify_core` between the fences, in python-frontmatter's layout, which strips the whitespace around the text.
`start_delimiter` and `end_delimiter` replace the fences, and any other keyword that python-frontmatter passes on to the
handler raises `TypeError`. A value that Core cannot hold, such as the `date` the YAML handler reads, raises
`CoreWriteError`.

python-frontmatter's `load` and `loads` pass the metadata to its `Post` as keyword arguments, so a key that names a
parameter of `Post` (`content`, `handler`, `self`) raises `TypeError` there, with any handler. `frontmatter.parse(text,
handler=LimaHandler())` returns the metadata and the content of such a file.

python-frontmatter types its `handler` parameter as its `BaseHandler`, which `LimaHandler` does not subclass, so a
type checker reports `handler=LimaHandler()`. python-frontmatter only calls the handler's methods: ignore the report
at the call.

`lima check` reports what Lima refuses or reads differently in the front matter of Markdown files. In a Python
project its [pre-commit hook](https://github.com/limaformat/lima/blob/main/cli/README.md#pre-commit) runs it without
installing Node.js by hand: pre-commit installs the command and its Node.js into an environment of its own.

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

The corpus runner executes every Lima 2.4 case through a probe of this package, as text and as UTF-8 bytes, in both
strict settings and as called, and compares values, selected errors and warnings. Calls that only JavaScript can
express, such as option accessors or array holes, are listed with the reason Python cannot express them. A
differential run compares the package with the TypeScript reference on generated documents. The same probe splits
every case of the front matter fences suite, and a differential run of the split compares it with the TypeScript
reference on generated Markdown files. [Probe
protocol](https://github.com/limaformat/lima/blob/main/corpus/lima-2/protocol.md)

From `python/`, run the package's own tests with `python -m pytest`. From `corpus/runner/`, run
`bun src/lima-2.ts --probe python3 ../../python/tests/probe.py` for the corpus,
`bun src/lima-2/differential.ts --probe python3 ../../python/tests/probe.py` for the differential,
`bun src/front-matter.ts --probe python3 ../../python/tests/probe.py` for the fences suite and
`bun src/front-matter-differential.ts --probe python3 ../../python/tests/probe.py` for the differential of the split.

From `python/` in a repository checkout, `python bench/vs_yaml.py` compares the reading speed of strict Core
(`parse_core`) with PyYAML 6.0.5, `yaml.load` with `CSafeLoader` (libyaml) and with `SafeLoader` (pure Python), on the
six documents of the Go, TypeScript and Rust comparisons; `--json` prints JSON. PyYAML is no dependency of the package:
install it first, `pip install pyyaml==6.0.5` in a virtual environment. Before timing the benchmark checks that every
reader accepts each document and that each YAML value equals Lima's. It prints each reader's median and p95 and Lima's
speed as a multiple of each YAML reader's. The package does not hold it. Run it on an idle machine: numbers from a
virtual machine are not numbers to publish.
[Benchmarks](https://github.com/limaformat/lima/blob/main/go/bench/README.md)

[ISC license](https://github.com/limaformat/lima/blob/main/python/LICENSE) · [Unicode license of the key tables](https://github.com/limaformat/lima/blob/main/python/LICENSE-UNICODE)
