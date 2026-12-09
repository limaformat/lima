# Generated boundary cases

Reserved for generator-produced conformance cases (large scalars, deep
nesting, resource-limit boundaries — see
[`docs/corpus-design/README.md`](../../docs/corpus-design/README.md), §9).

Generator-backed cases live alongside hand-written cases in their suite
directories. The TypeScript runner expands their `generator` fields when
it loads the Lima 2.1 suite. For example,
`corpus/lima-2/core-scalar-limit-above.json` uses `repeated-scalar`.
Python, Rust and Go run that suite through their probes.
