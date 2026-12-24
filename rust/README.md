# lima

[![crates.io version](https://img.shields.io/crates/v/lima.svg)](https://crates.io/crates/lima)

**YAML front matter, without surprises.**
Lima reads your YAML front matter the way YAML does — or tells you why not.
References (`${…}`, with `$$` for a literal `$`), partials (`$(…)`) and line joins (`^^`) are Lima's own additions on top.
Quoted values interpolate source references and keep the result as text.
Not every difference from YAML has a diagnostic: for `"x: |\n  a"`, a `|` body that ends the input without a line
break, Lima returns `"a\n"` where YAML 1.2.2 gives `"a"`. [Differences from the YAML baseline](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md#11-versions-and-the-yaml-boundary)

The name stands for *LIMA Is Metadata Annotation*.

This crate implements Lima <!-- facts:language.version -->2.4.0<!-- /facts -->, Core and References, in safe Rust with <!-- facts:packages.runtime_dependencies_by_package.rust -->0<!-- /facts --> runtime
dependencies. It is a port of the TypeScript reference, module by module, and passes every case of the Lima 2.4
conformance corpus that Rust can express. [Specification](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md) ·
[Corpus](https://github.com/limaformat/lima/tree/main/corpus/lima-2) ·
[TypeScript package](https://github.com/limaformat/lima/tree/main/js)

Release 0.9.0, the last before this one, implemented the earlier Core 1.3 and References 2.1 specifications, and the
[changelog](https://github.com/limaformat/lima/blob/main/rust/CHANGELOG.md) lists what changed for its callers.

## Install and parse

Install with `cargo add lima`. Pass the text **between** the front matter fences.
[`split_front_matter`](#front-matter-fences) finds them in a Markdown file.

```rust
use lima::{parse, parse_core, CoreOptions, Instant, Mapping, ParseMode, ParseOptions, Value};

let text = "title: Field notes\npublished: 2026-12-07\nbyline: ${title} by $(author)";
let partials = Mapping::from([("author".to_owned(), Value::from("Ada"))]);
let mode = ParseMode::References { partials: Some(&partials) };
let page = parse(text, ParseOptions { mode, ..Default::default() })?;
assert_eq!(page.get("byline").and_then(Value::as_str), Some("Field notes by Ada"));
assert_eq!(page.get("published"), Some(&Value::Instant(Instant { epoch_seconds: 1_796_601_600 })));

let core = parse_core(text, CoreOptions::default())?;
assert_eq!(core.get("byline").and_then(Value::as_str), Some("${title} by $(author)"));
# Ok::<(), lima::LimaError>(())
```

| Entry point | Options | Reading |
| --- | --- | --- |
| `parse(input, ParseOptions)` | `mode`, `strict`, `on_warning` | A lone unquoted reference copies its value. Quoted values always interpolate to text. `ParseMode::References { partials }` holds the partials. `ParseMode::Core` reads Core and has none. |
| `parse_core(input, CoreOptions)` | `strict`, `on_warning` | Reads Core directly. Token spellings and `$$` stay literal. |

`input` is anything that is `AsRef<[u8]>`: a `&str` or `String`, or bytes that are read as strict UTF-8. A byte order
mark stays U+FEFF, as the specification requires. `Default::default()` gives every default of the specification:
the references mode without partials, strict, no callback. `strict: false` applies the specified recoveries and reports each
to `on_warning`: every recovery warns.

## Values

Both entry points return the document's mapping as a `Value::Mapping`.

| Lima | Rust |
| --- | --- |
| Mapping | `Value::Mapping(Mapping)`, where `Mapping` is `BTreeMap<String, Value>` |
| Sequence | `Value::Sequence(Vec<Value>)` |
| String, boolean, null | `Value::String(Arc<str>)`, `Value::Boolean(bool)`, `Value::Null` |
| Integer, float | `Value::Integer(i64)` within ±(2⁵³ − 1) and `Value::Float(f64)`, kept apart |
| UTC instant | `Value::Instant(Instant)`, whose `epoch_seconds: i64` counts whole seconds since the Unix epoch |

`Value::get`, `as_mapping`, `as_sequence` and `as_str` read a value without a `match`. An `Instant` displays in
Lima's own spelling, such as `2026-12-07T00:00:00Z`; converting it to a date type is one call in any date crate.

A string is an `Arc<str>`, which a clone shares and does not copy. In a result, a string and every copy that a
reference made of it (`slug: ${title}`) are one allocation, so a long text that a document copies many times is in
memory once. `Value::from` builds a string from a `&str` or a `String`.

## Errors and warnings

A refused document or partial is an `Err(LimaError)`. `LimaError` implements `std::error::Error`, holds one
`Diagnostic` and dereferences to it. The diagnostic's fields are `code`, `message`, `line`, `column`, `token`, `key`,
`partial` and `path`; a field that does not apply is `None`. `on_warning` receives a `Diagnostic` of the same shape
for each warning, in order. A panic in the callback propagates. Without a callback, warnings go nowhere.

```rust
use lima::{parse, LimaDiagnosticCode, ParseOptions, Value};

let error = parse("a: 1\na: 2", ParseOptions::default()).unwrap_err();
assert_eq!(error.code, LimaDiagnosticCode::DuplicateKey);
assert_eq!((error.line, error.key.as_deref()), (Some(2), Some("a")));
assert_eq!(error.to_string(), "duplicate key: \"a\" at line 2");

let mut warnings = Vec::new();
let options =
    ParseOptions { strict: false, on_warning: Some(Box::new(|warning| warnings.push(warning))), ..Default::default() };
let value = parse("a: 1\na: 2", options)?;
assert_eq!(value.get("a"), Some(&Value::Integer(2)));
assert_eq!(warnings.len(), 1);
# Ok::<(), lima::LimaError>(())
```

`LimaDiagnosticCode::as_str` gives a code as the specification spells it, such as `DUPLICATE_KEY`. A message names
its subject and, where the specification has one, a hint at what to write instead. Its wording is the crate's own and
may change between releases; the code and the other fields are the contract.

## Writing Core front matter

Use `stringify_core` to write the YAML-compatible Core document that goes between the front matter fences.
To keep the order of the keys, pass ordered pairs as an `OrderedMapping`. A plain `BTreeMap` is written in
ascending Unicode code-point order. Choose either form at each mapping level.

```rust
use lima::{stringify_core, CoreMapping, OrderedMapping, Value};

let pairs: OrderedMapping<'_> = vec![
    ("title".into(), Value::from("Notes").into()),
    ("draft".into(), Value::Boolean(false).into()),
];
let document = stringify_core(CoreMapping::Ordered(&pairs))?;
assert_eq!(document, "title: Notes\ndraft: false\n");
# Ok::<(), lima::CoreWriteError>(())
```

Pass the reader's mapping to `CoreMapping::Native` to borrow the existing tree. Use `CoreMapping::Sorted`
for a `BTreeMap<String, CoreValue>` that can include ordered pairs below the root. Every `CoreWriteError`
has a code, message and path.

## Front matter fences

```rust
use lima::{parse_core, split_front_matter, CoreOptions, FrontMatterSplit, Value};

let file = "---\ntitle: Field notes\n---\n# Field notes\n";
let FrontMatterSplit::Present { document, body, .. } = split_front_matter(file) else {
    panic!("the file has front matter");
};
let page = parse_core(document, CoreOptions::default())?;
assert_eq!(page.get("title").and_then(Value::as_str), Some("Field notes"));
assert_eq!(body, "# Field notes\n");
# Ok::<(), lima::LimaError>(())
```

`split_front_matter(input)` splits a Markdown file as the [front matter fences](https://github.com/limaformat/lima/blob/main/docs/front-matter-fences.md)
companion specifies. The first line opens when it is three hyphens and optional spaces or tabs, after one optional
byte order mark. The next line of three hyphens and optional spaces or tabs closes: a byte order mark is passed over
on the first line only. Lines end at CRLF, CR, LF or the end of the input. The result is a `FrontMatterSplit` that
borrows the input, one of three variants:

| Variant | Fields |
| --- | --- |
| `None` | `body`, the whole input. The first line does not open. |
| `Present` | `document` and `body`, `document_start_line` (always 2), and the zero-based offsets `document_start`, `document_end` (exclusive) and `body_start`. An offset counts UTF-8 bytes and lies on a character boundary, so `&input[document_start..document_end]` is the document. |
| `Malformed` | `finding`, a `FrontMatterFinding` with `id` `"frontmatter/unclosed"`, the one-based `line` and code-point `column` of the opener's first hyphen, and a `hint`. No line closes. |

The document keeps the line break before the closing fence, which a `|` or `>` body at its end reads. A diagnostic
at `line` of the document is at line `document_start_line + line - 1` of the file, in the same column. The input is a
`&str`, so the split has no call error: bytes, which `parse` reads, do not compile here. Decode a file first;
`std::str::from_utf8` keeps a byte order mark as U+FEFF, which the opening fence may follow.

## Partials

A partial is a `Value`, and the partial set is a `Mapping` that `ParseMode::References` borrows. All partials are
validated and copied in code point order before the document is read, including unused entries. Integers stay
integers through copies and interpolate in base ten. Floats interpolate in ECMAScript's notation (§9.3), so `1e21`
reads `1e21` and `1e20` reads `100000000000000000000`. Refused are a float that is not finite, an integer outside
±(2⁵³ − 1), an instant outside the years 0001 through 9999, a sequence directly inside a sequence, and anything over
a limit of §7.

A refused partial is an `INVALID_PARTIAL` error in both strict settings. It has no place in the document, so no
`line`. Which of `partial` and `path` it carries depends on what failed (§10):

| What failed | `partial` | `path` |
| --- | --- | --- |
| The set: more than 128 partials, or more than 4,096 nodes in all partials together | `None` | `None` |
| A name: not a `partial-name` of the grammar (§8), or longer than 128 code points | The name as supplied | `None` |
| A value inside a partial: anything else | The partial's name | The path of the value, such as `p.list[2]` |

All names are checked before any value. A path starts with the partial's name and continues with `.key` for a member
and `[index]` for an element. A key that is too long is reported at the path of the mapping that holds it, and a value
nested deeper than 16 at the first mapping or sequence beyond that depth. Every mapping and sequence is a node
itself, so a partial of 4,096 elements is one node over the budget.

```rust
use lima::{parse, LimaDiagnosticCode, Mapping, ParseMode, ParseOptions, Value};

let refused = |name: &str, value: Value| {
    let partials = Mapping::from([(name.to_owned(), value)]);
    let mode = ParseMode::References { partials: Some(&partials) };
    let error = parse("", ParseOptions { mode, ..Default::default() }).unwrap_err().into_diagnostic();
    assert_eq!((error.code, error.line), (LimaDiagnosticCode::InvalidPartial, None));
    (error.partial, error.path)
};
// The set: the sequence and its 4,096 elements are 4,097 nodes.
assert_eq!(refused("p", Value::Sequence(vec![Value::Null; 4096])), (None, None));
// A name: a dot starts a path, so it is no character of a name.
assert_eq!(refused("p.q", Value::Null), (Some("p.q".to_owned()), None));
// A value: the second element of the member `list`.
let list = Value::Sequence(vec![Value::Integer(1), Value::Float(f64::NAN)]);
let partial = Value::Mapping(Mapping::from([("list".to_owned(), list)]));
assert_eq!(refused("p", partial), (Some("p".to_owned()), Some("p.list[1]".to_owned())));
```

## Where Rust decides

The specification leaves these to the binding (§2).

| Choice | Rust's reading |
| --- | --- |
| Names | `parse_core` and `on_warning` in snake case. |
| Options | One struct per entry point, passed by value. Its `Default` gives every default; `strict` is a `bool` that defaults to `true`. A struct has no unknown, inherited or mistyped members, so those call errors of §2 cannot be written. |
| Call error | The compiler enforces both call contracts. Partials belong to `ParseMode::References`, and `stringify_core` takes a `CoreMapping` root. |
| Error mechanism | `Result<Value, LimaError>`. An error and a warning are the same `Diagnostic`. |
| Text | `&str` is UTF-8 by construction, so only bytes can be ill-formed: `INVALID_DOCUMENT` at their physical line. Lengths and columns count code points, as §1 does. |
| Mappings | A `BTreeMap`, so members are in the order of their keys by code point and not in the order of the document. A mapping's order has no meaning in Lima (§1). |
| Host values | The same `Value` as a result. Rust values have no accessors, holes, cycles or keys that are not strings, so those checks of §8.1 have nothing to inspect. An instant is whole seconds already. |
| `parse_references` | Kept as a deprecated alias of `parse`, as §2 requires of a binding that offered it before Lima 2.0. |
| `outline` | Not ported. The editor operation is outside the parse contract (§2). |

The reader keeps the open block structures on an explicit stack and releases a value without recursion, so the most
deeply nested document the byte limit allows uses no more of the thread's stack than a flat one. Resolving references
recurses, bounded by the depth and edge limits of §7: the deepest case needs less than 100 KiB of stack in an
optimised build on x86-64 and about 350 KiB in an unoptimised one. The crate has no `unsafe` code.

## Conformance and tests

The corpus runner executes every Lima 2.4 case through a probe of this crate (`examples/probe.rs`), as text and as
UTF-8 bytes, in both strict settings and as called, and compares values, selected errors and warnings. Calls that
only JavaScript can express, such as option accessors or array holes, are listed with the reason Rust cannot express
them. A differential run compares the crate with the TypeScript reference on generated documents. The cases of the
front matter fences and a differential run of the split go through the same probe, which converts the byte offsets of
a split to lines and columns on its own. [Probe
protocol](https://github.com/limaformat/lima/blob/main/corpus/lima-2/protocol.md)

From `rust/`, run the crate's own tests with `cargo test`. From `corpus/runner/`, run the corpus and the
differential:

```sh
bun src/lima-2.ts --probe cargo run --quiet --locked --manifest-path ../../rust/Cargo.toml --example probe
bun src/lima-2/differential.ts --probe cargo run --quiet --locked --manifest-path ../../rust/Cargo.toml --example probe
bun src/front-matter.ts --probe cargo run --quiet --locked --manifest-path ../../rust/Cargo.toml --example probe
bun src/front-matter-differential.ts --probe cargo run --quiet --locked --manifest-path ../../rust/Cargo.toml --example probe
```

`cargo bench --bench cross_language -- --write` measures the Core writer on the six Go and TypeScript YAML
comparison documents. Run it from a repository checkout.

`cargo bench --bench cross_language` measures the scenarios that the TypeScript and Go benchmarks share. It is not
part of the gate.

`cargo bench --bench vs_yaml` compares the reading speed of strict Core with yaml-rust2 0.10.4, as gray_matter 0.3
reads front matter, and serde_yaml 0.9.34, as Zola does, on the same six documents. Before timing it checks that every
reader accepts each document and that each YAML value equals Lima's. It prints each reader's median and p95 and Lima's
speed as a multiple of each YAML reader's; `-- --json` prints JSON. Run it from a repository checkout, on an idle
machine: numbers from a virtual machine are not numbers to publish.
[Benchmarks](https://github.com/limaformat/lima/blob/main/go/bench/README.md)

Migrating existing YAML front matter:
[docs/migrating-from-yaml.md](https://github.com/limaformat/lima/blob/main/docs/migrating-from-yaml.md).
Static site generator integration status:
[docs/integrations.md](https://github.com/limaformat/lima/blob/main/docs/integrations.md).

## License

ISC — see
[LICENSE](https://github.com/limaformat/lima/blob/main/rust/LICENSE) (also
included in this package as `LICENSE`).

The tables of the key grammar in `src/unicode_key_table.rs` are generated from
the Unicode Character Database, which is under the Unicode License v3 — see
[LICENSE-UNICODE](https://github.com/limaformat/lima/blob/main/rust/LICENSE-UNICODE)
(also included in this package as `LICENSE-UNICODE`).
