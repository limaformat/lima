"""The notice check reads an archive as a release ships it: each notice of the package once, at the path where the
format of the archive puts it, as a regular file with the bytes of the package's file. An archive that lacks one,
holds it elsewhere, holds other bytes, a link or a second member at the path fails, whatever the directory of the
package holds."""
import importlib.util
import io
import shutil
import stat
import subprocess
import sys
import tarfile
import warnings
import zipfile
from pathlib import Path

import pytest

PYTHON = Path(__file__).resolve().parents[1]
REPOSITORY = PYTHON.parent
SCRIPT = PYTHON / 'scripts' / 'check_notices.py'
_spec = importlib.util.spec_from_file_location('check_notices', SCRIPT)
check_notices = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(check_notices)

ISC = (REPOSITORY / 'LICENSE').read_bytes()
UNICODE = (REPOSITORY / 'LICENSE-UNICODE').read_bytes()
BUNDLED = b'vscode-jsonrpc 8.2.0\n\nCopyright (c) Microsoft Corporation\n'
# Every directory that a release packs.
PACKAGES = ['js', 'python', 'rust', 'go', 'cli', 'editors/lsp', 'editors/vscode']


def package(directory: Path, bundled: bytes | None = None) -> Path:
    """A package directory named lima with both licenses, the manifest of a Go module and, where it bundles others,
    their licenses."""
    path = directory / 'lima'
    path.mkdir()
    (path / 'LICENSE').write_bytes(ISC)
    (path / 'LICENSE-UNICODE').write_bytes(UNICODE)
    (path / 'go.mod').write_text('module example.com/lima/go/v2\n\ngo 1.22\n', 'utf-8')
    if bundled is not None:
        (path / 'THIRD-PARTY-NOTICES.txt').write_bytes(bundled)
    return path


# A member of an archive is a path with the bytes of a regular file, or with the target of a symbolic link as a str.
Members = list[tuple[str, bytes | str]]


def tar(directory: Path, file: str, members: Members) -> Path:
    """A gzipped tar archive, as npm, Cargo and flit_core write one for a package."""
    path = directory / file
    with tarfile.open(path, 'w:gz') as archive:
        for member, data in members:
            info = tarfile.TarInfo(member)
            if isinstance(data, str):
                info.type, info.linkname = tarfile.SYMTYPE, data
                archive.addfile(info)
            else:
                info.size = len(data)
                archive.addfile(info, io.BytesIO(data))
    return path


def zip_(directory: Path, file: str, members: Members) -> Path:
    """A zip archive, as a VSIX, a wheel and a Go module are."""
    path = directory / file
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as archive, warnings.catch_warnings():
        # A case writes a name twice on purpose.
        warnings.simplefilter('ignore', UserWarning)
        for member, data in members:
            info = zipfile.ZipInfo(member)
            if isinstance(data, str):
                # A zip written on a Unix system holds a link as a member with the file type of one.
                info.external_attr = (stat.S_IFLNK | 0o777) << 16
            archive.writestr(info, data)
    return path


# The check has Go read the go.mod of a module zip. A checkout without Go skips the cases of one, as the gate says. CI
# and a release require Go.
needs_go = pytest.mark.skipif(shutil.which('go') is None, reason='Go is not installed')

# Each kind of archive: how it is built, a file name, where it holds the top of its package, and its name for LICENSE.
ARCHIVES = [
    (tar, 'limaformat-lima-2.1.0.tgz', 'package/', 'LICENSE'),
    (tar, 'lima-2.1.0.crate', 'lima-2.1.0/', 'LICENSE'),
    (tar, 'limaformat-2.1.0.tar.gz', 'limaformat-2.1.0/', 'LICENSE'),
    (zip_, 'limaformat-2.1.0-py3-none-any.whl', 'limaformat-2.1.0.dist-info/licenses/', 'LICENSE'),
    (zip_, 'vscode-lima-2.1.0.vsix', 'extension/', 'LICENSE.txt'),
    pytest.param(zip_, 'v2.1.0.zip', 'example.com/lima/go/v2@v2.1.0/', 'LICENSE', marks=needs_go),
]
each_archive = pytest.mark.parametrize(('build', 'file', 'top', 'isc'), ARCHIVES)


def notices(top: str, isc: str, bundled: bytes | None = BUNDLED) -> Members:
    """The notices of a package as an archive holds them."""
    held = [(top + isc, ISC), (top + 'LICENSE-UNICODE', UNICODE)]
    return held if bundled is None else [*held, (top + 'THIRD-PARTY-NOTICES.txt', bundled)]


@pytest.mark.parametrize('directory', PACKAGES)
def test_every_package_of_the_repository_has_both_licenses(directory):
    assert check_notices.problems(REPOSITORY / directory, []) == []


@pytest.mark.parametrize('name', ['LICENSE', 'LICENSE-UNICODE'])
def test_a_directory_without_a_license_or_with_another_text_fails(tmp_path, name):
    directory = package(tmp_path)
    (directory / name).write_bytes((REPOSITORY / name).read_bytes().replace(b'2026', b'2025'))
    assert check_notices.problems(directory, []) == [f'{name} of lima is not the {name} of the repository']
    (directory / name).unlink()
    assert check_notices.problems(directory, []) == [f'lima has no {name}']


@each_archive
@pytest.mark.parametrize('bundled', [None, BUNDLED])
def test_an_archive_with_each_notice_at_its_path_passes(tmp_path, build, file, top, isc, bundled):
    held = [(top + 'README.md', b'# Lima\n'), *notices(top, isc, bundled)]
    assert check_notices.problems(package(tmp_path, bundled), [build(tmp_path, file, held)]) == []


@each_archive
@pytest.mark.parametrize('missing', [0, 1, 2])
def test_an_archive_without_one_of_the_notices_fails(tmp_path, build, file, top, isc, missing):
    held = notices(top, isc)
    path, _ = held.pop(missing)
    assert check_notices.problems(package(tmp_path, BUNDLED), [build(tmp_path, file, held)]) == [
        f'{file} holds no {path}']


@each_archive
def test_a_notice_at_another_path_or_under_another_name_is_not_the_notice(tmp_path, build, file, top, isc):
    elsewhere = [(f'{top}src/{isc}', ISC), (f'other/{isc}', ISC), (f'{top}LICENSE.md', ISC),
                 (f'{top}src/LICENSE-UNICODE', UNICODE), ('LICENSE-UNICODE', UNICODE)]
    assert check_notices.problems(package(tmp_path), [build(tmp_path, file, elsewhere)]) == [
        f'{file} holds no {top}{isc}', f'{file} holds no {top}LICENSE-UNICODE']


@each_archive
def test_an_archive_with_other_bytes_at_the_path_of_a_notice_fails(tmp_path, build, file, top, isc):
    changed = [(top + isc, b''), (top + 'LICENSE-UNICODE', UNICODE.replace(b'\n', b'\r\n')),
               (top + 'THIRD-PARTY-NOTICES.txt', BUNDLED[:-1])]
    assert check_notices.problems(package(tmp_path, BUNDLED), [build(tmp_path, file, changed)]) == [
        f'{top}{isc} in {file} is not the LICENSE of lima',
        f'{top}LICENSE-UNICODE in {file} is not the LICENSE-UNICODE of lima',
        f'{top}THIRD-PARTY-NOTICES.txt in {file} is not the THIRD-PARTY-NOTICES.txt of lima']


# Whoever unpacks an archive keeps the last member of a path, so a second one replaces the notice.
@each_archive
@pytest.mark.parametrize('second', [b'', UNICODE])
def test_an_archive_with_two_files_at_the_path_of_a_notice_fails(tmp_path, build, file, top, isc, second):
    held = [*notices(top, isc, None), (top + 'LICENSE-UNICODE', second)]
    assert check_notices.problems(package(tmp_path), [build(tmp_path, file, held)]) == [
        f'{file} holds 2 members named {top}LICENSE-UNICODE']


# ./a and a are one path to whoever unpacks an archive.
@each_archive
def test_a_path_is_the_same_path_under_another_spelling(tmp_path, build, file, top, isc):
    directory = package(tmp_path)
    spelled = [('./' + path, data) for path, data in notices(top, isc, None)]
    assert check_notices.problems(directory, [build(tmp_path, file, spelled)]) == []
    replaced = [*notices(top, isc, None), (f'./{top}LICENSE-UNICODE', b'')]
    assert check_notices.problems(directory, [build(tmp_path, file, replaced)]) == [
        f'{file} holds 2 members named {top}LICENSE-UNICODE']


# A link at the path of a notice is a member there: after the notice it replaces the notice, and alone it is none.
@each_archive
def test_a_link_at_the_path_of_a_notice_fails(tmp_path, build, file, top, isc):
    directory = package(tmp_path)
    replaced = [*notices(top, isc, None), (top + 'LICENSE-UNICODE', isc)]
    assert check_notices.problems(directory, [build(tmp_path, file, replaced)]) == [
        f'{file} holds 2 members named {top}LICENSE-UNICODE']
    alone = [(top + isc, ISC), (top + 'LICENSE-UNICODE', isc)]
    assert check_notices.problems(directory, [build(tmp_path, file, alone)]) == [
        f'{top}LICENSE-UNICODE in {file} is no regular file']


def test_every_archive_is_checked_and_a_file_that_is_no_known_archive_fails(tmp_path):
    whole = tar(tmp_path, 'lima-2.1.0.tgz', notices('package/', 'LICENSE', None))
    without = zip_(tmp_path, 'lima-2.1.0.vsix', [('extension/package.json', b'{}'), ('extension/LICENSE.txt', ISC)])
    sums = tmp_path / 'SHA256SUMS'
    sums.write_bytes(b'0000  lima-2.1.0.tgz\n')
    text = tmp_path / 'lima-2.1.1.tgz'
    text.write_bytes(b'not an archive\n')
    assert check_notices.problems(package(tmp_path), [whole, without, sums, text]) == [
        'lima-2.1.0.vsix holds no extension/LICENSE-UNICODE',
        'SHA256SUMS is none of the archives this check reads: .tgz, .crate, .tar.gz, .whl, .vsix and .zip',
        'lima-2.1.1.tgz is neither a zip nor a tar archive']


@needs_go
def test_a_module_zip_needs_the_module_of_the_package(tmp_path):
    directory = package(tmp_path)
    module = zip_(tmp_path, 'v2.1.0.zip', notices('example.com/lima/go/v2@v2.1.0/', 'LICENSE', None))
    assert check_notices.problems(directory, [module]) == []
    other = zip_(tmp_path, 'v2.1.1.zip', notices('example.com/lima/go/v2@v2.1.0/', 'LICENSE', None))
    assert check_notices.problems(directory, [other]) == [
        'v2.1.1.zip holds no example.com/lima/go/v2@v2.1.1/LICENSE',
        'v2.1.1.zip holds no example.com/lima/go/v2@v2.1.1/LICENSE-UNICODE']
    # The module is the one that Go reads from go.mod, however the file writes it: in quotes, or before a comment.
    for line in ['module "example.com/lima/go/v2"', 'module example.com/lima/go/v2 // the path']:
        (directory / 'go.mod').write_text(f'{line}\n\ngo 1.22\n', 'utf-8')
        assert check_notices.problems(directory, [module]) == [], line
    # What Go does not read as a go.mod names no module, and the problem carries Go's message of the line.
    (directory / 'go.mod').write_text('module example.com/lima/go/v2\nmodule example.com/lima/go/v3\n', 'utf-8')
    [unread] = check_notices.problems(directory, [module])
    assert unread.startswith('could not read lima/go.mod: ')
    assert unread.endswith('go.mod:2: repeated module statement')
    absent = ['v2.1.0.zip is a module zip, but lima has no go.mod that names a module']
    (directory / 'go.mod').write_text('go 1.22\n', 'utf-8')
    assert check_notices.problems(directory, [module]) == absent
    (directory / 'go.mod').unlink()
    assert check_notices.problems(directory, [module]) == absent


def test_a_module_zip_reports_why_go_could_not_start(tmp_path, monkeypatch):
    directory = package(tmp_path)
    module = zip_(tmp_path, 'v2.1.0.zip', notices('example.com/lima/go/v2@v2.1.0/', 'LICENSE', None))
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv('PATH', '')
    # Use the platform's message for a missing program.
    with pytest.raises(FileNotFoundError) as missing:
        subprocess.run(['go', 'version'], check=True, timeout=120)
    assert check_notices.problems(directory, [module]) == [f'could not read lima/go.mod: {missing.value}']


@needs_go
def test_go_reads_the_go_mod_of_a_module_zip_whatever_the_environment_and_the_working_directory_name(
        tmp_path, monkeypatch):
    directory = package(tmp_path)
    module = zip_(tmp_path, 'v2.1.0.zip', notices('example.com/lima/go/v2@v2.1.0/', 'LICENSE', None))
    # Go stops at a GOWORK that is no absolute path before it reads go.mod. The check has it use no workspace.
    monkeypatch.setenv('GOWORK', 'go.work')
    assert check_notices.problems(directory, [module]) == []
    # By default the go line of the module around the working directory has Go fetch that toolchain. The check has
    # it use the one at hand, and Go reaches no network here.
    monkeypatch.setenv('GOTOOLCHAIN', 'auto')
    monkeypatch.setenv('GOPROXY', 'off')
    (directory / 'go.mod').write_text('module example.com/lima/go/v2\n\ngo 9.99\n', 'utf-8')
    monkeypatch.chdir(directory)
    assert check_notices.problems(directory, [module]) == []


def test_the_command_exits_by_what_it_found(tmp_path):
    def run(*arguments):
        command = [sys.executable, '-I', str(SCRIPT), *arguments]
        return subprocess.run(command, capture_output=True, text=True, timeout=120)

    whole = tar(tmp_path, 'lima-2.1.0.tgz', notices('package/', 'LICENSE', None))
    without = tar(tmp_path, 'lima-2.1.1.tgz', [('package/LICENSE-UNICODE', UNICODE)])
    directory = package(tmp_path)
    passed = run(str(directory), str(whole))
    assert (passed.returncode, passed.stdout, passed.stderr) == (0, '', '')
    failed = run(str(directory), str(whole), str(without))
    assert (failed.returncode, failed.stderr) == (1, 'lima-2.1.1.tgz holds no package/LICENSE\n')
    usage = run()
    assert usage.returncode == 1 and usage.stderr.startswith('Usage: python python/scripts/check_notices.py')
