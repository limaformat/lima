# Lima 2.0 conformance cases

Each JSON file is a complete case or a supplement to a published example. Run `bun src/lima-2.ts` from `corpus/runner` to load and validate the suite. The TypeScript conformance tests compare each call with the binding's result and diagnostics under Bun and Node. Use `--execute` to run the cases directly. [Language specification](../../docs/lima-spec.md) · [Case schema](../schema/lima-2.schema.json)

## Rule and example identifiers

The checker reads section numbers from Markdown headings. Within each section it uses the following identifiers.

| Source in the specification | Identifier | Example |
| --- | --- | --- |
| Numbered parser procedure | Section, `step-N`, opening words | `2/step-3/validate-the-original-text` |
| Production in an EBNF fence in §§3–6 or §8 | Section and left-hand name, omitting offset parameters | `5.4/entry` |
| Data row of a limit, diagnostic or hint table | Section, first word of the column header in lowercase, one-based row number, opening words of the first cell | `10/core-8/duplicate-in-any-mapping` |
| Example in a table with a `Document (JSON string)` column | Section and one-based example number in that section | `12.1/example-17` |

Opening words are the first four runs of ASCII letters or digits, lowercased, or all runs for a shorter label. Including them makes exchanging two numbered rules detectable even when both numbers still exist. Editing those words requires updating the citations. The three release decisions in §11 concern version selection. Its document example exercises the date procedure in §6.

Every case lists one or more `rules`. For a published example, edit the document, entry point, options or outcome in its specification row. The loader reads the document cell and the `Result` or `Lima 2.0` cell, including mode-specific diagnostics and warnings. Document cells accept a JSON string or the exact spelling of a registered document builder. Table separators and headers do not count as examples.

A supplement contains the case `id`, its `examples` and `rules` lists, and optionally `from`, `rewritten` and `notes`. Each positional example ID belongs to exactly one supplement. Identical rows can share a supplement and execute as one case. If their calls or outcomes diverge, give each its own supplement and case ID.

The loader reads each result directly from its cell. A decimal point or exponent marks a float and a singleton `$instant` object marks a UTC instant.

## Reading a case

- The filename is the case `id` followed by `.json`. Complete cases specify `specVersion` as `2.0`. The loader supplies it for examples. The default `api` is `parse`. The other public entry points are `parseCore` and `parseReferences`.
- In a complete case, supply exactly one of `input`, `inputFile` and `generator`. The usual input is a JSON string. A null input exercises a host call error. A sidecar is a sibling UTF-8 file read with its BOM and line breaks intact. Use a JSON string for an isolated surrogate. Generators use the shared corpus parameter contracts. The fixture reader bounds numeric generator parameters at 131,072, nesting generator depth at 256, and string parameters at 256 code points. [Generator definitions](../../docs/corpus-design/README.md#91-first-stage-generator-parameter-contracts)
- `expect.both` runs the call twice with explicit strictness. `expect.strict` and `expect.nonStrict` give separate outcomes. `expect.asCalled` passes the arguments as supplied, including omission. It can accompany the two explicit outcomes in a default-option case.
- An outcome has exactly one of `result`, `error` and `callError: true`. `warnings` defaults to an empty list and applies to all three forms. Each diagnostic gives every applicable §10 field. Readers compare warnings in callback order, including warnings before an error. Messages and hints are binding prose.
- A result is a mapping. JSON strings, nulls, booleans, arrays and mappings represent the corresponding Lima values. An ordinary JSON number in a result is a safe integer. The `int` and `float` markers have a numeric `value`. An `instant` marker carries its whole-second UTC spelling. A nested mapping containing a literal `$type` member uses `{"$type":"mapping","value":{…}}`. The root always supplies mapping members directly. The JavaScript public API exposes both numeric kinds as `number`. Other bindings can compare the kind as well.
- `options` describes data arguments, including intentionally invalid ones. Partial values also support the shared `host-number` and `host-date` markers. `jsOptions` selects a fresh host fixture. For a printed example its key is the expression in the document cell and the factory constructs that value. Reading an option getter fails the case even if the binding subsequently reports a call error. The runner never evaluates text from a case. `inheritedMode` supplies the inherited property only during the call.
- Named host fixtures cover inputs that JSON trees cannot express. `partial-cycle` gives `p.self` pointing to `p`. `shared-partial` gives `p` two occurrences of the same mapping with literal text `${x}`. `partial-root-accessor` puts a throwing getter at `partials.p`. `partial-array-accessor` puts one at `p[0]`. `partial-hole-at-node-limit` leaves index 4095 of a 4096-element array empty after 4095 zeroes. `partial-array-symbol-and-hole` adds an enumerable symbol to a single-hole array. Bindings with typed option or partial APIs can identify host-only calls from these representations.

The schema references the existing case schema by its declared resource ID. Register both schema files with an external JSON Schema validator. The repository checker resolves the references locally.

## Coverage and provenance

The suite follows toml-test's separate fixtures and typed values, yaml-test-suite's feature indexing, and CommonMark's extraction of examples from specification lines. A complete mapping or diagnostic is the observable result of a Lima call. Event streams, supersession lists, errata layers and frozen case counts add no information to this edition.

The starting inventory was the 650 active Core cases and 156 active References cases. The earlier superseded Core calls are represented by their current cases. The frozen References 1.0 material contributed through the References 2.x migration. Obsolete phase and lookup semantics belong to that frozen suite.

`from` lists the earlier case IDs for a call. Cases sharing the same input, entry point and options apart from strictness share one file. A carried case retains its reading with complete fields and mode coverage. `rewritten: true` records a changed reading or default. The table assigns a grouped case to its first source suite. The counts describe this edition and do not constrain later additions.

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

The initial 792 files cover 183 rules and 159 example rows. Each section below counts an initial case once if it cites any rule in that section or its subsections. A case can exercise several sections. The last column counts example rows at their location in the draft. Later boundary and procedure cases are listed in the [TypeScript mutation campaign report](../../docs/typescript-mutation-campaign.md).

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
