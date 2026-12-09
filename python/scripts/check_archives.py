"""Check the archives of a release against the project name and the version that its tag releases. The directory holds
one sdist and one wheel and nothing else. PyPI reads the metadata inside an archive, so that is compared: the Name and
Version of PKG-INFO at the top of the sdist and of METADATA in the wheel's dist-info directory. The file names are
compared too, since the GitHub release shows an archive under its file name, whatever it holds.

    python python/scripts/check_archives.py <directory> <name> <version>
"""
import re
import sys
import tarfile
import zipfile
from email import message_from_bytes
from pathlib import Path


def sdist_metadata(sdist: Path) -> list[bytes]:
    """Every PKG-INFO in a top directory of the sdist. A source tree can hold others deeper down."""
    with tarfile.open(sdist, 'r:gz') as archive:
        members = [member for member in archive.getmembers()
                   if member.isfile() and re.fullmatch(r'[^/]+/PKG-INFO', member.name)]
        return [archive.extractfile(member).read() for member in members]


def wheel_metadata(wheel: Path) -> list[bytes]:
    """Every METADATA in a dist-info directory at the top of the wheel."""
    with zipfile.ZipFile(wheel) as archive:
        return [archive.read(name) for name in archive.namelist() if re.fullmatch(r'[^/]+\.dist-info/METADATA', name)]


def problems(directory: Path, name: str, version: str) -> list[str]:
    # By name: Windows compares paths without case, which would order the list differently there.
    files = sorted(directory.iterdir(), key=lambda path: path.name)
    sdists = [path for path in files if path.name.endswith('.tar.gz')]
    wheels = [path for path in files if path.name.endswith('.whl')]
    if len(sdists) != 1 or len(wheels) != 1 or len(files) != 2:
        names = [path.name for path in files]
        return [f'expected one sdist (.tar.gz) and one wheel (.whl) and nothing else, found {names}']
    # A file name writes the project name in lower case, with _ for every run of -, _ and . in it.
    stem = re.sub(r'[-_.]+', '_', name).lower() + '-' + version
    found = []
    if sdists[0].name != f'{stem}.tar.gz':
        found.append(f'the sdist is named {sdists[0].name}, but the release is {stem}.tar.gz')
    if not re.fullmatch(re.escape(stem) + r'(-[^-]+){3}\.whl', wheels[0].name):
        found.append(f'the wheel is named {wheels[0].name}, but the release is {stem}-<python>-<abi>-<platform>.whl')
    for archive, metadata in ((sdists[0], sdist_metadata(sdists[0])), (wheels[0], wheel_metadata(wheels[0]))):
        if len(metadata) != 1:
            found.append(f'{archive.name} holds {len(metadata)} metadata files where PyPI reads one')
            continue
        # The fields come before the first empty line. The description after it is the README, whatever it says.
        fields = message_from_bytes(metadata[0])
        held = {'Name': fields.get_all('Name'), 'Version': fields.get_all('Version')}
        if held != {'Name': [name], 'Version': [version]}:
            found.append(f'{archive.name} holds {held}, but the release is {name} {version}')
    return found


if __name__ == '__main__':
    if len(sys.argv) != 4:
        sys.exit('Usage: python python/scripts/check_archives.py <directory> <name> <version>')
    found = problems(Path(sys.argv[1]), sys.argv[2], sys.argv[3])
    for problem in found:
        print(problem, file=sys.stderr)
    sys.exit(1 if found else 0)
