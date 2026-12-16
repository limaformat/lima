# Lima Go benchmarks

Manual, non-gating performance benchmarks for the Go port. Run them on an
otherwise idle machine; build time and process startup are outside every
timed loop. Results compare speed, not syntax compatibility—Lima deliberately
does not implement all of YAML.

## Dependency isolation and YAML choice

This directory is a separate Go module. Its dependencies never enter
`../go.mod`, so the published Lima module remains dependency-free.

The YAML reference is `go.yaml.in/yaml/v3 v3.0.4`. It is the maintained,
canonical successor to the archived `gopkg.in/yaml.v3` repository and keeps
the v3 API. The comparison calls `yaml.Unmarshal` into `any`, while Lima calls
`ParseCore(document, CoreOptions{})`, its strict default. References are never
compared with YAML because YAML has no equivalent feature.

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

cd ../js
bun run bench:cross-language -- --json > ../go/bench/js.json

cd ../go/bench
node compare.mjs go.json rust.json js.json
```

The six Go-vs-YAML documents are identical to `js/bench/vs-yaml.ts`. The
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

Go versus YAML, Core only:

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
