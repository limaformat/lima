#!/bin/sh
# Build the sdist of the Python package and, from the sdist, the wheel. CI and a release both build with this script,
# so a release is built by the tools CI built with, each at one release: the pip named here, which installs the
# others and reads a dependency group from 25.1 on; the frontend, in the dependency group build of
# python/pyproject.toml; and the backend, in its [build-system], which the frontend installs into the environment it
# builds in. python/pylock.build.toml locks the same releases with their hashes, so that an environment without a
# package index can install them from their wheels.
# Usage: sh scripts/build-python.sh <python> <directory>
set -eu
if [ "$#" -ne 2 ]; then
    echo 'Usage: sh scripts/build-python.sh <python> <directory>' >&2
    exit 2
fi
python=$1
directory=$2
root=$(dirname "$0")/..
set -x
"$python" -m pip install pip==25.1.1
"$python" -m pip install --group "$root/python/pyproject.toml:build"
"$python" -m build --outdir "$directory" "$root/python"
