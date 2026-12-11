#!/bin/sh
# Tools: Git, gitleaks, Bun, Node (see js/package.json) with npm, Go with gofmt, Cargo with rustfmt and Clippy, Python
# (see python/pyproject.toml) with pytest, and standard shell utilities including tar and mktemp. CI requires every
# toolchain.
# PYTHON names the Python interpreter; by default the first of python3 and python that runs.
# On Windows, run `./check.sh` in Git Bash.
set -eu
cd "$(dirname "$0")"

release=false
case "$#:${1:-}" in
    0:) ;;
    1:--release) release=true ;;
    *) echo 'Usage: ./check.sh [--release]' >&2; exit 2 ;;
esac

missing_tools() {
    for tool do
        command -v "$tool" >/dev/null 2>&1 || printf ' %s' "$tool"
    done
}
problems=
available() {
    [ -z "$2" ] && return 0
    problems="$problems
  $1 (unavailable:$2)"
    return 1
}

fatal=false
available "gate" "$(missing_tools node tar mktemp)" || fatal=true
js=true
available "JS and CLI install/build/typecheck/tests and pack, runner and compat install/typecheck/tests, conformance" \
    "$(missing_tools bun npm git)" || js=false
# Go reads go/go.mod for the facts and for a release tag, and the go.mod of a module zip for its notices. The
# tests of these that have Go read one are among the JS and the Python tests and skip themselves without Go.
facts=true
available "generated facts, and the tests of the facts, the release tag and the notices that have Go read go.mod" \
    "$(missing_tools bun npm git go)" || facts=false
if "$release" && ! { "$js" && "$facts"; }; then fatal=true; fi
editors=true
available "editor typechecks, tests, generated grammar and notices, builds and packages" "$(missing_tools bun go npm)" ||
    editors=false
go=true
available "Go formatting, go vet, go test, the module as Go packs it, and the corpus and differential runs through its probe" \
    "$(missing_tools go gofmt bun git)" || go=false
# A checkout of a release tag takes no more than these, so a gate without Go has it too.
tagged=true
available "the tag of the command-line checker, released in a checkout of that tag" "$(missing_tools bun git)" ||
    tagged=false

python_minimum=$(sed -En 's/^requires-python = ">=([0-9]+\.[0-9]+)"$/\1/p' python/pyproject.toml)
if [ -z "$python_minimum" ]; then
    printf 'Expected requires-python = ">=<major>.<minor>" in python/pyproject.toml\n' >&2
    exit 1
fi
# The interpreter must run, be recent enough and have pytest. A placeholder named python3 can exist on Windows.
python_usable() {
    "$1" -c 'import sys, pytest; sys.exit(sys.version_info[:2] < tuple(map(int, sys.argv[1].split("."))))' \
        "$python_minimum" >/dev/null 2>&1
}
python_command=${PYTHON:-}
if [ -z "$python_command" ]; then
    for candidate in python3 python; do
        if command -v "$candidate" >/dev/null 2>&1 && python_usable "$candidate"; then
            python_command=$candidate
            break
        fi
    done
fi
python_missing=$(missing_tools bun)
if [ -z "$python_command" ] || ! python_usable "$python_command"; then
    python_missing="$python_missing Python $python_minimum or later with pytest"
fi
python=true
available "Python tests, the corpus and differential runs through its probe, and the license notices in every archive" \
    "$python_missing" || python=false

# A rustup proxy can be on PATH even when its component is missing.
rust_missing=$(missing_tools cargo bun)
cargo-fmt fmt --version >/dev/null 2>&1 || rust_missing="$rust_missing rustfmt"
cargo-clippy clippy --version >/dev/null 2>&1 || rust_missing="$rust_missing Clippy"
rust=true
available "Rust formatting, Clippy, tests, and the corpus and differential runs through its probe" "$rust_missing" ||
    rust=false

gitleaks_pin=$(sed -En 's/^gitleaks = "([0-9]+\.[0-9]+\.[0-9]+)"$/\1/p' mise.toml)
case "$gitleaks_pin" in
    ''|*[!0-9.]*)
        printf 'Expected one exact gitleaks version in mise.toml\n' >&2
        exit 1
        ;;
esac
scan_missing=$(missing_tools git gitleaks)
# Shell command substitution removes trailing LF. Native tools may write CRLF.
cr=$(printf '\r')
if command -v gitleaks >/dev/null 2>&1; then
    if installed=$(gitleaks version); then
        installed=${installed%"$cr"}
        if [ "$installed" != "$gitleaks_pin" ]; then
            scan_missing="$scan_missing gitleaks version '$installed'"
        fi
    else
        scan_missing="$scan_missing gitleaks version command failed"
        fatal=true
    fi
fi
scan=true
available "gitleaks $gitleaks_pin on commits and locally staged changes" "$scan_missing" || scan=false

if command -v node >/dev/null 2>&1; then
    node js/scripts/check-node-version.cjs
    node js/scripts/check-test-files.ts
fi

ci=${CI:-false}
if [ -n "$problems" ]; then
    if "$fatal" || [ "$ci" != false ]; then
        printf 'Cannot run required checks:%s\n' "$problems" >&2
        exit 1
    fi
    printf 'Skipping unavailable checks:%s\n' "$problems" >&2
fi

set -x
if "$scan"; then
    gitleaks git --redact
    # CI checks out a commit with nothing staged.
    if [ "$ci" = false ]; then
        gitleaks git --redact --pre-commit --staged
    fi
fi
if "$rust"; then
    # cargo-fmt is the formatter behind `cargo fmt`. It has no --locked option.
    (cd rust && cargo-fmt fmt --check)
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# A package carries its license notices in its directory and in each archive that is named: Lima's license, the
# Unicode license for its Unicode tables, and the licenses of the packages it bundles.
notices() {
    if "$python"; then
        "$python_command" python/scripts/check_notices.py "$@"
    fi
}
# Bun stops a test after five seconds unless told otherwise. A test whose time grows with the corpus or a generator
# passes that on a slow or busy machine, so every Bun run of the gate names a limit far from any test's time. The
# package scripts name the same one, and Node has none.
bun_test_timeout=300000
if "$js"; then
    (
        cd js
        bun install --frozen-lockfile --ignore-scripts
        # Start with an empty dist so removed sources cannot enter the tarball.
        rm -rf dist
        node node_modules/typescript/bin/tsc -p tsconfig.build.json
        node node_modules/typescript/bin/tsc --noEmit
        npm --ignore-scripts test
        npm --ignore-scripts run test:node
        bun pm pack --ignore-scripts --destination "$tmp" --quiet
    )
    notices js "$tmp"/*.tgz
    tar -xzf "$tmp"/*.tgz -C "$tmp"
    # Exercise the tarball through the public package name from a clean consumer.
    mkdir -p "$tmp/node_modules/@limaformat"
    mv "$tmp/package" "$tmp/node_modules/@limaformat/lima"
    printf '%s\n' '{"type":"module"}' > "$tmp/package.json"
    cp js/test/package-export.test.ts js/test/package-consumer.ts "$tmp/"
    (
        cd "$tmp"
        bun test --timeout "$bun_test_timeout" ./package-export.test.ts
        node --test ./package-export.test.ts
    )
    (
        set -- --noEmit --strict --target ES2022 --skipLibCheck false "$tmp/package-consumer.ts"
        for compiler in typescript typescript-classic; do
            node "js/node_modules/$compiler/bin/tsc" "$@" --module NodeNext --moduleResolution NodeNext
            node "js/node_modules/$compiler/bin/tsc" "$@" --module ESNext --moduleResolution Bundler
        done
    )

    (
        cd corpus/runner
        bun install --frozen-lockfile --ignore-scripts
        node node_modules/typescript/bin/tsc --noEmit
        npm --ignore-scripts test
        npm --ignore-scripts run test:node
        # The fences suite and the differential run of the split, through the probe of the reference itself.
        bun src/front-matter.ts --probe bun src/lima-2/typescript-probe.ts
        bun src/front-matter-differential.ts --probe bun src/lima-2/typescript-probe.ts
    )
    (
        cd compat
        bun install --frozen-lockfile --ignore-scripts
        node node_modules/typescript/bin/tsc --noEmit
        npm --ignore-scripts test
        npm --ignore-scripts run test:node
    )
    (
        cd cli
        bun install --frozen-lockfile --ignore-scripts
        node node_modules/typescript/bin/tsc --noEmit
        # The tests run the command as it is built, under Bun and under Node.
        bun run build
        npm --ignore-scripts test
        npm --ignore-scripts run test:node
    )
    # The archive as a release packs it.
    mkdir "$tmp/cli"
    (cd cli && bun pm pack --ignore-scripts --destination "$tmp/cli" --quiet)
    notices cli "$tmp"/cli/*.tgz
    bun corpus/runner/src/lima-2/examples.ts --check
    if "$facts"; then
        bun scripts/facts.ts --check
    fi
    bun js/scripts/mutation.ts --baseline
fi
if "$python"; then
    sh scripts/check-python.sh "$python_command"
fi
if "$editors"; then
    for editor in vscode lsp; do
        (
            cd "editors/$editor"
            bun install --frozen-lockfile --ignore-scripts
            node node_modules/typescript/bin/tsc --noEmit
            bun test --timeout "$bun_test_timeout"
            bun run build
        )
    done
    bun editors/shared/scripts/generate-grammar-fragments.ts --check
    bun editors/shared/scripts/generate-third-party-notices.ts --check
    bun test --timeout "$bun_test_timeout" ./editors/shared
    # The archives as a release packs them: the language server for npm, and the VSIX.
    mkdir "$tmp/lsp"
    (cd editors/lsp && bun pm pack --ignore-scripts --destination "$tmp/lsp" --quiet)
    notices editors/lsp "$tmp"/lsp/*.tgz
    (cd editors/vscode && bun run package --out "$tmp/lima.vsix")
    notices editors/vscode "$tmp/lima.vsix"
fi

# A release runs this gate on a checkout of its tag, which has no branch. The checkout here is one of the commit HEAD
# and holds the committed scripts. Its tag is that of the command-line checker, which names the commit itself, and the
# version job of release.yml releases that tag there.
# The checkout has no older tag: release-tag.ts reads the tag it is given and a manifest, no tag of the repository.
repository=$PWD
if "$tagged"; then
    git init --quiet "$tmp/tagged"
    git -C "$tmp/tagged" fetch --quiet --no-tags "$repository" HEAD
    git -C "$tmp/tagged" -c advice.detachedHead=false checkout --quiet --detach FETCH_HEAD
    cli_tag=cli/v$(node -p 'require(process.argv[1]).version' "$tmp/tagged/cli/package.json")
    git -C "$tmp/tagged" tag "$cli_tag"
    (cd "$tmp/tagged" && bun scripts/release-tag.ts "$cli_tag" release.yml)
fi
if "$go"; then
    (
        cd go
        # gofmt lists the files it would rewrite and exits 0 all the same.
        unformatted=$(gofmt -l .)
        if [ -n "$unformatted" ]; then
            printf 'gofmt would rewrite:\n%s\n' "$unformatted" >&2
            exit 1
        fi
        go vet -mod=readonly ./...
        # The module and its tests compile where an int has 32 bits.
        GOOS=linux GOARCH=386 go vet -mod=readonly ./...
        # The gate runs the tests, whatever Go's test cache holds.
        go test -mod=readonly -count=1 ./...
    )
    # No release uploads an archive of the Go module: a module proxy has Go pack the commit of a version. So Go packs
    # the commit HEAD here, and the check reads the files that Go's packer kept. A checkout can lie in a Go workspace
    # of several modules, and the packer packs this one all the same: it runs here in a workspace of two.
    mkdir -p "$tmp/workspace/other"
    printf 'module example.com/other\n\ngo 1.22\n' > "$tmp/workspace/other/go.mod"
    (cd "$tmp/workspace" && go work init "$repository/go" ./other)
    go_module=$(GOWORK="$tmp/workspace/go.work" bun scripts/go-module-zip.ts "$tmp/go-module")
    notices go "$go_module"
    # Earlier release tags of Go lie in the history of the checkout of a tag, here beside the tag of another package
    # on the commit. Go then reads that history too, and the packer packs the commit all the same.
    git -C "$tmp/tagged" tag go/v2.0.0 HEAD~1
    notices go "$(bun "$tmp/tagged/scripts/go-module-zip.ts" "$tmp/go-module-tagged")"
    (
        cd corpus/runner
        set -- go run -C ../../go -mod=readonly ./internal/probe
        bun src/lima-2.ts --probe "$@"
        bun src/lima-2/differential.ts --probe "$@"
        bun src/front-matter.ts --probe "$@"
        bun src/front-matter-differential.ts --probe "$@"
    )
fi
if "$rust"; then
    (
        cd rust
        cargo clippy --locked --all-targets -- -D warnings
        cargo test --locked
        # The crate as a release packages it, uncommitted changes included. The check reads its files, so Cargo
        # need not build the packaged crate once more.
        cargo package --locked --allow-dirty --no-verify --target-dir "$tmp/crate"
    )
    notices rust "$tmp"/crate/package/*.crate
    # The probe is an example of the crate, which `cargo test` has built. Cargo names its file on every system.
    (
        cd corpus/runner
        set -- cargo run --quiet --locked --manifest-path ../../rust/Cargo.toml --example probe
        bun src/lima-2.ts --probe "$@"
        bun src/lima-2/differential.ts --probe "$@"
        bun src/front-matter.ts --probe "$@"
        bun src/front-matter-differential.ts --probe "$@"
    )
fi

if "$release"; then
    bun js/scripts/mutation.ts
fi
