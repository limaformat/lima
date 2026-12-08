# Running the corpus through a probe

The runner executes every Lima 2.0 case, including the specification's example rows, against any implementation
through a small probe program of that implementation. The probe reads one JSON request per line on standard
input and writes one JSON response per line on standard output, in request order. Both streams are UTF-8 with
LF line ends. A probe may answer each line as it arrives or after reading all of them. The TypeScript reference
runs through the same protocol. [TypeScript probe](../runner/src/lima-2/typescript-probe.ts) ·
[Python probe](../../python/tests/probe.py) · [Runner](../runner/src/lima-2/protocol.ts)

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
| `lone-surrogate` | The document, a partial name, a key or a string value holds a lone surrogate. |
| `null-text` | The document is the host's null value, a call error. |
| `parseReferences` | The entry point is the deprecated alias. |
| `host:<expression>` | The options are a named host fixture or printed expression from the [corpus README](README.md). |
| `inherited-option` | The options object inherits a `mode` member. |
| `unknown-option` | An option is not declared for the entry point. |
| `null:<option>` | A declared option is `null`. |
| `mistyped:<option>` | A declared option has another type: `onWarning` always, as JSON holds no function. |
| `invalid-mode` | The mode is a string other than `references` and `core`. |
| `host-number:<value>`, `host-date:<value>` | A partial holds that host marker. |

## Requests

Each case gives one call per mode: strict, non-strict and as called, as `expect` specifies. A binding with `bytes`
also reads each well-formed document as its UTF-8 bytes, and a case's `rawBytes` instead of them.

| Member | Meaning |
| --- | --- |
| `id` | Unique in a run. The response repeats it. |
| `entry` | `parse`, `parseCore` or `parseReferences`. |
| `text` | The document as a host string, or `null`. |
| `bytes` | Instead of `text`: the document as hexadecimal bytes, possibly ill-formed UTF-8. |
| `options` | The case's options in the typed JSON of the [corpus README](README.md), with JavaScript option names. Absent: the call has no options argument. |
| `hostOptions` | Instead of `options`: the named host fixture or printed expression. |
| `inheritedMode` | A `mode` member the options object inherits during the call. |
| `strict` | `true` or `false`: supply this strictness and a warning callback in addition to the options. Absent: call with the options as supplied and no callback. |

In partials, the `int` and `float` markers give the numeric kind, and an unmarked JSON number supplies a float.
Every JSON string in a request is well-formed. A string that is not is sent as
`{"$type": "code-units", "value": "<hex>"}`, four lowercase hexadecimal digits per UTF-16 code unit, as `text`,
as a partial string or as a key. A mapping with such a key becomes `{"$type": "entries", "value": [[key, value], ...]}`.

## Responses

| Response | When |
| --- | --- |
| `{"id", "result", "warnings"}` | The call returned a mapping. |
| `{"id", "error", "warnings"}` | The call raised a Lima diagnostic. |
| `{"id", "callError", "warnings"}` | The call raised the host's argument error. `callError` is its message. |
| `{"id", "exception"}` | Anything else, such as an unexpected exception or a result outside the binding's representation. Always a failure. |

`result` is the returned mapping in the corpus's typed JSON. A JSON number is a safe integer. A float is
`{"$type": "float", "value": n}` and an instant `{"$type": "instant", "value": "YYYY-MM-DDTHH:MM:SSZ"}`.
A nested mapping with a `$type` member is wrapped as `{"$type": "mapping", "value": {…}}`. The root lists its
members directly. `error` and each warning are objects with `code`, `message` and every §10 field that applies:
`line`, `column`, `token`, `key`, `partial` and `path`. An absent field is omitted. Warnings are listed in delivery
order, and as called no callback receives them. A response string holds a lone surrogate only as a JSON escape and
only for a call that supplied one.

## Comparison

The runner decodes the output as strict UTF-8 and requires each response to repeat its request's `id` and to have
exactly one of the forms above. It compares the fields of each diagnostic and the warning list exactly, and a
result by value: mappings without order and apart from sequences, numbers with their kind, and instants by an exact
whole-second UTC spelling that names a real date. It checks that each message describes its subject, as the corpus
README specifies.

## Differential run

`bun src/lima-2/differential.ts [--seeds 13,37] [--documents N] --probe <command> [arguments...]` sends the same
generated documents to the TypeScript probe and the given one and compares value, selected error and warnings,
leaving out messages. An exception on either side is a failure. The documents come from the YAML claim test's
generator, followed by entries with references and a set of typed partials, and need no feature above. Each
document is read by `parse` and `parseCore`, strict and non-strict. The gate runs 2,000 documents for each of four
seeds.
