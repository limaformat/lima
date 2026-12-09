"""Check that a package carries the license notices of what it holds, in its directory and in each of its archives.
Every package holds tables generated from the Unicode Character Database, so its directory has LICENSE-UNICODE, the
Unicode license of the repository byte for byte. A package that bundles the code of others has their licenses beside
it, in THIRD-PARTY-NOTICES.txt. An archive of the package, whether an npm archive, a VSIX, a crate, an sdist or a
wheel, must hold a file with the name and the bytes of each notice. A Go module has no archive: its directory is the
module, so the directory alone is checked.

    python python/scripts/check_notices.py <package directory> [<archive>...]
"""
import sys
import tarfile
import zipfile
from pathlib import Path, PurePosixPath

REPOSITORY = Path(__file__).resolve().parents[2]
UNICODE = 'LICENSE-UNICODE'
BUNDLED = 'THIRD-PARTY-NOTICES.txt'


def files(archive: Path) -> list[tuple[str, bytes]]:
    """The name and the bytes of every file in a zip or tar archive, as the archive itself says which it is."""
    if zipfile.is_zipfile(archive):
        with zipfile.ZipFile(archive) as held:
            return [(info.filename, held.read(info)) for info in held.infolist() if not info.is_dir()]
    if tarfile.is_tarfile(archive):
        with tarfile.open(archive) as held:
            return [(member.name, held.extractfile(member).read()) for member in held.getmembers() if member.isfile()]
    raise ValueError(f'{archive.name} is neither a zip nor a tar archive')


def problems(package: Path, archives: list[Path], unicode_license: Path = REPOSITORY / UNICODE) -> list[str]:
    notices = {name: (package / name).read_bytes() for name in (UNICODE, BUNDLED) if (package / name).is_file()}
    if UNICODE not in notices:
        return [f'{package.name} has no {UNICODE}, the license of the Unicode data its tables come from']
    if notices[UNICODE] != unicode_license.read_bytes():
        return [f'{UNICODE} of {package.name} is not the {UNICODE} of the repository']
    found = []
    for archive in archives:
        try:
            held = files(archive)
        except ValueError as unread:
            found.append(str(unread))
            continue
        for name, expected in notices.items():
            same_name = [data for member, data in held if PurePosixPath(member).name == name]
            if not same_name:
                found.append(f'{archive.name} holds no {name}')
            elif expected not in same_name:
                found.append(f'{archive.name} holds a {name} that is not the one of {package.name}')
    return found


if __name__ == '__main__':
    if len(sys.argv) < 2:
        sys.exit('Usage: python python/scripts/check_notices.py <package directory> [<archive>...]')
    found = problems(Path(sys.argv[1]).resolve(), [Path(argument) for argument in sys.argv[2:]])
    for problem in found:
        print(problem, file=sys.stderr)
    sys.exit(1 if found else 0)
