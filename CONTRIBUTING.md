# Contributing

The TypeScript and Python packages and the Go module implement Lima 2.1. Rust implements the earlier Core and
References specifications. [Project instructions](AGENTS.md) · [Reporting a vulnerability](SECURITY.md)

## Before you start

An issue first, for anything larger than a fix: it saves work on a change that would not fit.
[The Lima specification](docs/lima-spec.md) and [conformance corpus](corpus/lima-2/) define Lima 2.1.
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

[`mise.toml`](mise.toml) pins Bun, Node.js, Go, Python and gitleaks for local development and CI; the TypeScript package declares its Node.js minimum in `js/package.json`, the Python package its Python minimum in `python/pyproject.toml`. The gate also needs Cargo with rustfmt and Clippy, and pytest (`pip install --group python/pyproject.toml:test`). Without a toolchain it skips the
checks that need it and says so; CI requires every toolchain. The same gate checks the editor builds, tests and generated grammar.

## The gate

`./check.sh` passes before every commit. It checks the test-file convention, the four implementations with their
tests, the conformance corpus (for Python and Go through their probes, each with a differential run against
TypeScript; Python's part is `scripts/check-python.sh`), Go's formatting, that `docs/facts.lima` and the documents state what is measured, and strict Core readings against the
reference YAML. It also scans history and staged changes for secrets. Run it on its own and read its exit status.

Run `./check.sh --release` for the TypeScript mutation campaign before a release.
The ordinary gate checks the mutant inventory. [Campaign report](docs/typescript-mutation-campaign.md)

## Code and commits

- Everything in the repository is English: code, comments, documentation, commits.
- A commit says what it changes in its first line, and why in its body where that is not plain.
- Tests in `js/`, `corpus/runner/` and `compat/` use `node:test` and `node:assert/strict` in
  `<package>/test/**/*.test.ts`; in each of those directories `bun run test` runs them under Bun, `bun run test:node`
  under Node.js. Python tests use pytest in `python/tests/test_*.py`; run `python -m pytest` in `python/`. Go tests use
  the `testing` package in `go/**/*_test.go`; run `go test ./...` in `go/`.
- A change of behaviour is named under `## [Unreleased]` in the `CHANGELOG.md` of each implementation it touches.

## Releasing

The major version of the TypeScript package, the Go module, the language server and the VS Code extension follows the
language. Rust keeps its own package version until its port follows. The maintainer versions, tags and pushes each
package when its release is ready.

### npm packages

The [release workflow](.github/workflows/release.yml) publishes the two npm packages. Pushing a package's tag starts
it; any other tag publishes nothing.

| Package | Directory | Tag |
| --- | --- | --- |
| `@limaformat/lima` | `js/` | `v<version>` |
| `@limaformat/lima-language-server` | `editors/lsp/` | `lsp/v<version>` |

Before the first release:

- The environment `release` in the repository's settings, with the maintainer as required reviewer.
- A tag ruleset for `v*` and `lsp/v*` that restricts creation to the maintainer and forbids updates and deletions. A
  release that needs another commit then takes the next version.
- An npm CLI with the `trust` and `stage` commands, npm 11.15 or later, logged in with write access to the package and
  with 2FA. The workflow stages with the npm of the pinned Node.js: `mise exec -- npm stage publish --help` succeeds
  before the first tag.
- A trusted publisher for each package in its npm settings. It names the repository `limaformat/lima`, the workflow
  `release.yml` and the environment `release`, and allows staging. The same from the command line:

  ```sh
  npm trust github <package> --repo limaformat/lima --file release.yml --env release --allow-stage-publish
  ```

  A new trusted publisher expires if no workflow run uses it before its deadline. Create it right before the package's
  first tag.

For each release, set the version in the package's `package.json` and date the release in its `CHANGELOG.md`. Build
`js/` and regenerate the measurements with `bun scripts/facts.ts` at the repository root. Run the release gate and wait
for CI on every supported platform. Then put an annotated tag on the reviewed commit on `main` and push the tag on its
own: GitHub starts no workflow when one push brings more than three tags.

```sh
git tag -a v<version> -m "Lima <version>"
git push origin v<version>

git tag -a lsp/v<version> -m "Lima language server <version>"
git push origin lsp/v<version>
```

The language server bundles the Lima source of the commit its tag names, not a published `@limaformat/lima`. To release
both packages from one source, put both tags on the same commit.

The workflow:

1. Stops unless the tag names the version in the package's `package.json`, written without build metadata.
2. Runs the gate on Linux, macOS and Windows.
3. Builds and packs the package without write permission. It stops unless the archive holds the tag's package and
   version.
4. Attests the build provenance of the archive.
5. Waits for the maintainer to approve the environment `release`.
6. Creates the GitHub release of the tag with the package archive and its `SHA256SUMS`.
7. Stages the package on npm by trusted publishing, which needs no token. npm adds its own provenance.

Before approving the environment, check that the tag on GitHub names the reviewed commit on `main`. This prints the
commit behind the tag and the head of `main`, which are the same unless `main` has moved on since.

```sh
git ls-remote origin 'refs/tags/<tag>^{}' refs/heads/main
```

Steps 6 and 7 are two jobs that run in parallel, so either can fail alone; re-run a failed job from the page of the
run. Publish on npm only when both have succeeded: the release holds the archive and `SHA256SUMS`, the staged entry is
the tag's package and version, and its archive is the one the workflow attested. `npm stage approve` asks for 2FA.

```sh
gh release view <tag> --repo limaformat/lima
npm stage list <package>
npm stage download <stage-id>
gh attestation verify <downloaded-archive> --repo limaformat/lima
npm stage approve <stage-id>
npm view <package> dist-tags
```

A version with a `-` is a prerelease on GitHub and goes to npm under the dist-tag `next`.

### VS Code extension

The workflow does not publish the VS Code extension. Set the version in `editors/vscode/package.json` and date the
release in its `CHANGELOG.md`. The maintainer packages the release commit in `editors/vscode/` and publishes the same
VSIX to the Visual Studio Marketplace, with the token in `VSCE_PAT`, and to Open VSX, with the token in `OVSX_PAT`.

```sh
cd editors/vscode
bun install --frozen-lockfile
bun run package
bunx vsce publish --packagePath vscode-lima-<version>.vsix
bun run publish:openvsx
```

### Rust and Go

The release tags are `rust/v<version>` and `go/v<version>`. Neither starts the workflow. The crate is published from
`rust/` with `cargo publish`. The Go module is served from its tag.

## Pull requests

A pull request does one thing, with its tests and its documentation, and passes the gate. Contributions are under the
project's [ISC license](LICENSE).
