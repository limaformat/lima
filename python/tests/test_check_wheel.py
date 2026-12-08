"""The wheel check installs the wheel, so a wheel that pip cannot install, or that installs as another project or
version, fails it as well as one with the wrong files or dependencies."""
import base64
import hashlib
import importlib.util
import tomllib
import zipfile
from pathlib import Path

import pytest

pytest.importorskip('pip', reason='the wheel check installs the wheel with pip')

PYTHON = Path(__file__).resolve().parents[1]
PROJECT = tomllib.loads((PYTHON / 'pyproject.toml').read_text(encoding='utf-8'))['project']
_spec = importlib.util.spec_from_file_location('check_wheel', PYTHON / 'scripts' / 'check_wheel.py')
check_wheel = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(check_wheel)


def digest(data: bytes) -> str:
    return 'sha256=' + base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b'=').decode()


def wheel(directory: Path, name=PROJECT['name'], version=PROJECT['version'], *, metadata_files=True,
          leave_out=(), requires=()) -> Path:
    """A wheel of the package's sources laid out as flit_core builds it, named as the project's wheel."""
    info = f'{name}-{version}.dist-info'
    sources = (PYTHON / 'src' / 'limaformat').iterdir()
    files = {f'limaformat/{path.name}': path.read_bytes() for path in sources
             if path.is_file() and path.name not in leave_out}
    files[f'{info}/licenses/LICENSE'] = (PYTHON / 'LICENSE').read_bytes()
    metadata = ['Metadata-Version: 2.4', f'Name: {name}', f'Version: {version}',
                f"Requires-Python: {PROJECT['requires-python']}", *(f'Requires-Dist: {r}' for r in requires)]
    files[f'{info}/METADATA'] = ('\n'.join(metadata) + '\n').encode()
    if metadata_files:
        files[f'{info}/WHEEL'] = b'Wheel-Version: 1.0\nGenerator: test\nRoot-Is-Purelib: true\nTag: py3-none-any\n'
        record = [f'{path},{digest(data)},{len(data)}' for path, data in files.items()] + [f'{info}/RECORD,,']
        files[f'{info}/RECORD'] = ('\n'.join(record) + '\n').encode()
    path = directory / f"{PROJECT['name']}-{PROJECT['version']}-py3-none-any.whl"
    with zipfile.ZipFile(path, 'w') as archive:
        for name_in_archive, data in files.items():
            archive.writestr(name_in_archive, data)
    return path


def test_a_wheel_of_the_package_passes(tmp_path):
    assert check_wheel.problems(wheel(tmp_path)) == []


@pytest.mark.parametrize(('changes', 'problem'), [
    ({'name': 'other', 'version': '9.9', 'metadata_files': False},
     "'other-9.9.dist-info' does not start with 'limaformat'"),
    ({'metadata_files': False}, "could not read 'limaformat-2.0.0.dist-info/WHEEL'"),
])
def test_a_wheel_pip_cannot_install_fails(tmp_path, changes, problem):
    [found] = check_wheel.problems(wheel(tmp_path, **changes))
    assert found.startswith('pip could not install the wheel') and problem in found


@pytest.mark.parametrize(('changes', 'problem'), [
    ({'version': '9.9'}, 'AssertionError: 9.9'),
    ({'requires': ['pyyaml']}, "AssertionError: ['pyyaml']"),
])
def test_the_installed_metadata_is_checked(tmp_path, changes, problem):
    [found] = check_wheel.problems(wheel(tmp_path, **changes))
    assert found.startswith('the installed package failed its smoke test') and found.strip().endswith(problem)


def test_the_installed_files_are_checked(tmp_path):
    found = check_wheel.problems(wheel(tmp_path, leave_out={'py.typed'}))
    assert found[0] == "installed package files differ: missing ['py.typed'], extra []" and len(found) == 2
