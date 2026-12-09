"""Check that a package carries its license notices, in its directory and in each of its archives.
A package holds Lima's own code under the ISC license and tables generated from the Unicode Character Database, so its
directory has LICENSE and LICENSE-UNICODE, the files of the repository byte for byte. A package that bundles the code
of others has their licenses beside them, in THIRD-PARTY-NOTICES.txt. An archive of the package holds each notice
once, with the bytes of the directory's file, in the directory where its format puts the top of the package:

    npm archive (.tgz)   package/
    crate (.crate)       <name>-<version>/, as the file is named
    sdist (.tar.gz)      <name>-<version>/, as the file is named
    wheel (.whl)         <name>-<version>.dist-info/licenses/
    VSIX (.vsix)         extension/, where vsce names the license LICENSE.txt
    Go module (.zip)     <module>@<version>/, the module of go.mod and the version the file is named after

    python python/scripts/check_notices.py <package directory> [<archive>...]
"""
import re
import sys
import tarfile
import zipfile
from pathlib import Path

REPOSITORY = Path(__file__).resolve().parents[2]
ISC = 'LICENSE'
UNICODE = 'LICENSE-UNICODE'
BUNDLED = 'THIRD-PARTY-NOTICES.txt'


def top(archive: Path, package: Path) -> str:
    """The directory inside an archive that holds the top of its package, by the format the file name gives."""
    name = archive.name
    if name.endswith('.tgz'):
        return 'package/'
    if name.endswith('.vsix'):
        return 'extension/'
    for suffix in ('.crate', '.tar.gz'):
        if name.endswith(suffix):
            return name.removesuffix(suffix) + '/'
    if name.endswith('.whl'):
        # A wheel is named <name>-<version>-<tags>, and neither its name nor its version holds a hyphen.
        return '-'.join(name.split('-')[:2]) + '.dist-info/licenses/'
    if name.endswith('.zip'):
        manifest = package / 'go.mod'
        module = manifest.is_file() and re.search(r'^module[ \t]+(\S+)[ \t]*$', manifest.read_text('utf-8'), re.MULTILINE)
        if not module:
            raise ValueError(f'{name} is a module zip, but {package.name} has no go.mod that names a module')
        return f'{module[1]}@{name.removesuffix(".zip")}/'
    raise ValueError(f'{name} is none of the archives this check reads: .tgz, .crate, .tar.gz, .whl, .vsix and .zip')


def files(archive: Path) -> list[tuple[str, bytes]]:
    """The name and the bytes of every file in a zip or tar archive, as the archive itself says which it is. An
    archive can hold a name twice, and whoever unpacks it keeps the last."""
    if zipfile.is_zipfile(archive):
        with zipfile.ZipFile(archive) as held:
            return [(info.filename, held.read(info)) for info in held.infolist() if not info.is_dir()]
    if tarfile.is_tarfile(archive):
        with tarfile.open(archive) as held:
            return [(member.name, held.extractfile(member).read()) for member in held.getmembers() if member.isfile()]
    raise ValueError(f'{archive.name} is neither a zip nor a tar archive')


def problems(package: Path, archives: list[Path], repository: Path = REPOSITORY) -> list[str]:
    notices = {}
    for name in (ISC, UNICODE):
        if not (package / name).is_file():
            return [f'{package.name} has no {name}']
        notices[name] = (package / name).read_bytes()
        if notices[name] != (repository / name).read_bytes():
            return [f'{name} of {package.name} is not the {name} of the repository']
    if (package / BUNDLED).is_file():
        notices[BUNDLED] = (package / BUNDLED).read_bytes()
    found = []
    for archive in archives:
        try:
            directory = top(archive, package)
            held = files(archive)
        except ValueError as unread:
            found.append(str(unread))
            continue
        for name, expected in notices.items():
            path = directory + ('LICENSE.txt' if name == ISC and archive.name.endswith('.vsix') else name)
            at_path = [data for member, data in held if member == path]
            if not at_path:
                found.append(f'{archive.name} holds no {path}')
            elif len(at_path) > 1:
                found.append(f'{archive.name} holds {len(at_path)} files named {path}')
            elif at_path[0] != expected:
                found.append(f'{path} in {archive.name} is not the {name} of {package.name}')
    return found


if __name__ == '__main__':
    if len(sys.argv) < 2:
        sys.exit('Usage: python python/scripts/check_notices.py <package directory> [<archive>...]')
    found = problems(Path(sys.argv[1]).resolve(), [Path(argument) for argument in sys.argv[2:]])
    for problem in found:
        print(problem, file=sys.stderr)
    sys.exit(1 if found else 0)
