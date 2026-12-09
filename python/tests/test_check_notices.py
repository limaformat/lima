"""The notice check reads an archive as a release ships it, so an archive without the Unicode license, or without the
licenses of what a package bundles, fails it, whatever the directory of the package holds."""
import importlib.util
import io
import subprocess
import sys
import tarfile
import zipfile
from pathlib import Path

import pytest

PYTHON = Path(__file__).resolve().parents[1]
REPOSITORY = PYTHON.parent
SCRIPT = PYTHON / 'scripts' / 'check_notices.py'
_spec = importlib.util.spec_from_file_location('check_notices', SCRIPT)
check_notices = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(check_notices)

UNICODE = (REPOSITORY / 'LICENSE-UNICODE').read_bytes()
BUNDLED = b'vscode-jsonrpc 8.2.0\n\nCopyright (c) Microsoft Corporation\n'
# Every directory that a release packs, and the Go module, which is its directory.
PACKAGES = ['js', 'python', 'rust', 'go', 'editors/lsp', 'editors/vscode']


def package(directory: Path, bundled: bytes | None = None) -> Path:
    """A package directory named lima with the Unicode license and, where it bundles others, their licenses."""
    path = directory / 'lima'
    path.mkdir()
    (path / 'LICENSE-UNICODE').write_bytes(UNICODE)
    if bundled is not None:
        (path / 'THIRD-PARTY-NOTICES.txt').write_bytes(bundled)
    return path


def tar(directory: Path, file: str, members: dict[str, bytes]) -> Path:
    """A gzipped tar archive, as npm, Cargo and flit_core write one for a package."""
    path = directory / file
    with tarfile.open(path, 'w:gz') as archive:
        for member, data in members.items():
            info = tarfile.TarInfo(member)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
    return path


def zip_(directory: Path, file: str, members: dict[str, bytes]) -> Path:
    """A zip archive, as a VSIX and a wheel are."""
    path = directory / file
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as archive:
        for member, data in members.items():
            archive.writestr(member, data)
    return path


# Where each kind of archive keeps a license file of its package.
ARCHIVES = [
    (tar, 'limaformat-lima-2.1.0.tgz', 'package/'),
    (tar, 'lima-2.1.0.crate', 'lima-2.1.0/'),
    (tar, 'limaformat-2.1.0.tar.gz', 'limaformat-2.1.0/'),
    (zip_, 'limaformat-2.1.0-py3-none-any.whl', 'limaformat-2.1.0.dist-info/licenses/'),
    (zip_, 'vscode-lima-2.1.0.vsix', 'extension/'),
]


@pytest.mark.parametrize('directory', PACKAGES)
def test_every_package_of_the_repository_has_the_unicode_license(directory):
    assert check_notices.problems(REPOSITORY / directory, []) == []


def test_a_directory_without_the_unicode_license_or_with_another_text_fails(tmp_path):
    without = tmp_path / 'lima'
    without.mkdir()
    assert check_notices.problems(without, []) == [
        'lima has no LICENSE-UNICODE, the license of the Unicode data its tables come from']
    (without / 'LICENSE-UNICODE').write_bytes(UNICODE.replace(b'2026', b'2025'))
    assert check_notices.problems(without, []) == ['LICENSE-UNICODE of lima is not the LICENSE-UNICODE of the repository']


@pytest.mark.parametrize(('build', 'file', 'prefix'), ARCHIVES)
@pytest.mark.parametrize('bundled', [None, BUNDLED])
def test_an_archive_with_the_notices_of_its_package_passes(tmp_path, build, file, prefix, bundled):
    held = {f'{prefix}LICENSE': b'ISC\n', f'{prefix}LICENSE-UNICODE': UNICODE}
    if bundled is not None:
        held[f'{prefix}THIRD-PARTY-NOTICES.txt'] = bundled
    assert check_notices.problems(package(tmp_path, bundled), [build(tmp_path, file, held)]) == []


@pytest.mark.parametrize(('build', 'file', 'prefix'), ARCHIVES)
def test_an_archive_without_a_notice_fails(tmp_path, build, file, prefix):
    only_license = build(tmp_path, file, {f'{prefix}LICENSE': b'ISC\n', f'{prefix}src/LICENSE-UNICODE.md': UNICODE})
    assert check_notices.problems(package(tmp_path, BUNDLED), [only_license]) == [
        f'{file} holds no LICENSE-UNICODE', f'{file} holds no THIRD-PARTY-NOTICES.txt']


@pytest.mark.parametrize(('build', 'file', 'prefix'), ARCHIVES)
def test_an_archive_with_other_bytes_under_the_name_of_a_notice_fails(tmp_path, build, file, prefix):
    changed = build(tmp_path, file, {f'{prefix}LICENSE-UNICODE': UNICODE.replace(b'\n', b'\r\n'),
                                     f'{prefix}THIRD-PARTY-NOTICES.txt': BUNDLED[:-1]})
    assert check_notices.problems(package(tmp_path, BUNDLED), [changed]) == [
        f'{file} holds a LICENSE-UNICODE that is not the one of lima',
        f'{file} holds a THIRD-PARTY-NOTICES.txt that is not the one of lima']


def test_every_archive_is_checked_and_a_file_that_is_no_archive_fails(tmp_path):
    whole = tar(tmp_path, 'lima-2.1.0.tgz', {'package/LICENSE-UNICODE': UNICODE})
    without = zip_(tmp_path, 'lima-2.1.0.vsix', {'extension/package.json': b'{}'})
    text = tmp_path / 'SHA256SUMS'
    text.write_bytes(b'0000  lima-2.1.0.tgz\n')
    assert check_notices.problems(package(tmp_path), [whole, without, text]) == [
        'lima-2.1.0.vsix holds no LICENSE-UNICODE', 'SHA256SUMS is neither a zip nor a tar archive']


def test_the_command_exits_by_what_it_found(tmp_path):
    def run(*arguments):
        command = [sys.executable, '-I', str(SCRIPT), *arguments]
        return subprocess.run(command, capture_output=True, text=True, timeout=120)

    whole = tar(tmp_path, 'lima-2.1.0.tgz', {'package/LICENSE-UNICODE': UNICODE})
    without = tar(tmp_path, 'lima-2.1.1.tgz', {'package/LICENSE': b'ISC\n'})
    directory = package(tmp_path)
    passed = run(str(directory), str(whole))
    assert (passed.returncode, passed.stdout, passed.stderr) == (0, '', '')
    failed = run(str(directory), str(whole), str(without))
    assert (failed.returncode, failed.stderr) == (1, 'lima-2.1.1.tgz holds no LICENSE-UNICODE\n')
    usage = run()
    assert usage.returncode == 1 and usage.stderr.startswith('Usage: python python/scripts/check_notices.py')
