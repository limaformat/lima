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

The same probe splits a Markdown file at its front matter fences, as the
[companion](../../docs/front-matter-fences.md) says, and `bun src/front-matter.ts --probe <command> [arguments...]`
runs the [fences suite](../front-matter/README.md) through it in the same way
([Splitting at the front matter fences](#splitting-at-the-front-matter-fences)).

## Capabilities

The runner starts the probe once for each batch of requests. It writes the whole batch to standard input and closes
it, and the probe answers every line and exits with status 0. A run is several batches, each in a process of its own,
so a probe keeps nothing from one to the next. A batch without a request starts no process.

The first batch of a run asks what the binding can express. It is one line, `{"id": "capabilities", "capabilities":
true}`, answered by `{"id": "capabilities", "capabilities": {...}}`. No other batch holds that request: a batch of
calls starts with its first call. The differential run of the reader, whose calls need no feature, never sends it.
The object maps each feature below to `true`, or to the reason the binding cannot express it. The runner sends only
calls whose features are all `true` and lists the others with their reasons. A call needing a feature the probe does
not declare stops the run.

| Feature | A call needs it when |
| --- | --- |
| `bytes` | The document is given as bytes. |
| `lone-surrogate` | The document, an option name or value, a partial name, a key or a string holds a lone surrogate: the request has a `code-units` value. |
| `null-text` | The document is the host's null value, a call error. |
| `parseReferences` | The entry point is the deprecated alias. |
| `splitFrontMatter` | The entry point is the split at the front matter fences. |
| `stringifyCore` | The entry point is the canonical Core writer. |
| `host:<expression>` | The options are a named host fixture or printed expression from the [corpus README](README.md). |
| `inherited-option` | The options object inherits a `mode` member. |
| `unknown-option` | An option is not declared for the entry point. |
| `unknown-option:<name>` | The unknown option has that name. A probe declares this only to decline a name its binding cannot pass as unknown, such as the native spelling of a declared option; for every other name `unknown-option` decides. |
| `null:<option>` | A declared option is `null`. |
| `mistyped:<option>` | A declared option has another type: `onWarning` always, as JSON holds no function. |
| `invalid-mode` | The mode is a string other than `references` and `core`. |
| `core-partials` | The mode is `core` and `partials` is a mapping, a call error. |
| `host-number:<value>`, `host-date:<value>` | A partial or writer argument holds that host value. |

The features describe the call the binding makes. With `strict` in the request, the binding supplies that
strictness and a warning callback, so the request leaves out any `strict` and `onWarning` options the case gives.

## Values

Every value in a request or a result names its type, at every level, as
[toml-test](https://github.com/toml-lang/toml-test)'s tagged JSON does. No member name has a meaning of its own, so
nothing needs escaping.

| Value | Wire form |
| --- | --- |
| Mapping | `{"type": "mapping", "value": [[key, value], ...]}`. Each key is a `string` or `code-units` value. Keys are distinct. Their listed order applies to writer requests. |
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

## Splitting at the front matter fences

A split is one more entry point, with its own request and response. Everything else is as above: the capabilities,
the tagged values, the lines and the checks.

A split request has three members: `id`, `entry` as `splitFrontMatter`, and `text`, the whole Markdown file as a
`string` or `code-units` value. It needs the feature `splitFrontMatter`, and `lone-surrogate` where the file holds
one. A binding that does not split declares `splitFrontMatter` with its reason and is sent no such request. It
declares `lone-surrogate` all the same, as a probe declares every feature that a call of a run needs: the
differential run stops at a file with a lone surrogate when the probe declares nothing about them, also where it
would be asked for no split. A `split` answers no other request, and no other form but an exception answers a split
request.

| Response | When |
| --- | --- |
| `{"id", "split"}` | The split returned its result. |
| `{"id", "exception"}` | Anything else. Always a failure. |

`split` is an object with a `kind` and the members of that kind, and no others:

| `kind` | Members |
| --- | --- |
| `none` | `body` |
| `present` | `document`, `body`, `documentStart`, `documentEnd`, `bodyStart` |
| `malformed` | `finding`, an object with `id`, `line` and `column` |

`kind`, `document`, `body` and the finding's `id` are tagged strings. `documentStart`, `documentEnd` and `bodyStart`
are positions: objects with a `line` and a `column`. Each `line` and `column`, also of the finding, is a tagged
integer from 1. A position is what a case of the fences suite writes: a one-based line and a column in Unicode code
points (§4 of the companion), so no response depends on the units of a binding's strings.

A binding gives its boundaries in its own units, such as UTF-16 code units, code points or UTF-8 bytes. Every
binding's probe computes each position of a document and a body from the binding's offset of that boundary, and from
nothing else: the line is one more than the line breaks of the input before the offset, and the column one more than
the code points before it on that line. Before it converts an offset, the probe refuses one that is no offset of the
input, from zero to its length, one that lies between a CR and its LF, and one that lies inside a character: between
the two code units of a surrogate pair where the binding counts UTF-16 code units, or within the bytes of one
character where it counts UTF-8 bytes. Each of these would convert to the position of another offset. The result
also names its document start line (§4 step 1). The probe requires the result to name it and requires it to be the
line computed for `documentStart`; it goes into no position. A refusal is an exception, so a wrong offset never
arrives as the position that was expected. The finding's `line` and `column` are the binding's own.

Every binding's probe checks the result as the binding returned it, before it writes any of it as a response. The
wire cannot show these faults: an integer has one spelling there, and a member that the response leaves out has
none. A failed check is an exception.

- The result holds the members of its kind and no others (§3 of the companion). A `none` result has its body, and
  neither a document nor an offset. A `malformed` result has its finding, and neither a document nor a body. A
  `present` result has its document, its body, the three boundaries and its document start line. Where the type of a
  binding's result has a place for every member, a member of another kind must be empty there.
- The finding holds its identifier, its line, its column and its hint, and nothing else.
- The line and the column of the finding are integers of the binding, from 1. Each offset is an integer of the
  binding, from 0 to the length of the input. Text that spells one of these numbers is refused, not converted.
- The document, the body and the identifier are text of the binding, of its own type for text. A value that the
  response would only write as the same text is refused: in JavaScript, a String object. The probe of a binding whose
  text is bytes compares the document and the body with the input at their offsets before it encodes them, so that no
  change to their bytes hides behind the code units that the wire writes.
- The hint is text that is not empty. The companion requires a finding to carry a hint that asks for a closing `---`
  (§2 step 5), and the response leaves the hint out, so this check is all a run through a probe shows of it. What the
  hint asks for is each binding's own obligation, and its own tests check that.

Each response passes the common checks first: it is no exception, and its document, body and finding's `id` are
well-formed text unless the file was not. The runner then compares a split with its case exactly: the kind, the
document and the body by their code units, each position and the finding. For a case with a `parseCore` reading, it
then sends the document that the probe returned to the same probe's `parseCore`, in each mode of the reading and as
its UTF-8 bytes where the binding reads them, and compares that with the case as it compares a call of the Lima 2.1
suite. The reading shows that the line break before the closing fence reaches the binding's reader. It is decoded as
the case it is, with the document its case expects, before the probe starts, and is then asked of whatever document
came back, so a wrong document is no fault of the case. A wrong document always fails its split. Its reading can
still come out as the case expects: the document of `literal-strip-after-split` reads the same without its last line
break. A reading therefore adds to the comparison of the split and never stands for it. A probe that declares it
cannot split is asked for no reading.

## Writing canonical Core

A writer request has `id`, `entry` as `stringifyCore`, and either `args` or a named `host` fixture. `args` holds the
positional arguments as tagged values. A successful host call also supplies its expected tagged `reading`.
The probe builds host-only values locally and advertises the fixtures it can express with `host:<expression>`
for reused partials fixtures or `writer-host:<name>` for writer-only fixtures. A mapping supplies its listed pair
order at every level. Rust and Go build an ordered mapping from those pairs. The probe materializes tagged numbers
with the supplied kind. For example, a `float` whose payload is `1` stays a float, and a binary64 payload written
as a JSON integer is converted to binary64 by the probe. Writer requests have no reader options or strictness.
Rust and Go report an arity mismatch as a call error at the protocol boundary. The Rust probe also reports
a non-mapping root there, because the writer's argument type requires a mapping. Named host fixtures exercise native map ordering and repeated ordered pairs in both bindings
and exact `float32` widening in Go. The tagged mapping form continues to require distinct keys.

| Response | When |
| --- | --- |
| `{"id", "text"}` | The writer returned canonical text, a tagged well-formed `string`. This field is present even for zero bytes. |
| `{"id", "callError"}` | The writer raised the host argument error. Its message is a tagged `string`. |
| `{"id", "writeError"}` | The writer raised a §13 error. `writeError` has `code`, `message` and `path`. |
| `{"id", "hostException": true}` | The writer propagated the exact exception from the named host fixture. |
| `{"id", "exception"}` | The probe failed. |

In `writeError`, the code and message are tagged strings. The path is an array of tagged string keys and
nonnegative tagged integer indices from the root. The root path is an empty array. A path key can hold ill-formed
text where an argument supplied it. The runner compares canonical text by its bytes and errors by code and path.
The probe's messages are shown with failures. Every success is read by strict Core and the YAML oracle, and the
ordered, typed reading must rewrite to the same bytes. The Rust, Go and Python probes also compare their own
strict reading to the typed input before reporting a success. The Python probe also checks order and canonical
rewriting with its own reader and writer.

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

`bun src/front-matter-differential.ts [--seeds 13,37] [--files N] --probe <command> [arguments...]` sends the same
generated Markdown files to the TypeScript probe and the given one and compares the whole split of each. Each side's
responses pass the common checks of a split first, so an exception is a difference, also where both sides raise it.
A file whose split by the reference is not of the kind that its shape gives is a difference as well.

A file has a shape first, which places its fence lines and so gives the kind of its split: no opener, an opener
without a closer, a closed document, or a closed document with decoys. Only then are its characters chosen.

- A fence line is `---` and padding, mostly none and otherwise up to eight spaces and tabs in any mix. The first line
  of a file follows a byte order mark at times.
- A decoy is a near-fence: a fence line with exactly one condition changed. The condition is its marker (three of
  `*`, `+`, `.`, `_`, `=` or `~`), the count of its hyphens (one, two, four or five), their standing in a row (one of
  the three replaced by a space, a tab or a unit of ordinary text, or one of these between them, as in `--x`, `-- -`
  and `- - -`), its padding (among it a form feed, a vertical tab, U+00A0, U+3000, U+0085, U+2028, U+2029, U+0000 or
  U+FEFF), an indent, a prefix (text, or a byte order mark where the first line would not pass over it), or text
  after it (a tag such as `lima`, text, a comment, or one of the line ends of other formats and more hyphens).
  Near-fences stand between the fences, on the first line of a file without an opener, and in a body, where a fence
  line stands at times as well.
- A line of ordinary text is up to six units of a declared domain that holds no hyphen and no line break: letters,
  digits and punctuation; a decomposed and a precomposed `é` and a combining mark alone; controls, among them a tab,
  U+0000, a vertical tab and a form feed; U+0085, U+2028 and U+2029, which end no line; whitespace beyond ASCII;
  supplementary characters; and lone surrogates in one file of eight.
- The lines of a file are joined by one of the three line breaks, or by a mix of them.

Seven contexts have a place instead of a chance. File n of a seed is built around context n modulo 20, counted from
0 in this order: an indented `---` on the line after the header of a folded block scalar between the opener and the
closer, the same in a literal block scalar, a padded closer at the end of the input without a line break, a closer
there without padding, an opener alone, an opener and its line break, and an empty input. A test asserts that the
files of the gate hold each context in its place, and that they reach each condition of a near-fence on a first
line, in a document and in a body.

A file that holds a lone surrogate needs `lone-surrogate` as well as `splitFrontMatter`, so it goes to a probe that
declares both and counts as not expressible for any other. A probe that declares it cannot split is asked nothing.
The gate runs 5,000 files for each of the same four seeds.

Both differential runs take each seed once, as the decimal spelling of an integer of 32 bits, and a count that is a
positive safe integer: a seed names its documents or files in each request `id`.
