"""Check a built limaformat wheel by installing it. pip installs it offline and without dependencies into an empty
directory, which must then hold exactly the package's files. An isolated interpreter in a clean directory imports and
uses the installed package and reads its distribution metadata: the project's name and version, Python minimum and
license file, and no dependencies.

    python python/scripts/check_wheel.py <wheel>
"""
import json
import subprocess
import sys
import tempfile
import tomllib
from pathlib import Path

PYTHON = Path(__file__).resolve().parents[1]

# Runs with -I, so neither the repository nor the current directory is on the path.
SMOKE = """
import json
import sys
from importlib.metadata import distribution
from importlib.resources import files
from pathlib import Path
site, project = sys.argv[1], json.loads(sys.argv[2])
sys.path.insert(0, site)
import limaformat
assert limaformat.__file__.startswith(site), limaformat.__file__
assert files('limaformat').joinpath('py.typed').is_file()
assert limaformat.parse('a: 1\\nb: ${a} and $(p)', partials={'p': 2.5}) == {'a': 1, 'b': '1 and 2.5'}
installed = distribution('limaformat')
assert Path(installed.locate_file('')).resolve() == Path(site).resolve(), installed.locate_file('')
assert installed.metadata['Name'] == project['name'], installed.metadata['Name']
assert installed.version == project['version'], installed.version
assert installed.metadata['Requires-Python'] == project['requires-python'], installed.metadata['Requires-Python']
assert installed.requires is None, installed.requires
assert installed.files is not None, 'no RECORD'
assert any(file.name == 'LICENSE' for file in installed.files), installed.files
"""


def problems(wheel_path: Path) -> list[str]:
    project = tomllib.loads((PYTHON / 'pyproject.toml').read_text(encoding='utf-8'))['project']
    with tempfile.TemporaryDirectory() as directory:
        site, consumer = Path(directory, 'site'), Path(directory, 'consumer')
        consumer.mkdir()
        install = subprocess.run([sys.executable, '-m', 'pip', 'install', '--isolated', '--disable-pip-version-check',
                                  '--no-index', '--no-deps', '--no-compile', '--target', str(site), str(wheel_path)],
                                 capture_output=True, text=True, timeout=300)
        if install.returncode != 0:
            return [f'pip could not install the wheel:\n{install.stdout}{install.stderr}']
        found = []
        expected = {path.name for path in (PYTHON / 'src' / 'limaformat').iterdir() if path.is_file()}
        package = site / 'limaformat'
        installed = {path.name for path in package.iterdir()} if package.is_dir() else set()
        if installed != expected:
            missing, extra = sorted(expected - installed), sorted(installed - expected)
            found.append(f'installed package files differ: missing {missing}, extra {extra}')
        run = subprocess.run([sys.executable, '-I', '-c', SMOKE, str(site), json.dumps(project)], cwd=consumer,
                             capture_output=True, text=True, timeout=120)
        if run.returncode != 0:
            found.append(f'the installed package failed its smoke test:\n{run.stderr}')
    return found


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('Usage: python python/scripts/check_wheel.py <wheel>')
    found = problems(Path(sys.argv[1]))
    for problem in found:
        print(problem, file=sys.stderr)
    sys.exit(1 if found else 0)
