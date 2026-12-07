# Contributing

The TypeScript package implements Lima 2.0. Rust and Go implement the earlier Core and References
specifications. [Project instructions](AGENTS.md) · [Reporting a vulnerability](SECURITY.md)

## Before you start

An issue first, for anything larger than a fix: it saves work on a change that would not fit.
[The Lima specification](docs/lima-spec.md) and [conformance corpus](corpus/lima-2/) define Lima 2.0.
The earlier specifications and suites remain normative for their implementations. A report says whether it is a defect of an
implementation, of the corpus, or an ambiguity of a specification.

## Set up

Clone the repository and run these commands from its root with [mise](https://mise.jdx.dev) installed.

```sh
mise install
mise exec -- ./check.sh
```

With mise activated in your shell (`mise activate`), you can omit the `mise exec --` prefix. On Windows, run
`./check.sh` in Git Bash.

[`mise.toml`](mise.toml) pins Bun, Node.js, Go and gitleaks for local development and CI; the TypeScript package declares its Node.js minimum in `js/package.json`. The gate also needs Cargo with rustfmt and Clippy. Without a toolchain it skips the
checks that need it and says so; CI requires every toolchain. The same gate checks the editor builds, tests and generated grammar.

## The gate

`./check.sh` passes before every commit. It checks the test-file convention, the three implementations with their
tests, the conformance corpus, that `docs/facts.lima` and the documents state what is measured, and strict Core readings against the
reference YAML. It also scans history and staged changes for secrets. Run it on its own and read its exit status.

Run `./check.sh --release` for the TypeScript mutation campaign before a release.
The ordinary gate checks the mutant inventory. [Campaign report](docs/typescript-mutation-campaign.md)

## Code and commits

- Everything in the repository is English: code, comments, documentation, commits.
- A commit says what it changes in its first line, and why in its body where that is not plain.
- Tests in `js/`, `corpus/runner/` and `compat/` use `node:test` and `node:assert/strict` in
  `<package>/test/**/*.test.ts`; in each of those directories `bun run test` runs them under Bun, `bun run test:node`
  under Node.js.
- A change of behaviour is named under `## [Unreleased]` in the `CHANGELOG.md` of each implementation it touches.

## Releasing

The TypeScript package's major version follows the language. The maintainer versions, tags,
publishes and pushes each package when its release is ready.

For TypeScript, set the version in `js/package.json` and record the user-facing changes in
`js/CHANGELOG.md`. Build `js/` and regenerate the measurements with `bun scripts/facts.ts` at the
repository root. Run the release gate and wait for CI on every supported platform. The maintainer
tags the release `v<version>`, publishes from `js/` with `npm publish` and verifies the published
version with `npm view @limaformat/lima dist-tags`.

Rust and Go keep their own package versions until their ports follow. Their release tags are
`rust/v<version>` and `go/v<version>`. The crate is published from `rust/` with `cargo publish`.
The Go module is served from its tag.

## Pull requests

A pull request does one thing, with its tests and its documentation, and passes the gate. Contributions are under the
project's [ISC license](LICENSE).
