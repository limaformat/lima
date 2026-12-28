# Contributing

The TypeScript and Python packages, the Rust crate and the Go module implement Lima 2.4.
[Project instructions](AGENTS.md) · [Reporting a vulnerability](SECURITY.md)

## Before you start

An issue first, for anything larger than a fix: it saves work on a change that would not fit.
[The Lima specification](docs/lima-spec.md) and [conformance corpus](corpus/lima-2/) define Lima 2.4.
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
TypeScript; Python's part is `scripts/check-python.sh`, Go's `scripts/check-go.sh`), the front matter fences suite and the differential run of the
split through the same probes, the command-line checker by the command it builds, under Bun
and Node.js, its action by the program it runs, and the template of its pre-commit hook against its manifest, the
formatting of Rust and Go, that `docs/facts.lima` and the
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
when its release is ready.

A release workflow releases a package when its tag is pushed. Any other tag releases nothing.

| Package | Directory | Tag | Workflow | Published |
| --- | --- | --- | --- | --- |
| `@limaformat/lima` | `js/` | `v<version>` | [`release.yml`](.github/workflows/release.yml) | staged on npm |
| `@limaformat/lima-language-server` | `editors/lsp/` | `lsp/v<version>` | [`release.yml`](.github/workflows/release.yml) | staged on npm |
| `@limaformat/cli` | `cli/` | `cli/v<version>` | [`release.yml`](.github/workflows/release.yml) | staged on npm |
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
  `cli/v*`, `python/v*`, `rust/v*` and `go/v*`. A `*` matches no slash, so `v*` covers none of the others: every
  pattern has a rule of its own, and `cli/v*` is the newest of them. The environment needs no secret.
- The two tag rulesets of the repository, each with all six patterns as its targets. Add `cli/v*` to both: a
  workflow of another repository runs the action of the command-line checker at such a tag.

  | Ruleset | Restricts | Bypass |
  | --- | --- | --- |
  | "Release tags: creation" | creations | the repository admin |
  | "Release tags: immutable" | updates, deletions and force pushes | none |

  They are two because a bypass covers every rule of its ruleset: in one ruleset, whoever may create a release tag
  could also move or delete it while the environment waits for approval. A release that needs another commit takes
  the next version.
- The repository `limaformat/lima-pre-commit`, public, for the [pre-commit hook](#pre-commit-hook) of the command-line
  checker. It holds what a release copies into it and nothing else.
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

  npm accepts a trusted publisher only for a package that exists, and has nothing like PyPI's pending publisher. A new
  npm package therefore starts with a placeholder that the maintainer publishes once by hand, with 2FA: version
  `0.0.0-bootstrap`, which holds a `package.json` and a README that points to the first release.

  ```sh
  npm publish --access public --tag bootstrap
  npm deprecate <package>@0.0.0-bootstrap "Placeholder that sets up trusted publishing; use <first version> or later"
  ```

  npm sets `latest` to the placeholder all the same, and the registry adds a version `0.0.0-stage` of its own; deprecate
  that one too. The first real version is then an ordinary release by its tag and takes `latest`. Remove the dist-tag
  `bootstrap` afterwards: `npm dist-tag rm <package> bootstrap`. `@limaformat/cli` has its placeholder.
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
| `@limaformat/lima` | `version` in `js/package.json` and `js/src/version.ts`. The gate compares them. |
| The other npm packages | `version` in the package's `package.json`. For `@limaformat/cli`, `cli/README.md` names the tag of that version where it shows the action, and the template of the pre-commit hook, `cli/pre-commit/`, names the version in its hook and, as `cli/README.md` does, in the `rev` that its README shows. The gate compares each. |
| `limaformat` | `version` under `[project]` in `python/pyproject.toml`. A pre-release is `a<n>`, `b<n>` or `rc<n>` right after the patch number, as in `2.2.0rc1`. |
| `lima` | `version` under `[package]` in `rust/Cargo.toml`. Then run `cargo update --workspace` in `rust/`, so that `rust/Cargo.lock` names it too. |
| The Go module | The tag alone: `go/go.mod` states the module path, which ends in `/v<major>` from major version 2 on. The dated heading of `go/CHANGELOG.md` names the version. |

Build `js/` and regenerate the measurements with `bun scripts/facts.ts` at the repository root. Run the release gate and
wait for CI on every supported platform. The tag script prints what a tag would release from the checked-out
manifests, or why it would release nothing. It also refuses a tag unless the latest release of its package's
`CHANGELOG.md`, the first level-2 heading other than Unreleased, is that version with its date,
`## [<version>] — <YYYY-MM-DD>` (`## <version> — <YYYY-MM-DD>` for the language server), so a tag of a release older
than the newest one, a backport, releases nothing. Each workflow runs it first, with its own file name, and stops at a
tag of another workflow:

```sh
bun scripts/release-tag.ts <tag>
```

Then put an annotated tag on the reviewed commit on `main` and push the tag on its own: GitHub starts no workflow when
one push brings more than three tags.

```sh
git tag -a v<version> -m "Lima for TypeScript <version>"
git push origin v<version>

git tag -a lsp/v<version> -m "Lima language server <version>"
git push origin lsp/v<version>

git tag -a cli/v<version> -m "Lima command-line checker <version>"
git push origin cli/v<version>

git tag -a python/v<version> -m "Lima for Python <version>"
git push origin python/v<version>

git tag -a rust/v<version> -m "Lima for Rust <version>"
git push origin rust/v<version>

git tag -a go/v<version> -m "Lima for Go <version>"
git push origin go/v<version>
```

The language server and the command-line checker bundle the Lima source of the commit their tag names, not a published
`@limaformat/lima`. To release several packages from one source, put their tags on the same commit.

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
or replaced by another of its name while the environment waited stops the release. Each of them first checks that it
received a decimal ID: GitHub drops a job output that matches a masked value, and a download without an ID would take
every artifact of the run.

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

The tag `cli/v<version>` is also the ref at which a workflow of another repository uses the action of the command-line
checker, [`actions/check`](actions/check/action.yml): `uses: limaformat/lima/actions/check@cli/v<version>`. The action
has no tag of its own. It runs the command from the source at its ref with the runner's Node.js, so at the tag it runs
the command that the tag released, and it needs nothing from npm. CI runs the action on Linux, macOS and Windows from
the checkout ([`ci.yml`](.github/workflows/ci.yml)), so the gate of a release has run the action of the tag.

After updating the `yaml` pin and its lockfiles, run `bun scripts/vendor-yaml.ts` from the repository root to copy the
installed browser build, declarations and license for the action. Run `bun editors/shared/scripts/generate-third-party-notices.ts`
to refresh the notices for the packages that bundle it. `./check.sh` checks the vendored files and the notices.

### pre-commit hook

The pre-commit hook of the command-line checker has a repository of its own, `limaformat/lima-pre-commit`, whose tags
are `v<version>` and nothing else. `pre-commit autoupdate` moves a configuration to a tag of the hook's repository
whatever package the tag names: in this repository it would move to `python/v<version>`, or to `v<version>` of the
Lima package. [`cli/pre-commit/`](cli/pre-commit/) is the template of the mirror: the hook, its README and the
license. The gate holds its version and its minimum Node.js to `cli/package.json`, so the template at a release tag
is the hook of that release.

The hook installs `@limaformat/cli@<version>` from npm, so the mirror follows the npm release. Once
`npm view @limaformat/cli dist-tags` shows the version, copy the directory as it is at the tag into a clone of the
mirror, here beside the clone of this repository, and commit it:

```sh
cd lima-pre-commit
git rm -r --quiet --ignore-unmatch .
git -C ../lima archive cli/v<version>:cli/pre-commit | tar -xf -
git add --all
git commit -m "lima check <version>"
```

Before the tag, use the commit as a repository would: from a new repository and an empty cache of pre-commit, so
that pre-commit installs Node.js and the package anew. It needs pre-commit 4.7.0 or later and the network. The first
run passes: `clean.md` is staged, and `unrelated.md`, which has an error, is not. The second fails for `bad.mdx`
alone. The configuration names the clone by its path, which Node.js writes as a JSON string. A JSON string is a quoted
scalar of YAML, so a space, a `#` or a quote in the path comes through. A character beyond printable ASCII is written
as an escape of YAML, so that no reader of the configuration has to take it as it stands.

```sh
mirror=$PWD
export PRE_COMMIT_HOME=$(mktemp -d)
cd "$(mktemp -d)"
git init --quiet
node -e 'const [repo, rev] = process.argv.slice(1).map(text => JSON.stringify(text)
    .replace(/[^\x20-\x7E]/gu, character => "\\U" + character.codePointAt(0).toString(16).padStart(8, "0")))
console.log(`repos:\n  - repo: ${repo}\n    rev: ${rev}\n    hooks:\n      - id: lima-check`)' \
    "$mirror" "$(git -C "$mirror" rev-parse HEAD)" > .pre-commit-config.yaml
printf -- '---\ntitle: Clean\n---\n' > clean.md
printf -- '---\ntags: [[1]]\n---\n' > bad.mdx
cp bad.mdx unrelated.md

git add clean.md
pre-commit run    # lima check ... Passed
git add bad.mdx
pre-commit run    # lima check ... Failed, with the error of bad.mdx and no line of unrelated.md
```

Then tag the commit and push both.

```sh
cd "$mirror"
git tag -a v<version> -m "lima check <version>"
git push origin HEAD v<version>
```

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
