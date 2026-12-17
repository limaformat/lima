# Lima Go benchmarks

Manual, non-gating performance benchmarks for the Go port. Run them on an
otherwise idle machine; build time and process startup are outside every
timed loop. Numbers from a virtual machine, a container or a shared CI runner
are not numbers to publish. Results compare speed, not syntax
compatibility—Lima deliberately does not implement all of YAML.

## Dependency isolation and YAML choice

This directory is a separate Go module. Its dependencies never enter
`../go.mod`, so the published Lima module remains dependency-free.

The YAML reference is `go.yaml.in/yaml/v3 v3.0.4`. It is the maintained,
canonical successor to the archived `gopkg.in/yaml.v3` repository and keeps
the v3 API. The comparison calls `yaml.Unmarshal` into `any`, while Lima calls
`ParseCore(document, CoreOptions{})`, its strict default. References are never
compared with YAML because YAML has no equivalent feature.

## Reading against YAML in Rust and Python

The six documents of `yaml-documents.json` are read in Rust and Python too,
by Lima's strict Core reader with its default options and by YAML readers
that front matter tools of the language use:

| Run | YAML readers and the call that is timed |
| --- | --- |
| `cargo bench --bench vs_yaml [-- --json]` from `rust/` | yaml-rust2 0.10.4 as gray_matter 0.3 reads: `YamlLoader::load_from_str`, taking the first document. serde_yaml 0.9.34 as Zola reads: `serde_yaml::from_str::<serde_yaml::Value>`. Both are locked dev-dependencies of the crate. |
| `python bench/vs_yaml.py [--json]` from `python/` | PyYAML 6.0.5: `yaml.load(text, Loader=yaml.CSafeLoader)` (libyaml) as python-frontmatter and MkDocs read, and `yaml.load(text, Loader=yaml.SafeLoader)` (pure Python) as Material for MkDocs' blog and MyST-Parser read. |

No lock of the repository holds PyYAML. Install it into a virtual
environment on the host and run the benchmark with that environment's Python
(`Scripts\` in place of `bin/` on Windows):

```sh
python -m venv <environment>
<environment>/bin/pip install pyyaml==6.0.5
cd python
<environment>/bin/python bench/vs_yaml.py
```

Without PyYAML it stops with one line that says so. A PyYAML built without
libyaml has no `CSafeLoader`; the benchmark says so and leaves that reader out.

Before any timing, each benchmark reads every document once with every
reader. A document that a reader refuses stops it with the document's name,
and so does one where a YAML reader's value differs from Lima's. A mapping's
order does not count, a value equals one of its own type only (`true` is not
`1`, `1` is not `1.0`), and an instant of Lima equals what a YAML reader
returns for its timestamp. PyYAML returns a `datetime` of the same instant,
or a `date`, which stands for midnight in UTC. yaml-rust2 and serde_yaml
follow YAML 1.2's core schema, which has no timestamps, and return the text,
which must write the instant as `2024-03-01T09:00:00Z`, or as `2024-03-01`
for midnight in UTC.

Both print per document each reader's median and p95, and Lima's speed as a
multiple of each YAML reader's from the medians, as `js/bench/vs-yaml.ts`
does. With `--json` they print the rows of the cross-language runners, named
by document and implementation: `rust-lima-core`, `rust-yaml-rust2` and
`rust-serde-yaml` in an array, and `python-lima-core`,
`python-pyyaml-csafeloader` and `python-pyyaml-safeloader` as the `results`
of an object that also names `pythonVersion` and `pyyamlVersion`.
`compare.mjs` puts them beside Go's `go-lima-core` and `go-yaml-v3`.

Rust times each reader for the document's iterations in seven samples after
a warm-up, as `cross_language` does. A reader in pure Python is far slower
than those iterations assume, so Python has `timeit`'s autorange warm a
reader up and find the calls of a sample, the fewest that take 0.2 seconds or
more. It takes seven samples and keeps the garbage collector on, as a program
that reads front matter does.

## Writing Core

Run `go test -run '^$' -bench '^BenchmarkWriters$' -benchmem` from `go/bench` to compare
`StringifyCore` and `yaml.Marshal`. Both writers receive the same value from strict Core reading. The six input
documents also drive `js/bench/vs-yaml.ts` and `cargo bench --bench cross_language -- --write`.

## Go benchmark output

```sh
cd go/bench
go test -bench=. -benchmem -count=10
```

This reports Go's calibrated `ns/op`, `B/op`, and `allocs/op`. Error paths are
separate benchmarks. For before/after work:

```sh
go test -bench=. -benchmem -count=10 > before.txt
go test -bench=. -benchmem -count=10 > after.txt
benchstat before.txt after.txt
```

`benchstat` is an optional external developer tool, not a module dependency.
The JSON runner can additionally enforce the repository thresholds (5 percent
for Core and 10 percent for References):

```sh
node regression.mjs before.json after.json
```

## JSON and cross-language comparison

The custom Go runner reports median, p95, min/max, operations per second,
allocations and allocated bytes, plus OS, architecture, CPU, Go version, UTC
timestamp and Git revision:

```sh
cd go/bench
go run ./cmd/benchjson -samples 9 -iterations 2000 > go.json

cd ../../rust
cargo bench --bench cross_language -- --json > ../go/bench/rust.json
cargo bench --bench vs_yaml -- --json > ../go/bench/rust-yaml.json

cd ../js
bun run bench:cross-language -- --json > ../go/bench/js.json

cd ../python
<environment>/bin/python bench/vs_yaml.py --json > ../go/bench/python-yaml.json

cd ../go/bench
node compare.mjs go.json rust.json js.json rust-yaml.json python-yaml.json
```

The Python environment is the one with PyYAML from the section above.

The six Go-vs-YAML documents are those of `js/bench/vs-yaml.ts`,
`rust/benches/vs_yaml.rs` and `python/bench/vs_yaml.py`. The
cross-language scripts share names, document construction, warm-up, seven or
more independent samples, median/p95 output, and the Core/References/scaling
scenarios. In Go and in `js/bench/cross-language.ts` a scenario reads in
strict mode, the default, unless its name pairs it with a strict one: `core
typical`, `references no references` and `core front matter with blocks`
read in non-strict mode. `rust/benches/cross_language.rs` reads every
scenario in non-strict mode, apart from those whose name says strict.

Use release/optimized execution (`go test`, Rust's `cargo bench`, and Bun).
Run all languages on the same machine under the same CPU governor and quiet
system load. Cross-runtime results are contextual measurements, not an
absolute language ranking: allocators, garbage collectors, APIs and runtime
warm-up differ. The Rust and Go harnesses build each set of partials once and
pass it to every call: Rust's `ParseMode::References` borrows the set, and Go
puts the same map into the options of each call. The JavaScript harness
builds its options and its set of partials inside the timed call in two
scenarios, `references small document` and `references large partial copies`;
the large value of the second is built once. What a reader does with the
partials on each call, validating and copying them, is part of what is
measured in all three.

The JSON aggregator does not combine unlike scenario names and does not claim
statistical significance. Preserve raw files with the runtime/compiler
versions and Git revision when publishing any result.

## Scenario inventory

Lima versus YAML, Core only (Go, TypeScript, Rust and Python):

1. typical blog post (nine flat keys)
2. nested author plus block tag array
3. SEO-heavy nested mappings
4. 50-tag block array
5. ten author mappings
6. 50 mixed scalar keys

Cross-language Lima:

- typical Core and reference-free References parses
- document references plus a partial
- maximum permitted nesting and 128 top-level keys
- wide block array and interpolation-heavy input
- repeated copies of a large partial
- Go and Rust only: one direct reference, a path into a partial mapping, and
  a reference on a joined line of a block scalar
- Rust only: a chain of three references, and 200 copies of one mapping
- key-count and reference-count scaling sweeps
- strict mode: the typical document through Core and References, and a front
  matter with a mapping, a list, object items and a `|` scalar, strict and
  non-strict
- separate Go error-path benchmarks
