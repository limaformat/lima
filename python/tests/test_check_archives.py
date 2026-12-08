"""The archive check of a release reads the metadata that PyPI reads and the file names, so an sdist or a wheel of
another name or version fails it, in either place, and so does a directory that holds anything but one of each."""
import importlib.util
import io
import subprocess
import sys
import tarfile
import zipfile
from pathlib import Path

import pytest

PYTHON = Path(__file__).resolve().parents[1]
SCRIPT = PYTHON / 'scripts' / 'check_archives.py'
_spec = importlib.util.spec_from_file_location('check_archives', SCRIPT)
check_archives = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(check_archives)


def metadata(name: str, version: str) -> bytes:
    """Core metadata with a description, as a README, that looks like fields of another project."""
    fields = f'Metadata-Version: 2.4\nName: {name}\nVersion: {version}\nRequires-Python: >=3.11\n'
    return (fields + '\n# other\n\nName: other\nVersion: 9.9\n').encode()


def sdist(directory: Path, name='limaformat', version='2.1.0', *, files=None, file='limaformat-2.1.0.tar.gz') -> Path:
    """An sdist laid out as flit_core builds it: one directory <name>-<version> with PKG-INFO at its top."""
    top = f'{name}-{version}'
    if files is None:
        files = {f'{top}/PKG-INFO': metadata(name, version)}
    files = {**files, f'{top}/pyproject.toml': b'[project]\n', f'{top}/src/limaformat/__init__.py': b''}
    path = directory / file
    with tarfile.open(path, 'w:gz') as archive:
        for member, data in files.items():
            info = tarfile.TarInfo(member)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
    return path


def wheel(directory: Path, name='limaformat', version='2.1.0', *, files=None,
          file='limaformat-2.1.0-py3-none-any.whl') -> Path:
    """A wheel laid out as flit_core builds it: the package beside <name>-<version>.dist-info with METADATA."""
    if files is None:
        files = {f'{name}-{version}.dist-info/METADATA': metadata(name, version)}
    path = directory / file
    with zipfile.ZipFile(path, 'w') as archive:
        for member, data in {**files, 'limaformat/__init__.py': b''}.items():
            archive.writestr(member, data)
    return path


def test_the_sdist_and_the_wheel_of_the_release_pass(tmp_path):
    sdist(tmp_path)
    wheel(tmp_path)
    assert check_archives.problems(tmp_path, 'limaformat', '2.1.0') == []


@pytest.mark.parametrize(('build', 'file'), [
    (sdist, 'limaformat-2.1.0.tar.gz'),
    (wheel, 'limaformat-2.1.0-py3-none-any.whl'),
])
@pytest.mark.parametrize(('held', 'shown'), [
    (('limaformat', '2.1.0rc1'), "{'Name': ['limaformat'], 'Version': ['2.1.0rc1']}"),
    (('lima', '2.1.0'), "{'Name': ['lima'], 'Version': ['2.1.0']}"),
])
def test_an_archive_of_another_name_or_version_fails(tmp_path, build, file, held, shown):
    for other in (sdist, wheel):
        other(tmp_path, *(held if other is build else ()))
    assert check_archives.problems(tmp_path, 'limaformat', '2.1.0') == [
        f'{file} holds {shown}, but the release is limaformat 2.1.0']


@pytest.mark.parametrize('file', ['other-1.0.0.tar.gz', 'limaformat-2.1.1.tar.gz', 'limaformat-2.1.0rc1.tar.gz',
                                  'Limaformat-2.1.0.tar.gz', 'limaformat-2.1.0-1.tar.gz', 'limaformat_2.1.0.tar.gz'])
def test_a_valid_sdist_under_the_file_name_of_another_release_fails(tmp_path, file):
    sdist(tmp_path, file=file)
    wheel(tmp_path)
    assert check_archives.problems(tmp_path, 'limaformat', '2.1.0') == [
        f'the sdist is named {file}, but the release is limaformat-2.1.0.tar.gz']


@pytest.mark.parametrize('file', ['other-1.0.0-py3-none-any.whl', 'limaformat-2.1.1-py3-none-any.whl',
                                  'limaformat-2.1.0rc1-py3-none-any.whl', 'limaformat-2.1.0-1-py3-none-any.whl',
                                  'limaformat-2.1.0-py3-none.whl', 'limaformat-2.1.0.whl'])
def test_a_valid_wheel_under_the_file_name_of_another_release_fails(tmp_path, file):
    sdist(tmp_path)
    wheel(tmp_path, file=file)
    assert check_archives.problems(tmp_path, 'limaformat', '2.1.0') == [
        f'the wheel is named {file}, but the release is limaformat-2.1.0-<python>-<abi>-<platform>.whl']


def test_a_file_name_writes_the_project_name_in_lower_case_with_underscores(tmp_path):
    held = ('Lima.Format-x', '2.1.0')
    sdist(tmp_path, *held, file='lima_format_x-2.1.0.tar.gz')
    wheel(tmp_path, *held, file='lima_format_x-2.1.0-py2.py3-none-any.whl')
    assert check_archives.problems(tmp_path, *held) == []
    assert check_archives.problems(tmp_path, 'lima_format_x', '2.1.0') == [
        f"{file} holds {{'Name': ['Lima.Format-x'], 'Version': ['2.1.0']}}, but the release is lima_format_x 2.1.0"
        for file in ('lima_format_x-2.1.0.tar.gz', 'lima_format_x-2.1.0-py2.py3-none-any.whl')]


def test_an_archive_without_the_one_metadata_file_fails(tmp_path):
    # A PKG-INFO deeper in the tree is not the one PyPI reads, and neither is a METADATA outside dist-info.
    sdist(tmp_path, files={'limaformat-2.1.0/src/limaformat.egg-info/PKG-INFO': metadata('limaformat', '2.1.0')})
    wheel(tmp_path, files={'limaformat-2.1.0.dist-info/METADATA': metadata('limaformat', '2.1.0'),
                           'other-2.1.0.dist-info/METADATA': metadata('limaformat', '2.1.0'),
                           'limaformat/METADATA': metadata('limaformat', '2.1.0')})
    assert check_archives.problems(tmp_path, 'limaformat', '2.1.0') == [
        'limaformat-2.1.0.tar.gz holds 0 metadata files where PyPI reads one',
        'limaformat-2.1.0-py3-none-any.whl holds 2 metadata files where PyPI reads one',
    ]


def test_a_field_stated_twice_fails(tmp_path):
    sdist(tmp_path)
    twice = b'Name: limaformat\nVersion: 2.1.0\nVersion: 2.1.0\n'
    wheel(tmp_path, files={'limaformat-2.1.0.dist-info/METADATA': twice})
    assert check_archives.problems(tmp_path, 'limaformat', '2.1.0') == [
        "limaformat-2.1.0-py3-none-any.whl holds {'Name': ['limaformat'], 'Version': ['2.1.0', '2.1.0']}, "
        'but the release is limaformat 2.1.0']


@pytest.mark.parametrize('extra', [None, 'SHA256SUMS', 'limaformat-2.1.1.tar.gz'])
def test_a_directory_with_anything_but_one_sdist_and_one_wheel_fails(tmp_path, extra):
    sdist(tmp_path)
    names = ['limaformat-2.1.0.tar.gz']
    if extra:
        wheel(tmp_path)
        (tmp_path / extra).write_bytes(b'')
        names = sorted([*names, 'limaformat-2.1.0-py3-none-any.whl', extra])
    assert check_archives.problems(tmp_path, 'limaformat', '2.1.0') == [
        f'expected one sdist (.tar.gz) and one wheel (.whl) and nothing else, found {names}']


def test_the_command_exits_by_what_it_found(tmp_path):
    def run(*arguments):
        command = [sys.executable, '-I', str(SCRIPT), *arguments]
        return subprocess.run(command, capture_output=True, text=True, timeout=120)

    sdist(tmp_path)
    wheel(tmp_path)
    passed = run(str(tmp_path), 'limaformat', '2.1.0')
    assert (passed.returncode, passed.stdout, passed.stderr) == (0, '', '')
    failed = run(str(tmp_path), 'limaformat', '2.1.1')
    assert failed.returncode == 1 and failed.stderr.count('but the release is limaformat 2.1.1') == 2
    usage = run(str(tmp_path), 'limaformat')
    assert usage.returncode == 1 and usage.stderr.startswith('Usage: python python/scripts/check_archives.py')
