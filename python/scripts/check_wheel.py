"""Check a built limaformat wheel: it holds exactly the package's files and its license, declares the project's
version, Python minimum and no dependencies, and an isolated interpreter in a clean directory imports and uses it.

    python python/scripts/check_wheel.py <wheel>
"""
import subprocess
import sys
import tempfile
import tomllib
import zipfile
from pathlib import Path

PYTHON = Path(__file__).resolve().parents[1]

# Runs with -I, so neither the repository nor the current directory is on the path.
SMOKE = """
import sys
from importlib.resources import files
site = sys.argv[1]
sys.path.insert(0, site)
import limaformat
assert limaformat.__file__.startswith(site), limaformat.__file__
assert files('limaformat').joinpath('py.typed').is_file()
assert limaformat.parse('a: 1\\nb: ${a} and $(p)', partials={'p': 2.5}) == {'a': 1, 'b': '1 and 2.5'}
"""


def problems(wheel_path: Path) -> list[str]:
    project = tomllib.loads((PYTHON / 'pyproject.toml').read_text(encoding='utf-8'))['project']
    found = []
    with zipfile.ZipFile(wheel_path) as wheel:
        names = set(wheel.namelist())
        package = {name for name in names if name.startswith('limaformat/')}
        source = PYTHON / 'src' / 'limaformat'
        expected = {f'limaformat/{path.name}' for path in source.iterdir() if path.is_file()}
        if package != expected:
            missing, extra = sorted(expected - package), sorted(package - expected)
            found.append(f'package files differ: missing {missing}, extra {extra}')
        info = f"limaformat-{project['version']}.dist-info/"
        if not any(name.startswith(info) and name.endswith('/LICENSE') for name in names):
            found.append(f'no LICENSE in {info}')
        metadata = wheel.read(info + 'METADATA').decode('utf-8') if info + 'METADATA' in names else ''
        if f"Requires-Python: {project['requires-python']}" not in metadata.splitlines():
            found.append(f"METADATA lacks Requires-Python: {project['requires-python']}")
        if 'Requires-Dist:' in metadata:
            found.append('METADATA declares a dependency')
        with tempfile.TemporaryDirectory() as directory:
            site, consumer = Path(directory, 'site'), Path(directory, 'consumer')
            consumer.mkdir()
            wheel.extractall(site)
            run = subprocess.run([sys.executable, '-I', '-c', SMOKE, str(site)], cwd=consumer, capture_output=True,
                                 text=True, timeout=120)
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
