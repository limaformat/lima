#!/bin/sh
# The Python checks of the gate for one interpreter: the package's tests, the corpus and the fences suite through its
# probe and the differential runs against TypeScript. Writes no bytecode or pytest cache into the tree.
# Usage: sh scripts/check-python.sh <python>
set -eu
cd "$(dirname "$0")/.."
if [ "$#" -ne 1 ]; then
    echo 'Usage: sh scripts/check-python.sh <python>' >&2
    exit 2
fi
python=$1
export PYTHONDONTWRITEBYTECODE=1
set -x
(cd python && "$python" -m pytest -p no:cacheprovider -q)
cd corpus/runner
bun src/lima-2.ts --probe "$python" ../../python/tests/probe.py
bun src/lima-2/differential.ts --probe "$python" ../../python/tests/probe.py
bun src/front-matter.ts --probe "$python" ../../python/tests/probe.py
bun src/front-matter-differential.ts --probe "$python" ../../python/tests/probe.py
