# Running the corpus through a probe

The runner executes every Lima 2.1 case, including the specification's example rows, against any implementation
through a small probe program of that implementation. The probe reads one JSON request per line on standard
input and writes one JSON response per line on standard output, in request order. Both streams are UTF-8 with
LF line ends. A probe may answer each line as it arrives or after reading all of them. The TypeScript reference
runs through the same protocol. [TypeScript probe](../runner/src/lima-2/typescript-probe.ts) ·
[Python probe](../../python/tests/probe.py) · [Rust probe](../../rust/examples/probe.rs) ·
[Go probe](../../go/internal/probe/main.go) · [Runner](../runner/src/lima-2/protocol.ts)

From `corpus/runner`, run `bun src/lima-2.ts --probe <command> [arguments...]`. It lists the calls the binding
cannot express and every failure, and exits 1 on any failure.

## Capabilities

The runner first sends `{"id": "capabilities", "capabilities": true}` and expects
`{"id": "capabilities", "capabilities": {...}}`. The object maps each feature below to `true`, or to the reason the
binding cannot express it. The runner sends only calls whose features are all `true` and lists the others with
their reasons. A call needing a feature the probe does not declare stops the run.

| Feature | A call needs it when |
| --- | --- |
| `bytes` | The document is given as bytes. |
| `lone-surrogate` | The document, an option name or value, a partial name, a key or a string holds a lone surrogate: the request has a `code-units` value. |
| `null-text` | The document is the host's null value, a call error. |
| `parseReferences` | The entry point is the deprecated alias. |
| `host:<expression>` | The options are a named host fixture or printed expression from the [corpus README](README.md). |
| `inherited-option` | The options object inherits a `mode` member. |
| `unknown-option` | An option is not declared for the entry point. |
| `unknown-option:<name>` | The unknown option has that name. A probe declares this only to decline a name its binding cannot pass as unknown, such as the native spelling of a declared option; for every other name `unknown-option` decides. |
| `null:<option>` | A declared option is `null`. |
| `mistyped:<option>` | A declared option has another type: `onWarning` always, as JSON holds no function. |
| `invalid-mode` | The mode is a string other than `references` and `core`. |
| `core-partials` | The mode is `core` and `partials` is a mapping, a call error. |
| `host-number:<value>`, `host-date:<value>` | A partial holds that host value. |

The features describe the call the binding makes. With `strict` in the request, the binding supplies that
strictness and a warning callback, so the request leaves out any `strict` and `onWarning` options the case gives.

## Values

Every value in a request or a result names its type, at every level, as
[toml-test](https://github.com/toml-lang/toml-test)'s tagged JSON does. No member name has a meaning of its own, so
nothing needs escaping.

| Value | Wire form |
| --- | --- |
| Mapping | `{"type": "mapping", "value": [[key, value], ...]}`. Each key is a `string` or `code-units` value. Keys are distinct and their order has no meaning. |
| Sequence | `{"type": "sequence", "value": [value, ...]}` |
| String | `{"type": "string", "value": "…"}`, for well-formed text |
| Text that is not well-formed | `{"type": "code-units", "value": "<hex>"}`, four lowercase hexadecimal digits per UTF-16 code unit |
| Integer | `{"type": "int", "value": "n"}`, the decimal spelling of an integer within ±(2⁵³ − 1): no sign for zero or a positive integer, no leading zero. It is text so that no decoder rounds it. |
| Float | `{"type": "float", "value": n}`, a finite number. A decoder rounds it correctly to binary64; Rust's `serde_json` does so only with its `float_roundtrip` feature. |
| Instant | `{"type": "instant", "value": "YYYY-MM-DDTHH:MM:SSZ"}`, whole seconds in UTC, years 0001 to 9999 |
| Boolean | `{"type": "bool", "value": true}` |
| Null | `{"type": "null"}` |
| Exceptional host value, in a call only | `{"type": "host-number", "value": "nan"}` for `nan`, `infinity`, `-infinity` or `-0`, and `{"type": "host-date", "value": "invalid"}` for `invalid`, `year-underflow` or `year-overflow`, as the [corpus README](README.md) describes them |

A string is `code-units` exactly when it is not well-formed, so every JSON decoder reads every request intact. A
case writes each number of its options with an `int` or a `float` marker, which the runner decodes into these forms
([Numbers](README.md#numbers)). No request or response nests JSON arrays
and objects more than 64 deep: common decoders bound their recursion, serde_json's default at 128. A case that needs
deeper input supplies it through a named host fixture.

## Requests

Each case gives one call per mode: strict, non-strict and as called, as `expect` specifies. A binding with `bytes`
also reads each well-formed document as its UTF-8 bytes, and a case's `rawBytes` instead of them.

| Member | Meaning |
| --- | --- |
| `id` | Unique in a run. The response repeats it. |
| `entry` | `parse`, `parseCore` or `parseReferences`. |
| `text` | The document: a `string`, a `code-units` or a `null` value. |
| `bytes` | Instead of `text`: the document as hexadecimal bytes, possibly ill-formed UTF-8. |
| `options` | The options, a mapping from option names, with JavaScript spellings, to their values. Absent: the call has no options argument. |
| `hostOptions` | Instead of `options`: the named host fixture or printed expression. |
| `inheritedMode` | A `mode` member the options object inherits during the call, a string value. |
| `strict` | `true` or `false`: supply this strictness and a warning callback in addition to the options. Absent: call with the options as supplied and no callback. |

## Responses

| Response | When |
| --- | --- |
| `{"id", "result", "warnings"}` | The call returned a mapping. |
| `{"id", "error", "warnings"}` | The call raised a Lima diagnostic. |
| `{"id", "callError", "warnings"}` | The call raised the host's argument error. `callError` is its message. |
| `{"id", "exception"}` | Anything else, such as an unexpected exception or a result outside the binding's representation. Always a failure. |

`result` is the returned mapping as a tagged value and `callError` a tagged string. `error` and each warning are
objects with `code`, `message` and every §10 field that applies: `line`, `column`, `token`, `key`, `partial` and
`path`. Each member is a tagged value: the code, message and text fields strings, the line and column integers. An
absent field is omitted. Warnings are listed in delivery order, and as called no callback receives them. A result or
a field holds text that is not well-formed only for a call that supplied some. `message` and `callError` carry the
binding's own text: the runner shows it with a failure and never compares it. `exception` is the probe's own
report, plain text.

## Comparison

The runner decodes the output as strict UTF-8 and checks each response on its own before comparing anything: it
must name each member of an object once, repeat its request's `id`, have exactly one of the forms above, and be
tagged and valid at every level. The capabilities response holds exactly its `id` and `capabilities`. A
malformed response fails the run. Every response then passes the common checks: it is no exception, and text that is
not well-formed comes back in a result or a field only from a call that supplied some. The runner compares the code
and fields of each diagnostic and the warning list exactly, a call error by its being one, and a result by value:
mapping entries in any order, strings by their code units, and numbers with their kind. It does not compare message
text, as toml-test and the YAML test suite do not. §10 of the specification requires a message to name its subject,
and each binding's own tests check that.

## Differential run

`bun src/lima-2/differential.ts [--seeds 13,37] [--documents N] --probe <command> [arguments...]` sends the same
generated documents to the TypeScript probe and the given one and compares value, selected error and warnings,
leaving out messages. Each side's responses are checked as in the corpus run: a malformed one fails the run, and one
that fails the common checks, an exception included, is a difference. The documents come from the YAML claim test's
generator, followed by entries with references, as many again from a generator that combines wide whitespace with
comments, quotes, closers, keys, items and block scalars, and as many again from the grammar that non-strict Lima
shares with YAML: folded block scalars, loose date-times and implicit pairs. Each has a set of typed partials and
needs no feature above. Each document is read by `parse` and `parseCore`, strict and non-strict. The gate runs 2,000
documents of each kind for each of four seeds.
