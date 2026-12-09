"""Check that a package carries its license notices, in its directory and in each of its archives.
A package holds Lima's own code under the ISC license and tables generated from the Unicode Character Database, so its
directory has LICENSE and LICENSE-UNICODE, the files of the repository byte for byte. A package that bundles the code
of others has their licenses beside them, in THIRD-PARTY-NOTICES.txt. An archive of the package holds each notice
once, as a regular file with the bytes of the directory's file, in the directory where its format puts the top of the
package:

    npm archive (.tgz)   package/
    crate (.crate)       <name>-<version>/, as the file is named
    sdist (.tar.gz)      <name>-<version>/, as the file is named
    wheel (.whl)         <name>-<version>.dist-info/licenses/
    VSIX (.vsix)         extension/, where vsce names the license LICENSE.txt
    Go module (.zip)     <module>@<version>/, the module of go.mod and the version the file is named after

Go itself reads the go.mod of a module zip, so the check of one needs Go. The check guards against the project's own
build omitting, misplacing or altering a notice. It is no validator of hostile archives.

    python python/scripts/check_notices.py <package directory> [<archive>...]
"""
import json
import os
import posixpath
import stat
import subprocess
import sys
import tarfile
import zipfile
from pathlib import Path

REPOSITORY = Path(__file__).resolve().parents[2]
ISC = 'LICENSE'
UNICODE = 'LICENSE-UNICODE'
BUNDLED = 'THIRD-PARTY-NOTICES.txt'
GO_TIMEOUT_SECONDS = 60


def module_path(manifest: Path) -> str:
    """The module path that a go.mod names as Go reads the file, and an empty one for a file without a module line:
    `go mod edit -json` prints it as Module.Path. A reading by line would keep the quotes of a quoted path and find
    no module before a comment. Go reads the file that is named with the toolchain at hand and without a workspace,
    as scripts/facts-sources.ts has it do. A file that Go does not read is an error with Go's message."""
    where = f'{manifest.parent.name}/{manifest.name}'
    try:
        go = subprocess.run(['go', 'mod', 'edit', '-json', str(manifest)], stdin=subprocess.DEVNULL,
                            capture_output=True, encoding='utf-8', timeout=GO_TIMEOUT_SECONDS,
                            env={**os.environ, 'GOTOOLCHAIN': 'local', 'GOWORK': 'off'})
    except (OSError, subprocess.TimeoutExpired) as failed:
        raise ValueError(f'could not read {where}: {failed}') from failed
    if go.returncode != 0:
        raise ValueError(f'could not read {where}: {go.stderr.strip()}')
    return json.loads(go.stdout)['Module']['Path']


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
        module = manifest.is_file() and module_path(manifest)
        if not module:
            raise ValueError(f'{name} is a module zip, but {package.name} has no go.mod that names a module')
        return f'{module}@{name.removesuffix(".zip")}/'
    raise ValueError(f'{name} is none of the archives this check reads: .tgz, .crate, .tar.gz, .whl, .vsix and .zip')


def members(archive: Path) -> list[tuple[str, bytes | None]]:
    """Every member of a zip or tar archive, as the archive itself says which it is: its normalised path, so that
    ./a and a are one path, and its bytes, or None for a member that is no regular file, such as a link. An archive
    can hold a path twice, and whoever unpacks it keeps the last."""
    if zipfile.is_zipfile(archive):
        with zipfile.ZipFile(archive) as held:
            return [(posixpath.normpath(info.filename),
                     None if info.is_dir() or stat.S_ISLNK(info.external_attr >> 16) else held.read(info))
                    for info in held.infolist()]
    if tarfile.is_tarfile(archive):
        with tarfile.open(archive) as held:
            return [(posixpath.normpath(member.name), held.extractfile(member).read() if member.isreg() else None)
                    for member in held.getmembers()]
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
            held = members(archive)
        except ValueError as unread:
            found.append(str(unread))
            continue
        for name, expected in notices.items():
            path = directory + ('LICENSE.txt' if name == ISC and archive.name.endswith('.vsix') else name)
            at_path = [data for member, data in held if member == path]
            if not at_path:
                found.append(f'{archive.name} holds no {path}')
            elif len(at_path) > 1:
                found.append(f'{archive.name} holds {len(at_path)} members named {path}')
            elif at_path[0] is None:
                found.append(f'{path} in {archive.name} is no regular file')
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
