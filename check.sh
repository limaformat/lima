#!/bin/sh
# Tools: Git, gitleaks, Bun, Node/npm, Go, Cargo with rustfmt and Clippy, and standard
# shell utilities including tar and mktemp. CI requires every toolchain.
# Editors have separate CI jobs.
set -eu
cd "$(dirname "$0")"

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
available "gate" "$(missing_tools tar mktemp)" || fatal=true
js=true
available "JS install/build/typecheck/tests, pack, runner install/typecheck/tests/conformance, facts and differential" \
    "$(missing_tools bun node npm)" || js=false
go=true
available "go vet, go test and differential build/run" "$(missing_tools go)" || go=false

# A rustup proxy can be on PATH even when its component is missing.
rust_missing=$(missing_tools cargo)
cargo-fmt fmt --version >/dev/null 2>&1 || rust_missing="$rust_missing rustfmt"
cargo-clippy clippy --version >/dev/null 2>&1 || rust_missing="$rust_missing Clippy"
rust=true
available "Rust formatting, Clippy, tests and differential build/run" "$rust_missing" || rust=false

gitleaks_pin=8.30.1
scan_missing=$(missing_tools git gitleaks)
if command -v gitleaks >/dev/null 2>&1; then
    if installed=$(gitleaks version); then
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
if "$js"; then
    (
        cd js
        bun install --frozen-lockfile --ignore-scripts
        # Start with an empty dist so removed sources cannot enter the tarball.
        rm -rf dist
        ./node_modules/.bin/tsc -p tsconfig.build.json
        ./node_modules/.bin/tsc --noEmit
        bun test
        bun pm pack --ignore-scripts --destination "$tmp" --quiet
    )
    tar -xzf "$tmp"/*.tgz -C "$tmp"
    # Exercise the same public entry points as the JS suite, inside the tarball.
    mkdir -p "$tmp/package/test"
    cp js/test/package-export.test.ts "$tmp/package/test/"
    (cd "$tmp/package" && bun test ./test/package-export.test.ts)

    (
        cd corpus/runner
        bun install --frozen-lockfile --ignore-scripts
        ./node_modules/.bin/tsc --noEmit
        bun test
        bun src/run.ts
    )
    bun scripts/facts.ts --check
fi

if "$go"; then
    (
        cd go
        go vet -mod=readonly ./...
        # Go's test cache does not track the shared fixtures outside this module.
        go test -mod=readonly -count=1 ./...
    )
fi
if "$rust"; then
    (
        cd rust
        cargo clippy --locked --all-targets -- -D warnings
        cargo test --locked
    )
fi

if "$js" && "$rust" && "$go"; then
    exe=$(go env GOEXE)
    # Keep the probe at the path passed below even when CARGO_TARGET_DIR is set.
    (cd rust && cargo build --locked --release --example differential --target-dir target)
    (cd go && go build -mod=readonly -o "$tmp/differential-go$exe" ./internal/differential)
    # Fixed seeds make failures reproducible. scripts/facts.ts reads these numbers.
    bun corpus/runner/src/differential.ts --rust "rust/target/release/examples/differential$exe" \
        --go "$tmp/differential-go$exe" --seeds 1,2,3,4 --docs 25000
fi
