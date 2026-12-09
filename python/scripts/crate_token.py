#!/usr/bin/env python3
"""The credential provider of the job that publishes the crate. Cargo takes no archive to publish: it packages the
checkout again and uploads what that gives. It does say what it is about to upload: it asks its credential provider
for a token, and the request for publishing holds the name, the version and the SHA-256 of the archive that Cargo
then sends. This provider gives the token of crates.io only when the three are those of the attested crate, so Cargo
uploads that crate or nothing.

Cargo's configuration names this file and what was attested, with absolute paths. The key is the one for crates.io;
Cargo reads no registries.crates-io.credential-provider.

    registry.credential-provider = ["<this file>", "<name>", "<version>", "<attested .crate>"]

Cargo runs the file itself, with the one argument --cargo-plugin, and speaks its credential-provider protocol: a JSON
line each way on standard input and output. The three configured values arrive in every request. The token is in the
environment variable CRATES_IO_TOKEN, which Cargo does not read: it gets the token from this program or not at all.

Before it publishes, Cargo asks for a token for reading, which crates.io needs none for. The answer to that is a
placeholder and no credential, so the token leaves this program only in the answer to a publish request for the
attested crate.

It is a Python script without dependencies because the job that publishes installs no tool for it: the runner's own
Python runs it.
"""
import hashlib
import json
import os
import sys
from collections.abc import Mapping
from pathlib import Path

# crates.io accepts a read without a token, and nothing accepts this one.
PLACEHOLDER = 'no-token-for-reading'


def refusal(message: str) -> dict:
    return {'Err': {'kind': 'other', 'message': message, 'caused-by': []}}


def granted(token: str) -> dict:
    """A token for this one request: Cargo keeps none and asks again for every operation."""
    return {'Ok': {'kind': 'get', 'token': token, 'cache': 'never', 'operation_independent': False}}


def answer(request: object, environment: Mapping[str, str]) -> dict:
    """The answer to one request of Cargo: the token, the placeholder or the reason why Cargo gets neither."""
    # Exactly the integer 1: in Python True and 1.0 compare equal to it.
    if not isinstance(request, dict) or type(request.get('v')) is not int or request['v'] != 1:
        return refusal('expected a request of version 1 of the credential-provider protocol')
    arguments = request.get('args')
    if (not isinstance(arguments, list) or len(arguments) != 3
            or not all(isinstance(argument, str) for argument in arguments)):
        return refusal('expected the name, the version and the path of the attested crate as the three arguments '
                       'of the credential provider')
    name, version, attested = arguments
    kind, operation = request.get('kind'), request.get('operation')
    if kind == 'get' and operation == 'read':
        return granted(PLACEHOLDER)
    if kind != 'get' or operation != 'publish':
        return refusal(f'this provider gives a token only to publish {name} {version}, and Cargo asks for the '
                       f'kind {kind!r} and the operation {operation!r}')

    try:
        sha256 = hashlib.sha256(Path(attested).read_bytes()).hexdigest()
    except OSError as error:
        return refusal(f'cannot read the attested crate {attested}: {error.strerror}')
    upload = [request.get(key) for key in ('name', 'vers', 'cksum')]
    if upload != [name, version, sha256]:
        return refusal(f'Cargo is about to upload {upload[0]} {upload[1]} with the SHA-256 {upload[2]}, but the '
                       f'attested crate is {name} {version} with the SHA-256 {sha256}, so it gets no token')
    token = environment.get('CRATES_IO_TOKEN', '')
    if not token:
        return refusal('the environment variable CRATES_IO_TOKEN holds no token')
    return granted(token)


def main() -> int:
    if sys.argv[1:] != ['--cargo-plugin']:
        print('Usage: Cargo runs this file as a credential provider: python/scripts/crate_token.py --cargo-plugin',
              file=sys.stderr)
        return 2
    print(json.dumps({'v': [1]}), flush=True)
    # Cargo closes standard input when it has its answer.
    for line in sys.stdin:
        try:
            request = json.loads(line)
        except ValueError:
            request = None
        print(json.dumps(answer(request, os.environ)), flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
