# Lima 2.4 conformance cases

Each JSON file is one case: a call and its expected outcome. The cases are the one source of the examples the specification shows: its example tables are rendered from them, and nothing reads a table back. Run `bun src/lima-2.ts` from `corpus/runner` to load and validate the suite. The TypeScript conformance tests compare each call with the binding's result and diagnostics under Bun and Node. Use `--execute` to run the cases directly, or `--probe` to run them through another implementation's probe program. [Language specification](../../docs/lima-spec.md) · [Case schema](../schema/lima-2.schema.json) · [Probe protocol](protocol.md)

## Rule and example identifiers

The checker reads section numbers from Markdown headings. The form classification lists every numbered list, table and EBNF fence in source order within its section. Each entry marks the form as a source of rules or gives a reason for excluding it. When a form is added, removed or moved, update the classification. The checker reports the specification line for unclassified forms and stale entries. [Form classification](../runner/src/lima-2/spec-forms.ts)

| Source in the specification | Identifier | Example |
| --- | --- | --- |
| Step in a rule list | Section, `step-N`, opening words | `2/step-3/validate-the-original-text` |
| Sub-step in a rule list | Section, `step-N.M`, opening words of sub-step M under step N | `2/step-1.1/the-input-type-is` |
| Production in a rule EBNF fence | Section and left-hand name, omitting offset parameters | `5.4/entry` |
| Data row of a rule table | Section, first word of the first column header in lowercase, one-based row number, opening words of the first cell or the first text cell when the first cell is numeric | `9.3/target-6/utc-instant` |
| Example in the example table of a section | Section and one-based example number in that section | `12.1/example-17` |

Opening words are the first four runs of ASCII letters or digits, lowercased, or all runs for a shorter label. Including them makes exchanging two numbered rules detectable even when both numbers still exist. Editing those words requires updating the citations.

Number steps consecutively from one, starting each at column one. A step with sub-steps has a short imperative label that names their shared phase and ends with a colon on the same line. The label has no rule identifier. Number its sub-steps consecutively from one with `.` markers aligned to the label. Sub-steps run in the order written.

Every case lists one or more `rules`. A case that the specification shows also lists each position in `examples`: `{"at": "4.2/example-3"}` is the third example of §4.2. The examples of a section are numbered from one without a gap, and each position belongs to one case. A case can be shown at several positions.

Every rule needs a case. The gap list records rules awaiting a case, one identifier and one reason per line, separated by a tab. Delete a gap when a case starts citing the rule or the rule is removed. The gate rejects stale entries and uncovered rules without an entry. Review preserves coverage for existing rules and checks the reasons for any gaps exposed by a split. Record those gaps in [coverage-gaps.txt](coverage-gaps.txt).

A table of changed readings (§12, §12.1, §12.2, §12.4 and §12.5) also shows what changed and the earlier reading of each row. A position there adds `change` and `earlier`, both Markdown as the cell prints them. `earlier` gives one reading for `both`, one each for `strict` and `nonStrict`, or one for `asCalled`, as `expect` gives the outcomes. A case with one outcome for both settings takes a strict and a non-strict row where its earlier readings differ.

## Specification examples

The example table of a section stands between the lines `<!-- examples -->` and `<!-- /examples -->`, with a blank line on each side of the table. Each marker is an HTML comment, which Markanto, CommonMark and GitHub render as nothing, and the specification holds no other HTML. A marker is the whole of its line: it starts at column 0, and its comment closes on that line with nothing after it. The opening marker follows a blank line, where a comment starts a block of its own in every renderer. From `corpus/runner`, `bun src/lima-2/examples.ts` writes every table from the cases, and `bun src/lima-2/examples.ts --check` fails when a table differs from its rendering, when a marker is missing or breaks one of these rules, or when a section's examples have no table. The gate runs the check. To change an example, edit its case and render. [Renderer](../runner/src/lima-2/examples.ts)

A table has the columns its examples fill: `Entry point` when a case names an `api`, `Options` when one supplies options, `Strictness` when an outcome is not that of both settings, and `Warnings` when one warns. The rows of a case are chosen by the names of its outcomes and stand in the order of §2, strict before non-strict, whatever the order of the members in the file. A diagnostic prints as the API returns it, its line and column as numbers. A result prints in the notation of §2: an integer and a float by the spellings of their markers, an instant as a singleton `$instant` object, and a nested mapping whose only member is named `$instant` or `$mapping` inside a singleton `$mapping`. A member name of a result prints in full, however long. The options print as the object the call supplies: the members of `options` as the decoder reads them, so a `$type` member at the root is an option of that name, and a member named `__proto__` as the computed name `["__proto__"]`, which a plain name in an object literal would not create. A cell writes a vertical bar, a backtick and every character that would not show as a `\uXXXX` escape.

## Numbers

A case holds no JSON number. `JSON.parse` rounds a number before any check sees it, so `1.0000000000000001` and `1e0` would both arrive as the integer 1. As in toml-test's tagged JSON, every integer is a JSON string holding its decimal spelling: a line, a column, a repetition count, an integer generator parameter and the `value` of an `int` marker. One decoder reads each of them. It checks the whole spelling and the range of the field before it converts the string, and a refusal names the case and the field. [Decoder](../runner/src/lima-2/fixture.ts)

| Integer field | Range |
| --- | --- |
| `line` and `column` of a diagnostic | 1 to 2⁵³ − 1 |
| Count in `repeatPartials` | 0 to 65,536 |
| Integer parameter of a generator | Up to 131,072, and 256 for the depth of nesting |
| `value` of an `int` marker | −(2⁵³ − 1) to 2⁵³ − 1 |

The spelling is `0`, or an optional minus sign and digits that do not start with zero. `"1"` is an integer. The JSON number `1` and the strings `"1e0"`, `"1.0"`, `"01"`, `"+1"` and `"1.0000000000000001"` are refused, as is an `int` marker holding `"2.5"`. The integer zero is `"0"` alone, as in the probe protocol. `"-0"` is refused: it names no other integer, and a document's `-0` is the integer 0 (§6), which a case expects as `"0"`.

A float is the `value` of a `float` marker: a string holding a JSON number with a fraction or an exponent, such as `"1.0"`, `"-50.0"` or `"1e21"`, so that no spelling is both an integer and a float. It is a float that Lima reads (§6): finite, zero only where its digits are zero, and not negative zero. `"1e-9999"` would round to zero and is refused; the subnormal `"5e-324"` is a float. A call supplies negative zero, NaN and the infinities with a `host-number` marker. A float is binary64 and its spelling is not exact as an integer's is: `"1.0000000000000001"` is the float 1. An example of the specification shows a float as its case spells it.

The decoder is the only path into a run. A case built in code and a request built in code, such as the differential's, hold what a case file would, and each passes the same decoder before a binding is invoked or a probe is started, as does every case a table renders. Options are decoded as written: an explicit strictness replaces a supplied `strict` and `onWarning` only afterwards, and `repeatPartials` repeats or drops a seed only afterwards. Code builds a marker from the spelling of its number, and turns a computed integer into its spelling where it computes it. [Case decoder](../runner/src/lima-2/suite.ts)

## Reading a case

- The filename is the case `id` followed by `.json`. A member name repeated within one object of the file is refused, as in a probe response: JSON readers keep the last, and the first would escape every check. Every case specifies `specVersion` as `2.4`. The default `api` is `parse`. The other public entry points are `parseCore` and `parseReferences`.
- Supply exactly one of `input`, `inputFile` and `generator`. The usual input is a JSON string. A null input exercises a host call error. A sidecar is a sibling UTF-8 file read with its BOM and line breaks intact. For ill-formed document tests, UTF-16 bindings use the isolated surrogate in `input`. Byte-string bindings hex-decode `rawBytes` and pass those bytes intact. Both representations locate the first invalid character on the same physical line. The generators are those of the earlier corpora, whose cases supply an integer parameter as a JSON number; that contract is unchanged. A 2.4 case supplies every parameter as a string. The 2.4 boundary decodes an integer parameter ([Numbers](#numbers)) and refuses a parameter that the selected generator does not take. It bounds integer parameters at 131,072 and nesting depth at 256; the schema bounds text parameters at 256 code points. [Generator definitions](../../docs/corpus-design/README.md#91-first-stage-generator-parameter-contracts) · [2.4 boundary](../runner/src/lima-2/generated.ts)
- `expect.both` runs the call twice with explicit strictness. `expect.strict` and `expect.nonStrict` give separate outcomes. `expect.asCalled` passes the arguments as supplied, including omission. It can accompany the two explicit outcomes in a default-option case.
- An outcome has exactly one of `result`, `error` and `callError: true`. `warnings` defaults to an empty list and applies to all three forms. An `asCalled` outcome lists none: that call has no warning callback, so no run could compare one. Each diagnostic gives every applicable §10 field. Readers compare warnings in callback order, including warnings before an error. The runner compares the structured fields of each diagnostic (code, line, column, token, key, partial and path) and whether a call error is one. It does not compare message text, as toml-test and the YAML test suite do not: §10 requires a message to name its subject, and each binding's own tests check its messages and hints.
- A result is a mapping. JSON strings, nulls, booleans, arrays and mappings represent the corresponding Lima values. A number is an `int` or a `float` marker with its spelling in a string, `{"$type":"int","value":"1"}` or `{"$type":"float","value":"1.0"}`, as [Numbers](#numbers) describes. The members of a literal mapping are values of their own. An `instant` marker carries its whole-second UTC spelling. A nested mapping containing a literal `$type` member uses `{"$type":"mapping","value":{…}}`. The root always supplies mapping members directly. The JavaScript public API exposes both numeric kinds as `number`. The reference runner also checks the kind before the JavaScript binding materialises the result.
- `options` describes data arguments, including intentionally invalid ones. In partials, use `int` for a supplied safe integer and `float` for a binary64 float. JavaScript materialises both numeric markers as `number`. The shared `host-number` and `host-date` markers express exceptional host values. `repeatPartials` maps partial names to repetition counts. Repeat the named single code point as a string, or the element of a singleton numeric array as an array, that many times. Each count is at most 65,536, with at most 131,072 repetitions in total. `jsOptions` selects a fresh host fixture from a closed table. For a printed example its key is the expression the options cell shows, and the factory constructs that value. Reading an option getter fails the case even if the binding subsequently reports a call error. The runner never evaluates text from a case. `inheritedMode` supplies the inherited property only during the call.
- Named host fixtures cover inputs that JSON trees cannot express. `partial-cycle` gives `p.self` pointing to `p`. `shared-partial` gives `p` two occurrences of the same mapping with literal text `${x}`. `partial-root-accessor` puts a throwing getter at `partials.p`. `partial-array-accessor` puts one at `p[0]`. `partial-hole-at-node-limit` leaves index 4095 of a 4096-element array empty after 4095 zeroes. `partial-array-symbol-and-hole` adds an enumerable symbol to a single-hole array. `partial-array-properties` has a non-enumerable indexed element and an enumerable throwing getter outside the indices. `partial-undefined` supplies an undefined value. `partial-structural-mapping` has an inherited and a non-enumerable member alongside an own enumerable member. `partial-shared-node-budget` repeats the same array by identity. `partial-nested-beyond-wire-depth` nests `p` 43 single-member mappings deep with key `k` around `0`, deeper than the probe wire carries. Bindings with typed option or partial APIs can identify host-only calls from these representations.

An options cell prints a long value as the JavaScript expression that builds it: a run of more than 64 of one character or of zeroes, and more than 8 single-member mappings with key `k` around an empty mapping. The case holds the data, written in full or with `repeatPartials`, and all bindings supply it as ordinary `options.partials`. A document cell prints two long documents the same way, from a closed table in the renderer.

| Printed value or key | Data the case supplies |
| --- | --- |
| `"x".repeat(9000)`, `"x".repeat(16384)`, `"y".repeat(16382)` | A string of the indicated character and length |
| `Array(3853).fill(0)`, `Array(4095).fill(0)`, `Array(4096).fill(0)` | A sequence of the indicated length containing zeroes |
| `Array.from({length: 16}).reduce(v => ({k: v}), {})` | An empty mapping wrapped in 16 successive single-member mappings with key `k` |
| `[Array.from({length: 14}).reduce(v => ({k: v}), {})]` | A sequence containing the same construction with 14 wrappers |
| `["k".repeat(129)]` as a mapping key | A key of 129 lowercase letters `k` |
| `NaN` | A host binary64 NaN |

The schema gives a case its shape and types no number: the decoder reads every integer and every value of a call or a result. It references the existing case schema by its declared resource ID. Register both schema files with an external JSON Schema validator. The repository checker resolves the references locally.

## Writer cases

A §13 case uses `writer` in place of the reader input, options and expectations. A writer call supplies `args`,
an array holding the positional arguments. Use a `mapping` marker with a list of `[key, value]` pairs to specify
order explicitly at any level. An ordinary object supplies its JavaScript enumeration order. The existing `int`,
`float` and `instant` markers supply their respective kinds, including `float` values that are numerically integral.

`writer.expect` gives exactly one of `text`, `callError: true` or `error`. `text` is the exact canonical string,
including the final LF for a populated root and the empty string for a root with zero entries. An `error` gives
`code` and `path`. Each path component is a string key or an `int` marker for a zero-based sequence index.

A writer case can instead supply `writer.generator` with `name` and `parameters`, as a generated reader case does.
`writer-boundary` takes a `bound` and a decimal `offset` of `-1`, `0` or `1` from its §7 maximum. The bounds are
`root entries`, `depth`, `key length`, `string length` and `UTF-8 bytes`. A key or string boundary can set
`malformed` to `"true"` to add an isolated surrogate within the requested length. A byte boundary can specify a
`following` block or invalid string. Each case gives its verdict in `expect`. `generatedText: true` selects the
generator's exact text, which keeps long repeated values and escapes out of the case file.

A case can give `writer.host` for a named host fixture. Reader partial fixtures supply their partials mapping as
the writer root. Writer-only fixtures supply other data the wire cannot convey, such as explicit numeric leaves
with invalid payloads. A successful host case supplies `writer.reading` as its expected ordered, typed mapping.
`hostException: true` checks that the original exception from a fixture is propagated. Each binding's own tests
check its message text. [Writer case decoder](../runner/src/lima-2/writer-fixture.ts)

Each portable success is checked against strict Core and js-yaml 5.2.3 with the §11 schema. The runner compares
the value, numeric kinds, string keys and supplied order, and writes the reading again to compare the bytes.
The empty YAML stream exception is selected by the number of input root entries. The generated writer cases run
through the same checks and the writer probes. Native binding tests cover host values and number inference.

## Coverage and provenance

The suite follows toml-test's separate fixtures and typed values, yaml-test-suite's feature indexing, and CommonMark's one source for the examples a specification shows and its tests run. A complete mapping or diagnostic is the observable result of a Lima call. Event streams, supersession lists, errata layers and frozen case counts add no information to this edition.

The cases named `yaml-test-suite-*` are taken or adapted from the YAML test suite at tag `data-2022-01-17`, the oracle for a folded body (§5.3 step 5) and for the plain scalar that a plain key candidate is (§3 step 4). Each names its upstream ID and its adaptation in `notes` and keeps the suite's expected value, for a key case the suite's key. Where the suite rejects a folded document, the case expects the header as a string. Two key cases, JR7V and 652Z, hold a flow key with a question mark, which the suite reads and YAML processors do not read alike: there the case expects Lima's reading, the member skipped, and its notes name the suite's key. [Their licence](LICENSE)

The starting inventory was the 650 active Core cases and 156 active References cases. The earlier superseded Core calls are represented by their current cases. The frozen References 1.0 material contributed through the References 2.x migration. Obsolete phase and lookup semantics belong to that frozen suite.

`from` lists the earlier case IDs for a call. Cases sharing the same input, entry point and options apart from strictness share one file. A carried case retains its reading with complete fields and mode coverage. `rewritten: true` records a changed reading or default. The table assigns a grouped case to its first source suite. The counts describe the initial inventory and do not constrain later additions.

| Source | Earlier IDs | Carried | Rewritten | New |
| --- | ---: | ---: | ---: | ---: |
| Core 1.0 | 209 | 165 | 17 | 0 |
| Core 1.1 | 124 | 72 | 1 | 0 |
| Core 1.2 | 150 | 101 | 2 | 0 |
| Core 1.3 | 167 | 79 | 7 | 0 |
| References 2.0 | 136 | 113 | 11 | 0 |
| References 2.1 | 20 | 14 | 0 | 0 |
| Specification examples | | | | 146 |
| Additional procedure and boundary cases | | | | 64 |
| **Total** | **806** | **544** | **38** | **210** |

The initial 792 files cover 183 rules and 159 example rows. Each section below counts an initial case once if it cites any rule in that section or its subsections. A case can exercise several sections. The last column counts example rows at their location in the draft. The first set of additional boundary cases is listed in the [TypeScript mutation campaign report](../../docs/typescript-mutation-campaign.md).

| Section | Rules | Carried | Rewritten | New | Example rows |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2 · Processing | 6 | 31 | 1 | 31 | 7 |
| 3 · Keys and quotes | 24 | 65 | 7 | 20 | 2 |
| 4 · Inline values | 18 | 70 | 9 | 37 | 25 |
| 5 · Block ownership | 25 | 214 | 7 | 34 | 17 |
| 6 · Scalars | 26 | 50 | 4 | 28 | 10 |
| 7 · Limits | 9 | 18 | 0 | 9 | 0 |
| 8 · Partials | 7 | 25 | 1 | 23 | 4 |
| 9 · Evaluation | 16 | 94 | 10 | 48 | 25 |
| 10 · Diagnostics and hints | 52 | 25 | 2 | 58 | 0 |
| 11 · YAML boundary | | | | | 1 |
| 12 · Changed readings and calls | | | | | 68 |

## Exploring reader differences

From `corpus/runner`, run the reader differential with `--explore` to choose four fresh 32-bit seeds.
It prints the seed list before starting either probe. Each seed generates the gate's three sets of documents
(2,000 per generator by default), then makes one edit to each well-formed text input whose corpus call all bindings
can express, in case ID order. The suite loader supplies the text from literal inputs, generators and input files.
A mutation inserts an ASCII byte at a UTF-8 character boundary, deletes a line or duplicates one.
Line edits include the line ending. Mutations use the case's partials and the same four calls as generated documents.
The weekly Linux workflow runs Rust, Go and Python on the same seeds and also accepts manual dispatch.

```sh
bun src/lima-2/differential.ts --explore --output ../../records/python --probe python3 ../../python/tests/probe.py
```

To repeat a run at the same commit, add the printed `--seeds` argument and keep the same `--documents` count.
On Linux, build the Rust and Go probes once from `corpus/runner` to keep their build tools out of each replay.

```sh
cargo build --quiet --locked --manifest-path ../../rust/Cargo.toml --example probe --target-dir ../../rust/target
bun src/lima-2/differential.ts --explore --output ../../records/rust --probe ../../rust/target/debug/examples/probe

probe_dir=$(mktemp -d)
go build -C ../../go -mod=readonly -o "$probe_dir/lima-go-probe" ./internal/probe
bun src/lima-2/differential.ts --explore --output ../../records/go --probe "$probe_dir/lima-go-probe"
```

Without `--explore`, the four fixed gate seeds and the three generators apply.

One group has the same probe command and arguments, entry point, strictness, two outcome names (including
each error's code) and kind of first difference. Within a result, the kind gives the two value types at the
first differing place, with `missing` for an absent member or item. Within an error or warning it gives the
first differing field, or `warnings/missing` for a missing warning. Other kinds are `outcome`, `exception` and
the common response check that failed. Mapping keys and diagnostic fields compare in sorted order, sequence items
and warnings by index, starting at zero. Results and errors compare before warnings. Messages are binding prose.

The report shows each group's count and up to three distinct paths in the order first seen. The ten largest
groups get a reduction, with ties broken by the signature's JSON text. The others show their shortest original
document and are marked `not reduced`.

Reduction starts with the group's shortest original in UTF-8 bytes, taking the first on a tie. It tries deleting
groups of lines and then byte ranges. A kept deletion reproduces the signature, including when it removes the
final line break. The sweep continues at the same width, halving it after a sweep keeps nothing. Each selected
group gets at most 512 replay pairs, with 60 seconds per probe call. A timeout, probe exit or unreadable reply
rejects the deletion. The group's line counts failed replays and names the side and first message line of the
first failure. During the initial comparison a probe failure ends the run.
The report gives the shortest text reached and whether the pair limit stopped reduction. A byte sweep at width
one that keeps no deletion establishes single-byte minimality only if reduction finished within the budget
and every replay succeeded. Other deletion orders can give shorter texts.

`--output DIRECTORY` creates the output directory before either probe starts, then creates a fresh `run-*`
inside it on the first difference. Without the option, reporting and reduction use memory alone.
The weekly workflow keeps its capture directories in the `reader-differences` artifact.

- Each line of `differences.jsonl` holds an original difference, its signature and path, the seed and zero-based document
  index, the source case ID for a mutation, the partials, the commit when available, the exact probe request
  and both decoded replies with messages. The request uses the tagged wire format.
- For each reduced group, `candidate-N.json` holds the document and the provisional TypeScript expectations for both modes.
  `candidate-N-replies.json` holds the request and both replies for the reduced call, its origin, group count
  and reduction status, including the first replay failure when one occurred. Review the expectations against
  the specification and replace the `review-required` rule citation before promoting a case by hand.
  If a TypeScript reply cannot be a corpus expectation,
  the candidate names the problem and uses the other reader's reply if expressible. If neither reply fits
  the case format, that mode needs a human expectation and is left open in the draft.

Replay a single saved call by sending its `request` as one JSON line to either probe, from `corpus/runner`.
For example, with the path to a downloaded replies file in `REPLIES`:

```sh
jq -c '.request' "$REPLIES" | bun src/lima-2/typescript-probe.ts
jq -c '.request' "$REPLIES" | python3 ../../python/tests/probe.py
```
