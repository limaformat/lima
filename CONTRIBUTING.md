# Contributing

The TypeScript and Python packages, the Rust crate and the Go module implement Lima 2.1.
[Project instructions](AGENTS.md) · [Reporting a vulnerability](SECURITY.md)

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
tests, the conformance corpus (for Python, Rust and Go through their probes, each with a differential run against
TypeScript; Python's part is `scripts/check-python.sh`), the command-line checker by the command it builds, under Bun
and Node.js, the formatting of Rust and Go, that `docs/facts.lima` and the
documents state what is measured, the rules of the release tags, the shape of the release workflows and the scripts
they run, the license notices in every archive it packs (the Go module as Go packs the last commit), and strict Core
readings against the reference YAML.
It also scans history and staged changes for secrets. Run it on its own and read its exit status.

Run `./check.sh --release` for the TypeScript mutation campaign before a release.
The ordinary gate checks the mutant inventory and runs the unmutated tests in the campaign's copy of the working
tree, so a campaign that could not start fails the gate. [Campaign report](docs/typescript-mutation-campaign.md)

## Code and commits

- Everything in the repository is English: code, comments, documentation, commits.
- A commit says what it changes in its first line, and why in its body where that is not plain.
- Tests in `js/`, `corpus/runner/`, `compat/` and `cli/` use `node:test` and `node:assert/strict` in
  `<package>/test/**/*.test.ts`; in each of those directories `bun run test` runs them under Bun, `bun run test:node`
  under Node.js. Python tests use pytest in `python/tests/test_*.py`; run `python -m pytest` in `python/`. Go tests use
  the `testing` package in `go/**/*_test.go`; run `go test ./...` in `go/`.
- A change of behaviour is named under `## [Unreleased]` in the `CHANGELOG.md` of each implementation it touches.

## Releasing

The major version of the TypeScript and Python packages, the Rust crate, the Go module, the command-line checker, the
language server and the VS Code extension follows the language. The maintainer versions, tags and pushes each package
when its release is ready. The command-line checker `@limaformat/cli` in `cli/` has no release tag yet.

A release workflow releases a package when its tag is pushed. Any other tag releases nothing.

| Package | Directory | Tag | Workflow | Published |
| --- | --- | --- | --- | --- |
| `@limaformat/lima` | `js/` | `v<version>` | [`release.yml`](.github/workflows/release.yml) | staged on npm |
| `@limaformat/lima-language-server` | `editors/lsp/` | `lsp/v<version>` | [`release.yml`](.github/workflows/release.yml) | staged on npm |
| `limaformat` | `python/` | `python/v<version>` | [`release-python.yml`](.github/workflows/release-python.yml) | on PyPI |
| `lima` | `rust/` | `rust/v<version>` | [`release-rust.yml`](.github/workflows/release-rust.yml) | on crates.io |
| `github.com/limaformat/lima/go/v2` | `go/` | `go/v<version>` | [`release-go.yml`](.github/workflows/release-go.yml) | by the Go module proxy, which reads the tag |

Nothing in the repository holds a token of a registry, and no workflow reads a secret. npm, PyPI and crates.io
accept a release by trusted publishing: the registry job proves with a short-lived OIDC token which workflow file of
`limaformat/lima` it runs in, and that it runs in the environment `release`. A registry accepts one workflow file,
its own. A trusted publisher names a file and an environment and no job, so with one file for all registries the
approval of an npm release would carry a token that PyPI and crates.io accept as well.

### Before the first release

The maintainer makes each of these settings once.

- The environment `release` in the repository's settings, with the maintainer as required reviewer. Its deployment
  branches and tags are "Selected branches and tags", with one rule for a tag per pattern: `v*`, `lsp/v*`,
  `python/v*`, `rust/v*` and `go/v*`. A `*` matches no slash, so `v*` covers none of the others: add the three new
  patterns beside the two of the npm packages. The environment needs no secret.
- The two tag rulesets of the repository, each with all five patterns as its targets. Add `python/v*`, `rust/v*` and
  `go/v*` to both.

  | Ruleset | Restricts | Bypass |
  | --- | --- | --- |
  | "Release tags: creation" | creations | the repository admin |
  | "Release tags: immutable" | updates, deletions and force pushes | none |

  They are two because a bypass covers every rule of its ruleset: in one ruleset, whoever may create a release tag
  could also move or delete it while the environment waits for approval. A release that needs another commit takes
  the next version.
- An npm CLI with the `trust` and `stage` commands, npm 11.15 or later, logged in with write access to the package and
  with 2FA. The workflow stages with the npm of the pinned Node.js: `mise exec -- npm stage publish --help` succeeds
  before the first tag.
- A trusted publisher for each npm package in its npm settings. It names the repository `limaformat/lima`, the
  workflow `release.yml` and the environment `release`, and allows staging. The same from the command line:

  ```sh
  npm trust github <package> --repo limaformat/lima --file release.yml --env release --allow-stage-publish
  ```

  A new trusted publisher expires if no workflow run uses it before its deadline. Create it right before the package's
  first tag.
- A pending publisher for `limaformat` on PyPI, under "Publishing" in the account settings, for GitHub Actions:

  | Field | Value |
  | --- | --- |
  | PyPI project name | `limaformat` |
  | Owner | `limaformat` |
  | Repository name | `lima` |
  | Workflow name | `release-python.yml` |
  | Environment name | `release` |

  A pending publisher does not reserve the project name. Create it right before the first `python/v<version>` tag,
  whose release creates the project and makes the publisher an ordinary one of it.
- A trusted publisher for the crate `lima` on crates.io, under "Trusted Publishing" in the crate's settings, for
  GitHub Actions:

  | Field | Value |
  | --- | --- |
  | Repository owner | `limaformat` |
  | Repository name | `lima` |
  | Workflow filename | `release-rust.yml` |
  | Environment | `release` |

- No publisher on PyPI or crates.io that names `release.yml`, the workflow of npm. Remove one that does.

The Go module needs no setting beyond the environment and the two rulesets.

### Every release

Set the version in the package's manifest and date the release in the package's `CHANGELOG.md`.

| Package | The version is |
| --- | --- |
| The npm packages | `version` in the package's `package.json`. |
| `limaformat` | `version` under `[project]` in `python/pyproject.toml`. A pre-release is `a<n>`, `b<n>` or `rc<n>` right after the patch number, as in `2.2.0rc1`. |
| `lima` | `version` under `[package]` in `rust/Cargo.toml`. Then run `cargo update --workspace` in `rust/`, so that `rust/Cargo.lock` names it too. |
| The Go module | The tag alone: `go/go.mod` states the module path, which ends in `/v<major>` from major version 2 on. The dated heading of `go/CHANGELOG.md` names the version. |

Build `js/` and regenerate the measurements with `bun scripts/facts.ts` at the repository root. Run the release gate and
wait for CI on every supported platform. The tag script prints what a tag would release from the checked-out
manifests, or why it would release nothing. Each workflow runs it first, with its own file name, and stops at a tag
of another workflow:

```sh
bun scripts/release-tag.ts <tag>
```

Then put an annotated tag on the reviewed commit on `main` and push the tag on its own: GitHub starts no workflow when
one push brings more than three tags.

```sh
git tag -a v<version> -m "Lima <version>"
git push origin v<version>

git tag -a lsp/v<version> -m "Lima language server <version>"
git push origin lsp/v<version>

git tag -a python/v<version> -m "Lima for Python <version>"
git push origin python/v<version>

git tag -a rust/v<version> -m "Lima for Rust <version>"
git push origin rust/v<version>

git tag -a go/v<version> -m "Lima for Go <version>"
git push origin go/v<version>
```

The language server bundles the Lima source of the commit its tag names, not a published `@limaformat/lima`. To release
several packages from one source, put their tags on the same commit.

The workflow of the tag:

1. Stops unless the tag names the version in the package's manifest, written in its canonical form: without build
   metadata, and for Python as above. For Go it stops unless `go/go.mod` names the module path of the tag's major
   version, and at a version that Go reads as a pseudo-version, such as `2.0.0-20261208000000-deadbeef0000`: Go
   looks for the commit at its end and ignores the tag.
2. Runs the gate on Linux, macOS and Windows.
3. Builds the package without write permission: the npm archive, the Python sdist and the wheel from it, or the
   crate. It stops unless every archive holds the tag's package and version. The Go module has no archive.
4. Attests the build provenance of the archives.
5. Waits for the maintainer to approve the environment `release`.
6. Creates the GitHub release of the tag with the archives and their `SHA256SUMS`, or for Go with a note on how to
   import the module.
7. Hands the package to its registry by trusted publishing: staged on npm, which adds its own provenance, uploaded to
   PyPI, or published on crates.io.

The jobs that build and publish download their tools anew and take none from a cache. The build hands on the ID of
the artifact it uploaded; the attestation and both publishing jobs download that ID, so an artifact that was deleted
or replaced by another of its name while the environment waited stops the release.

Before approving the environment, check that the tag on GitHub names the reviewed commit on `main`. This prints the
commit behind the tag and the head of `main`, which are the same unless `main` has moved on since.

```sh
git ls-remote origin 'refs/tags/<tag>^{}' refs/heads/main
```

Steps 6 and 7 are two jobs that run in parallel, so either can fail alone; re-run a failed job from the page of the
run. The job then downloads the artifact of the first attempt again, so it publishes the attested archives and none
that were built since. A version with a pre-release part is a prerelease on GitHub.

### npm packages

The workflow stages the package, and the maintainer publishes it. Publish on npm only when both jobs have succeeded:
the release holds the archive and `SHA256SUMS`, the staged entry is the tag's package and version, and its archive is
the one the workflow attested. `npm stage approve` asks for 2FA.

```sh
gh release view <tag> --repo limaformat/lima
npm stage list <package>
npm stage download <stage-id>
gh attestation verify <downloaded-archive> --repo limaformat/lima
npm stage approve <stage-id>
npm view <package> dist-tags
```

A version with a `-` goes to npm under the dist-tag `next`.

### Python package and Rust crate

PyPI and crates.io have no staging: approving the environment publishes, and a published version can be yanked and
never replaced. The archives a registry then serves are the ones the workflow attested.

PyPI takes the sdist and the wheel one by one and never takes a file name twice. The PyPI job therefore asks PyPI
first which files it serves of the version. It stops if one of them is not an attested archive, by name and SHA-256,
and uploads the archives PyPI lacks. Re-running the job after an upload that stopped between the two files sends the
missing one, and re-running it after both arrived uploads nothing and succeeds.

Cargo takes no archive to publish: it packages the checkout again and uploads the result. Before the upload it asks
its credential provider for the token and names the archive: name, version and SHA-256. The provider of the crates.io
job, [`crate_token.py`](python/scripts/crate_token.py), gives the token only for the attested crate, so Cargo uploads
that crate or nothing. The job packages with the toolchain release that built the attested crate. If the two crates
still differ, the job fails with both SHA-256 values and has published nothing.

```sh
gh release view <tag> --repo limaformat/lima

pip download limaformat==<version> --no-deps --no-binary :all:
pip download limaformat==<version> --no-deps
gh attestation verify <downloaded-archive> --repo limaformat/lima

curl --location --output lima-<version>.crate https://crates.io/api/v1/crates/lima/<version>/download
gh attestation verify lima-<version>.crate --repo limaformat/lima
```

### Go module

The workflow uploads nothing. Once the tag is pushed, the module proxy serves the version to whoever asks for it,
before the environment is approved or without it: a pushed Go tag is a published version. The workflow adds the gate
and the GitHub release.

```sh
go list -m github.com/limaformat/lima/go/v2@v<version>
```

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

## Pull requests

A pull request does one thing, with its tests and its documentation, and passes the gate. Contributions are under the
project's [ISC license](LICENSE).
