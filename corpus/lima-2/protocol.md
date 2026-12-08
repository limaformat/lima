# Running the corpus through a probe

The runner executes every Lima 2.0 case, including the specification's example rows, against any implementation
through a small probe program of that implementation. The probe reads one JSON request per line on standard
input and writes one JSON response per line on standard output, in request order. Both streams are UTF-8 with
LF line ends. A probe may answer each line as it arrives or after reading all of them. The TypeScript reference
runs through the same protocol. [TypeScript probe](../runner/src/lima-2/typescript-probe.ts) ·
[Python probe](../../python/tests/probe.py) · [Runner](../runner/src/lima-2/protocol.ts)

From `corpus/runner`, run `bun src/lima-2.ts --probe <command> [arguments...]`. It prints the declined calls and
every failure and exits 1 on any failure.

## Requests

Each case gives one request per mode: strict, non-strict and as called, as `expect` specifies. A case with
`rawBytes` gives each request twice, once with `text` and once with `bytes`.

| Member | Meaning |
| --- | --- |
| `id` | The case ID. The response repeats it. |
| `entry` | `parse`, `parseCore` or `parseReferences`. |
| `text` | The document as a host string. JSON escapes let it hold a lone surrogate. `null` passes the host's null value, a call error. |
| `bytes` | Instead of `text`: the document as hexadecimal bytes, possibly ill-formed UTF-8. |
| `options` | The case's options in the typed JSON of the [corpus README](README.md), with JavaScript option names. Absent: the call has no options argument. |
| `hostOptions` | Instead of `options`: a named host fixture or printed JavaScript expression from the corpus README. |
| `inheritedMode` | A `mode` member the options object inherits during the call. |
| `strict` | `true` or `false`: supply this strictness and a warning callback in addition to the options. Absent: call with the options as supplied and no callback. |

In partials, the `int` and `float` markers give the numeric kind, and an unmarked JSON number supplies a float.

## Responses

| Response | When |
| --- | --- |
| `{"id", "result", "warnings"}` | The call returned a mapping. |
| `{"id", "error", "warnings"}` | The call raised a Lima diagnostic. |
| `{"id", "callError", "warnings"}` | The call raised the host's argument error. `callError` is its message. |
| `{"id", "hostOnly"}` | The host cannot express this call. `hostOnly` gives the reason. |
| `{"id", "exception"}` | Anything else, such as an unexpected exception or a result outside the binding's representation. Always a failure. |

`result` is the returned mapping in the corpus's typed JSON. A JSON number is a safe integer. A float is
`{"$type": "float", "value": n}` and an instant `{"$type": "instant", "value": "YYYY-MM-DDTHH:MM:SSZ"}`.
A nested mapping with a `$type` member is wrapped as `{"$type": "mapping", "value": {…}}`. The root lists its
members directly. `error` and each warning are objects with `code`, `message` and every §10 field that applies:
`line`, `column`, `token`, `key`, `partial` and `path`. Warnings are listed in delivery order, and as called no
callback receives them.

## Comparison

The runner compares the fields of each diagnostic and the warning list exactly, and a result by value: mappings
without order, numbers with their kind, instants by time. It checks that each message describes its subject,
as the corpus README specifies. A probe may decline a call only when its host cannot express the call's
representation: a call expecting a call error, a host fixture, an inherited option, a document given as bytes
or holding a lone surrogate, a `null` text or option, a `host-number` or `host-date` partial, or the deprecated
`parseReferences`. The runner lists each declined call with its reason.

## Differential run

`bun src/lima-2/differential.ts [--seeds 13,37] [--documents N] --probe <command> [arguments...]` sends the same
generated documents to the TypeScript probe and the given one and compares value, selected error and warnings,
leaving out messages. The documents come from the YAML claim test's generator, followed by entries with
references and a set of typed partials. Each document is read by `parse` and `parseCore`, strict and non-strict.
The gate runs 2,000 documents for each of four seeds.
