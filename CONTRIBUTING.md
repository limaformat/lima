# Contributing

Thank you for helping. Lima is a metadata format with three implementations, TypeScript (`js/`), Rust (`rust/`) and Go
(`go/`), held to one specification and one conformance corpus; [AGENTS.md](AGENTS.md) says what every change asks of
it, from people and from agents alike. A vulnerability is reported as [SECURITY.md](SECURITY.md) says, not in an issue.

## Before you start

An issue first, for anything larger than a fix: it saves work on a change that would not fit. The specifications in
`docs/` (`lima-core-1.0-spec.md`, `lima-references-2.0-spec.md`) are normative: a change of what Lima means starts
there and in the corpus (`corpus/`), never in one implementation alone. A report says whether it is a defect of an
implementation, of the corpus, or an ambiguity of a specification.

## Set up

Clone the repository and run these commands from its root with [mise](https://mise.jdx.dev) installed.

```sh
mise install
mise exec -- ./check.sh
```

With mise activated in your shell (`mise activate`), you can omit the `mise exec --` prefix. On Windows, run
`./check.sh` in Git Bash.

[`mise.toml`](mise.toml) pins Bun, Node.js, Go and gitleaks for local development and CI; the TypeScript package
requires Node.js 24.18.0 or later. The gate also needs Cargo with rustfmt and Clippy. Without a toolchain it skips the
checks that need it and says so; CI requires every toolchain. The same gate checks the editor builds, tests and generated grammar.

## The gate

`./check.sh` passes before every commit. It checks the test-file convention, the three implementations with their
tests, the conformance corpus, that `docs/facts.lima` and the documents state what is measured, a differential run of
the three implementations against each other, and that the history and staged changes hold no secret. Run it on its
own and read its exit status.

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

The three implementations share one version. The maintainer versions, tags, publishes and pushes.

1. Set the version in `js/package.json` and `rust/Cargo.toml`, run `bun scripts/facts.ts`, and turn
   `## [Unreleased]` into `## [<version>] — <date>` in `js/CHANGELOG.md`, `rust/CHANGELOG.md` and `go/CHANGELOG.md`.
2. Push `main` and wait for `CI` on every system.
3. Tag the commit three times with annotated tags, `v<version>`, `rust/v<version>` and `go/v<version>`
   (`git tag -a v<version> -m "Lima <version>"`, and likewise), and push the tags.
4. Publish the TypeScript package from `js/` with `npm publish` (`prepublishOnly` runs its type check and tests first;
   npm asks for 2FA), and the crate from `rust/` with `cargo publish`. The Go module needs no upload: the Go proxy
   serves `github.com/limaformat/lima/go` at the tag `go/v<version>`.
5. Create one GitHub release on `v<version>` for all three, with the changes of the three changelogs as its text.
6. Check it from outside: `npm view @limaformat/lima dist-tags`, the crate's page on crates.io, and
   `go list -m github.com/limaformat/lima/go@v<version>`.

## Pull requests

A pull request does one thing, with its tests and its documentation, and passes the gate. Contributions are under the
project's [ISC license](LICENSE).
