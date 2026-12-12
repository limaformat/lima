#!/bin/sh
# The Go checks of the gate for the Go on PATH: formatting, go vet on 64 and 32 bits, the package's tests, and the
# corpus and the fences suite through its probe with the differential runs against TypeScript.
# Usage: sh scripts/check-go.sh
set -eu
cd "$(dirname "$0")/.."
if [ "$#" -ne 0 ]; then
    echo 'Usage: sh scripts/check-go.sh' >&2
    exit 2
fi
set -x
go version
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
cd corpus/runner
set -- go run -C ../../go -mod=readonly ./internal/probe
bun src/lima-2.ts --probe "$@"
bun src/lima-2/differential.ts --probe "$@"
bun src/front-matter.ts --probe "$@"
bun src/front-matter-differential.ts --probe "$@"
