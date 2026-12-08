"""Leave in a directory the archives of a release that PyPI still lacks. PyPI takes the files of a release one by one
and never takes a file name twice. When an upload stops after the first file, a second run that sends both is refused
at the file PyPI has, and the other never arrives. So the job that publishes asks first which files PyPI serves of the
version, and uploads the rest.

    python python/scripts/pypi_missing.py <index> <name> <version> <directory>

<index> is the address of PyPI, https://pypi.org, and <directory> holds the attested archives and nothing else. Every
file that PyPI serves of <name> <version> must be one of them, with the same SHA-256. Such a file is removed from
<directory>, which then holds what is left to upload, and `missing=<count>` is printed as the output of the job's
step. A file on PyPI of another name or of other bytes ends the run with exit status 1, the reasons on standard error
and the directory as it was, and so does an answer of PyPI that cannot be read.

It is a Python script without dependencies because the job that publishes installs no tool for it: the runner's own
Python runs it.
"""
import hashlib
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import quote, urlsplit

# The answer for a release of two files takes a few thousand bytes.
ANSWER_LIMIT = 4 * 1024 * 1024
SECONDS = 60


class Unreadable(Exception):
    """PyPI gave no answer that says which files it serves."""


def served(index: str, name: str, version: str) -> dict[str, str]:
    """The SHA-256 of every file that PyPI serves of the release, by file name. Empty when PyPI knows no such release,
    which it says with the status 404."""
    if urlsplit(index).scheme not in ('https', 'http'):
        raise Unreadable(f'expected the address of PyPI, as https://pypi.org, found {index}')
    url = f'{index.rstrip("/")}/pypi/{quote(name, safe="")}/{quote(version, safe="")}/json'
    try:
        with urllib.request.urlopen(url, timeout=SECONDS) as response:
            body = response.read(ANSWER_LIMIT + 1)
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return {}
        raise Unreadable(f'{url} answered with the status {error.code}') from error
    except (OSError, ValueError) as error:
        raise Unreadable(f'no answer from {url}: {error}') from error
    if len(body) > ANSWER_LIMIT:
        raise Unreadable(f'{url} answered with more than {ANSWER_LIMIT} bytes')
    try:
        release = json.loads(body)
    except ValueError as error:
        raise Unreadable(f'{url} answered with something other than JSON') from error

    files = release.get('urls') if isinstance(release, dict) else None
    if not isinstance(files, list):
        raise Unreadable(f'{url} answered without the list "urls" of the release\'s files')
    found: dict[str, str] = {}
    for file in files:
        filename = file.get('filename') if isinstance(file, dict) else None
        digests = file.get('digests') if isinstance(file, dict) else None
        sha256 = digests.get('sha256') if isinstance(digests, dict) else None
        if not isinstance(filename, str) or not isinstance(sha256, str) or filename in found:
            raise Unreadable(f'{url} lists a file without one "filename" and its "digests" with "sha256": {file!r}')
        found[filename] = sha256
    return found


def compare(attested: dict[str, str], on_pypi: dict[str, str]) -> tuple[list[str], list[str]]:
    """The attested files that PyPI lacks, and every difference between what PyPI serves and what was attested. Both
    arguments are SHA-256 by file name."""
    differences = []
    for name, sha256 in sorted(on_pypi.items()):
        if name not in attested:
            differences.append(f'PyPI serves {name}, which is no attested archive of this release')
        elif sha256 != attested[name]:
            differences.append(f'PyPI serves {name} with the SHA-256 {sha256}, but the attested file has '
                               f'{attested[name]}')
    return sorted(set(attested) - set(on_pypi)), differences


def main(arguments: list[str]) -> int:
    if len(arguments) != 4:
        print('Usage: python python/scripts/pypi_missing.py <index> <name> <version> <directory>', file=sys.stderr)
        return 2
    index, name, version, directory = arguments
    try:
        archives = sorted(Path(directory).iterdir())
        attested = {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in archives}
        on_pypi = served(index, name, version)
    except OSError as error:
        print(f'cannot read the attested archives in {directory}: {error.strerror}', file=sys.stderr)
        return 1
    except Unreadable as error:
        print(error, file=sys.stderr)
        return 1
    missing, differences = compare(attested, on_pypi)
    if differences:
        for difference in differences:
            print(difference, file=sys.stderr)
        print(f'PyPI serves another {name} {version} than the attested one, so nothing is uploaded', file=sys.stderr)
        return 1
    for path in archives:
        if path.name not in missing:
            print(f'PyPI serves the attested {path.name} already', file=sys.stderr)
            path.unlink()
    print(f'missing={len(missing)}')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
