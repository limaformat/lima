# Lima Conformance Corpus – Design Package

TypeScript runs the [Lima 2.1 suite](../../corpus/lima-2/), and Python, Rust
and Go run it through their probes. The earlier Core and References suites
and the frozen References 1.0 suite stay as a record: no implementation in
this repository reads them any more.

The earlier corpus includes a byte-frozen <!-- facts:corpus.suites.core_1_0.baseline_cases -->149<!-- /facts -->-case Core 1.0.0 baseline with
additive Core errata through <!-- facts:corpus.suites.core_1_0.latest_errata_version -->1.0.10<!-- /facts --> on top (<!-- facts:corpus.suites.core_1_0.cases -->218<!-- /facts --> Core 1.0 cases total), a
frozen <!-- facts:corpus.suites.core_1_1.cases -->126<!-- /facts -->-case Core 1.1 corpus that supersedes <!-- facts:corpus.suites.core_1_1.superseded_core_1_0_cases -->8<!-- /facts --> of them,
<!-- facts:corpus.suites.core_1_2.cases -->150<!-- /facts --> Core 1.2 cases, a frozen <!-- facts:corpus.suites.core_1_3.cases -->167<!-- /facts -->-case Core 1.3 corpus that supersedes
<!-- facts:corpus.suites.core_1_3.superseded_earlier_cases -->3<!-- /facts --> cases of Core 1.0 and 1.1 (<!-- facts:corpus.default.core_cases -->650<!-- /facts --> current Core cases in all), plus <!-- facts:corpus.suites.references_2_0.cases -->136<!-- /facts --> References 2.0 cases and
<!-- facts:corpus.suites.references_2_1.cases -->20<!-- /facts --> References 2.1 cases. The <!-- facts:corpus.suites.references_1_0.cases -->101<!-- /facts --> References 1.0 cases preserve coverage for the briefly published extension that References 2.0 superseded.

Sections 1–12 record the design of the earlier corpus. The specifications
and checked-in cases are authoritative for each version.

## 1. Required architecture

Every case is a single `case-name.json` file. In the common case, the exact
parser input is stored inline as the JSON string field `input`:

```text
case-name.json   # metadata, options, expectation, and input, all inline
```

A `.json`-plus-`.lima` sidecar pair remains a supported alternative, for a
case whose input is long or awkward enough that JSON-string escaping would
hurt readability more than a second file costs:

```text
case-name.lima   # exact parser input
case-name.json   # metadata, options, and expectation; refers to the
                  # sidecar via the "inputFile" field instead of "input"
```

The earlier suites use inline case data. The Lima 2.1 suite uses both
inline inputs and sidecars for byte-exact inputs.

Further exceptions:

- Generator cases may have only a `.json` description.
- Host values that JSON cannot natively express are represented via typed
  corpus values.
- Byte-exact special cases may use a `.bin` file or a specially generated
  input; the generator is then part of the case description.

Versioned suite layout:

```text
corpus/core/             # Core 1.0, frozen
corpus/core-1.1/         # Core 1.1, frozen; its manifest names the Core 1.0 cases it supersedes
corpus/core-1.2/         # Core 1.2
corpus/core-1.3/         # Core 1.3, frozen; its manifest lists earlier cases it supersedes
corpus/references/       # References 1.0, frozen
corpus/references-2.0/   # References 2.0 Final
corpus/references-2.1/   # References 2.1
corpus/lima-2/           # Lima 2.1
corpus/manifests/        # paths, IDs and hashes for the frozen suites
```

The frozen directories keep stable paths. Their manifests record the
SHA-256 hashes and case counts for the frozen baselines and additive errata.

## 2. Why JSON, with `.lima` available for the input?

The Lima input stays verbatim and readable, whether inline as a JSON string
or — for the rare case where that hurts readability — in its own `.lima`
file. JSON describes only the test contract and introduces no YAML-native
type semantics.

The corpus is not described in YAML, because:

- YAML itself types values,
- parser dialects can diverge,
- Lima edge cases would need to be re-quoted,
- corpus loading errors could be mistaken for Lima errors.

The corpus is not fully described in Lima either, because that would be
circular: the parser under test would simultaneously load its own test
definitions.

## 3. File names and IDs

File name:

```text
<short-kebab-case-name>.lima
<short-kebab-case-name>.json
```

Case ID:

```text
core.<area>.<rule>.<variant>
references.<area>.<rule>.<variant>
```

Examples:

```text
core.numbers.safe-integer.maximum
core.strings.unknown-escape.strict
references.phases.forward-reference.phase-2
references.interpolation.float.exponent-threshold
references-2.chains.maximum.three-edges-allowed
```

IDs are permanently stable. Renaming an ID is a corpus change.

References 2.0 IDs begin with `references-2.` and explicitly declare
`"specVersion": "2.0"`. Existing cases omit this field and retain the legacy
default `1.0`; their exact bytes are protected by the frozen manifests.

## 4. Case kinds and defaults

A case has exactly one expectation kind:

- `result`: successful parse
- `error`: a thrown error
- `warnings` (optional, alongside `result`): warnings from a successful parse

Strict/non-strict differences are preferably modeled as separate cases, so
that every case stays atomic and easy to run.

For readability, these defaults apply:

```text
strict = false
partials = {}
warnings = []
api = "core"        # spec: "core" cases
api = "references"  # spec: "references", frozen 1.0
api = "parse"       # spec: "references", 2.0
```

Default values should not be spelled out in sidecars.

Every case in a newly versioned suite declares `specVersion` explicitly.

`api` selects the entry point a case runs against, and defaults from
`spec`/`specVersion`: a `spec: "core"` case always defaults to `"core"`
(`parseCore`) — Core cases are reference-unaware by construction, so
there is never a reason to route one through a References resolver — a
frozen 1.0 `spec: "references"` case defaults to `"references"`
(the internal, frozen References 1.0 resolver — never a public API), and
a References 2.0 case defaults to `"parse"`. In 2.0, `"references"`
explicitly exercises the deprecated `parseReferences` alias, while
`"core"` calls `parseCore` directly. Core cases may not set `partials` or
`mode`, and a `spec: "core"` case may not set `api` to anything but
`"core"`. Only set `api` explicitly when the entry-point distinction is
itself under test (e.g. the References 1.0/2.0 entry-point-equivalence
pair, R-120/C-210).

The earlier TypeScript runner cross-checked Core cases against both
`parseCore` and References 2.0 `parse` to verify that the two public
entry points produced the same value or diagnostic code and line for
referenceless input. See `docs/review-2026-09-followups.md` P1 #6, CR-M4.

## 5. Language-neutral values

Ordinary values are represented directly in JSON.

UTC instant:

```json
{
  "$type": "instant",
  "value": "2024-03-01T09:00:00Z"
}
```

Special host values for partial validation:

```json
{ "$type": "host-number", "value": "nan" }
{ "$type": "host-number", "value": "infinity" }
{ "$type": "host-number", "value": "-0" }
{ "$type": "host-date", "value": "invalid" }
{ "$type": "host-date", "value": "year-underflow" }
{ "$type": "host-date", "value": "year-overflow" }
```

`host-date` uses a fixed sentinel set — not an arbitrary date string —
deliberately, for the same reason as `host-number`: an arbitrary string
handed to each runner's native date parser (e.g. JavaScript `Date`, a Rust
date crate) is not guaranteed to parse identically across runners, so it
cannot serve as a reproducible cross-language test input. `invalid`
materializes to an invalid date (`NaN` timestamp in JS); `year-underflow`
and `year-overflow` materialize to a valid date one year outside the
References §6.2 UTC year range (0001–9999) — UTC year `0000` and `10000`
respectively, constructed numerically rather than via string parsing to
sidestep host-language date quirks (e.g. JS's two-digit-year mapping).

These markers are corpus representations, not Lima values. Each runner
materializes the matching host representation from them.

## 6. Diagnostic model

Lima exposes a small, public, structured error API. The corpus compares
semantic fields instead of full English message text.

```json
{
  "code": "UNRESOLVED_REFERENCE",
  "line": 2,
  "column": 8,
  "token": "($missing)"
}
```

Possible fields:

- `code`: stable public Lima error or warning code
- `line`: 1-based line
- `column`: 1-based character offset, where normatively required
- `token`: reference token
- `key`: affected mapping key
- `partial`: partial name
- `path`: value path within a partial
- `contains`: optional message excerpt

There is no second, permanent corpus classification.

## 7. Warnings

Warnings use the same diagnostic core:

```json
{
  "warnings": [
    {
      "code": "DUPLICATE_KEY",
      "line": 2,
      "key": "title"
    }
  ]
}
```

There must be no implicit console output as a substitute for `onWarning`.

## 8. Mapping comparison

Mapping order is not significant. Runners therefore compare mappings
order-independently. Sequences remain order-sensitive.

For JavaScript, result mappings should additionally be checked for safe,
own data properties; the concrete prototype check is a binding check, not
a language-neutral value comparison.

## 9. Generator cases

Boundary values are preferably generated:

```json
{
  "generator": {
    "name": "repeated-scalar",
    "parameters": {
      "codePoint": "x",
      "length": 16385
    }
  }
}
```

Every generator must be deterministic, documented, and reproducible across
runners. Generator semantics are part of the corpus contract.

### 9.1 First-stage generator parameter contracts

Implemented in `corpus/runner/src/generators/`, confirmed as the authoritative
parameter contract:

- **`repeated-scalar`** — `key` (string), `codePoint` (string, repeated
  as-is), `length` (positive integer). Produces `${key}: ${codePoint.repeat(length)}`.
  Tests the scalar-length boundary (Core §9).
- **`document-bytes`** — `length` (positive integer, total UTF-8 bytes
  including line separators), optional `fillCodePoint` (default `"x"`).
  Produces as many `kN: ...` top-level keys as needed to hit `length`
  exactly, keeping every individual scalar far under the scalar-length
  limit — a single giant scalar would trip that limit before reaching the
  document-size boundary this generator exists to test (Core §9).
- **`nested-mappings`** — `depth` (non-negative integer, matches Core §9's
  own recursive `depth()` definition exactly), optional `key` (default
  `"k"`), optional `leafValue` (default `"v"`). `depth: 0` produces a flat
  `k: v`; `depth: 16` produces the maximum permitted nesting.
- **`repeated-key`** — `count` (positive integer), optional `keyPrefix`
  (default `"k"`), optional `value` (default `"v"`). Produces `count`
  *distinct* top-level keys (`k0`, `k1`, ...) — not a duplicated key;
  duplicate-key handling has its own dedicated hand-written cases. Tests
  the top-level-entry-count boundary (Core §9).

These four only ever produce the `.lima` input text. The three generators
below also produce a `partials` map — a partial-limit boundary (e.g. a
4,096-node partial) is exactly the kind of value a generator exists to
avoid writing out by hand. A generator's return value is therefore either
a plain string (input only, the four above) or `{ input, partials }`.

- **`partial-count`** — `count` (positive integer), optional `namePrefix`
  (default `"p"`). Produces `count` distinct partial names (`p0`, `p1`,
  ...), each a trivial scalar value, and an empty document (partial
  validation happens before document parsing — References §6.2 — so the
  document itself does not need to reference them). Tests the
  partial-name-count boundary (References §6.2, max 128).
- **`partial-node-tree`** — `totalNodes` (positive integer), optional
  `partialName` (default `"big"`). Produces one partial whose node count
  (the References §6.2 `nodeCount` formula) is exactly `totalNodes`, as an
  array of `totalNodes - 1` scalar elements. Tests the total-partial-node
  boundary (References §6.2, max 4,096 across all partials).
- **`result-node-expansion`** — `topLevelKeys` (positive integer),
  `partialNodes` (positive integer), optional `keyPrefix` (default `"k"`),
  optional `partialName` (default `"big"`), and optional `referenceSyntax`
  (`"2.0"`). Produces `topLevelKeys` top-level keys, each with a `$(name)`
  reference to the same `partialNodes`-node partial. Since a pure reference is a structural deep copy (References
  §3.1), each reference multiplies the final result's node count
  independently — this is the "128 top-level keys each referencing the
  same 4,096-node partial" scenario from §6. Tests the total-result-node
  boundary (References §6.2, max 65,536).

## 10. Small public error API

Lima uses a single error class plus a shared diagnostic core (implemented
in `js/src/errors.ts`, matching this design exactly — see also
[`error-api.md`](error-api.md) for the current export status):

```ts
export type LimaDiagnosticCode =
  | "INVALID_ESCAPE"
  | "INVALID_QUOTE"
  | "INVALID_DATE"
  | "INVALID_NUMBER"
  | "INVALID_REFERENCE_SHAPE"
  | "INVALID_INDENTATION"
  | "UNRECOGNIZED_LINE"
  | "INVALID_FLOW_SYNTAX"
  | "DUPLICATE_KEY"
  | "RESOURCE_LIMIT"
  | "UNRESOLVED_REFERENCE"
  | "INVALID_INTERPOLATION"
  | "INVALID_PARTIAL";

export interface LimaDiagnostic {
  code: LimaDiagnosticCode;
  message: string;
  line?: number;
  column?: number;
  token?: string;
  key?: string;
  partial?: string;
  path?: string;
}

export class LimaError extends Error {
  readonly code: LimaDiagnosticCode;
  readonly line?: number;
  readonly column?: number;
  readonly token?: string;
  readonly key?: string;
  readonly partial?: string;
  readonly path?: string;

  constructor(diagnostic: LimaDiagnostic) {
    super(diagnostic.message);
    this.name = "LimaError";
    Object.assign(this, diagnostic);
  }
}
```

No subclasses, no complex error hierarchy, and no fully normalized message
text.

## 11. Implementation order

Historical record of how the corpus and its runner were actually built —
both phases below are complete, kept here as the rationale for the
resulting architecture, not as a remaining plan.

### Phase 1: build the measuring instrument

1. Implement schema, loader, and generators.
2. Implement typed corpus values and result normalization.
3. Build diagnostic comparison and, if needed, a temporary legacy-error
   adapter.
4. Run the example cases.
5. Classify results as `PASS`, `FAIL`, or `BLOCKED`.

Parser semantics must not change during Phase 1.

Technical changes such as exports, test hooks, and exposing diagnostic
fields are permitted.

### Phase 2: fix confirmed deviations

Confirmed parser deviations are fixed in a targeted way only after human
review, followed by implementing further coverage points.

## 12. Files in this package

```text
docs/corpus-design/
├── README.md
├── error-api.md
└── coverage/
    ├── core.md
    ├── references.md
    └── references-2.0.md
```

The coverage files are the substantive task list. They are deliberately
more fine-grained than the example cases.

The schema (`case.schema.json`) and the example cases have moved into
the actual corpus:

```text
corpus/
├── core/             # frozen Core 1.0
├── core-1.1/         # frozen Core 1.1 (supersedes Core 1.0 cases)
├── references/       # frozen References 1.0
├── references-2.0/   # References 2.0 Final
├── manifests/        # frozen-suite hashes and stable IDs
├── schema/
│   └── case.schema.json
└── generated/       # still empty — generated boundary tests
```

## 13. Versioned execution

Run the TypeScript Lima 2.1 suite from `corpus/runner/`.

```text
bun run run
```

Python, Rust and Go run the same suite through their probes
(`bun src/lima-2.ts --probe <command>`, `corpus/lima-2/protocol.md`). The
front matter fences suite (`corpus/front-matter/`) runs through a probe by
`bun src/front-matter.ts --probe <command>`: TypeScript and Rust split, and
the probes of Python and Go declare that they do not split yet. No
implementation in this repository reads the earlier suites any more. They stay
as the record of the earlier specifications: <!-- facts:corpus.default.core_cases -->650<!-- /facts --> Core <!-- facts:language.core_version -->1.3<!-- /facts -->
cases after applying the manifest supersessions and <!-- facts:corpus.default.references_cases -->156<!-- /facts --> References <!-- facts:language.references_version -->2.1<!-- /facts -->
cases, <!-- facts:corpus.default.cases -->806<!-- /facts --> in all, and the frozen References 1.0 suite.

`docs/corpus-design/` (originally `testkorpus-design/`, filed under `docs/`
since it is non-normative but, unlike an archive, still actively
maintained rationale + task list) no longer contains any test data.

## 14. Differential test

The corpus pins what someone thought of. The differential run looks for what
nobody did: `corpus/runner/src/lima-2/differential.ts` generates documents from
fixed seeds, with references and typed partials, and sends each through the
TypeScript reference and one other implementation by the probe protocol
(`corpus/lima-2/protocol.md`). It compares the value, the selected error and
the warnings, and leaves the messages out. A difference is a defect in one
implementation or a place the specification leaves open, and the run prints
each.

```text
bun src/lima-2/differential.ts --probe <command>    # in corpus/runner/
```

The gate runs it for Python, Rust and Go. Resolved disagreements become corpus
cases.

The split at the front matter fences has a differential run of its own, over
generated Markdown files and with the same seeds:

```text
bun src/front-matter-differential.ts --probe <command>    # in corpus/runner/
```

The gate runs it through the TypeScript probe and through the probes of
Python, Rust and Go, which are asked nothing until they declare that they
split.

The fences suite and this run divide the work. The suite has a case for every
distinction of the companion, listed in the conformance matrix of
`corpus/front-matter/README.md`. The run builds each file from a shape and
looks for interactions that no row names. It is finished when the rules and
their interactions are in its files, not when no faulty splitter can be
invented that passes it. A new finding therefore reopens the generator only
if it names one of three things:

- a rule or an interaction of rules that the generator does not build,
- a context that its files have lost, or
- a regression: a fault that the run rejected before.

A requirement that holds for every binding and has no witness becomes a case
of the suite and a row of the matrix, not a change to the generator. A fault
that only one binding can have, such as a mistake in the native form of its
result, is a test of that binding.

An earlier script compared the Core readers of TypeScript, Rust and Go three
ways, in CI last with seeds 1–4 and 25,000 documents each. It left the
repository with the Core 1.3 readers it probed.
