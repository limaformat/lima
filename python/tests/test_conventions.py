"""Repository conventions for the Python package: RE2 patterns, Python 3.11 syntax, no runtime dependencies, build
tools at one release each, the language's major version, the license and published links."""
import ast
import importlib
import re
import sys
import tomllib
from pathlib import Path

import pytest

PYTHON = Path(__file__).resolve().parents[1]
PACKAGE = PYTHON / 'src' / 'limaformat'
REPOSITORY = PYTHON.parent
SOURCES = sorted(PACKAGE.glob('*.py'))
MODULES = [importlib.import_module(f'limaformat.{path.stem}') for path in SOURCES if path.stem != '__init__']


def re2_problems(pattern: str) -> list[str]:
    """Constructs outside RE2, or whose meaning differs between Python and RE2 (anchors, Unicode-aware classes)."""
    problems = []
    i, in_class = 0, False
    while i < len(pattern):
        c = pattern[i]
        if c == '\\':
            escaped = pattern[i + 1:i + 2]
            if escaped and escaped in '123456789gdDwWsSbBAZ':
                problems.append(f'\\{escaped}')
            i += 2
            continue
        if in_class:
            in_class = c != ']'
        elif c == '[':
            in_class = True
            i += 1 if pattern[i + 1:i + 2] == '^' else 0
            i += 1 if pattern[i + 1:i + 2] == ']' else 0
        elif pattern.startswith('(?', i) and not re.match('(?:[ims]*(?:-[ims]+)?[:)]|P<)', pattern[i + 2:]):
            problems.append(pattern[i:i + 4])
        elif c in '*+?}' and pattern[i + 1:i + 2] == '+':
            problems.append(f'possessive {c}+')
        elif c in '$^':
            problems.append(c)
        i += 1
    return problems


def test_the_re2_check_recognises_excluded_constructs():
    for pattern in ['(?=a)', '(?<!a)', '(a)\\1', '(?P=n)', '(?>a)', 'a*+', 'a$', '^a', '\\d', '\\Z', '(?x)a']:
        assert re2_problems(pattern), pattern
    assert re2_problems('[^$]\\$(?i:a|b)(?:c)+?[]x]') == []


def test_patterns_stay_within_re2_syntax():
    patterns = [value for module in MODULES for value in vars(module).values() if isinstance(value, re.Pattern)]
    for compiled in patterns:
        pattern = compiled.pattern if isinstance(compiled.pattern, str) else compiled.pattern.decode('latin-1')
        assert re2_problems(pattern) == [], pattern


@pytest.mark.parametrize('path', SOURCES, ids=lambda path: path.name)
def test_every_pattern_is_compiled_once_at_module_level(path):
    assert re.findall(r'\bre\.(?!compile\b|Pattern\b)\w+\(', path.read_text(encoding='utf-8')) == []


@pytest.mark.parametrize('path', SOURCES + sorted(PYTHON.glob('[bst]*/*.py')), ids=lambda path: path.name)
def test_sources_parse_as_python_3_11(path):
    # Newer interpreters still reject 3.12 type syntax here; the 3.11 run checks everything else.
    ast.parse(path.read_text(encoding='utf-8'), feature_version=(3, 11))


def test_the_package_imports_only_the_standard_library():
    for path in SOURCES:
        for node in ast.walk(ast.parse(path.read_text(encoding='utf-8'))):
            if isinstance(node, ast.Import):
                names = [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom) and node.level == 0:
                names = [node.module]
            else:
                continue
            for name in names:
                assert name.split('.')[0] in sys.stdlib_module_names, f'{path.name} imports {name}'
    project = tomllib.loads((PYTHON / 'pyproject.toml').read_text(encoding='utf-8'))['project']
    assert 'dependencies' not in project


def test_the_build_tools_are_each_pinned_to_one_release():
    """The backend, the frontend and the pip that installs them. A range would let a release build with other tools
    than CI did."""
    pyproject = tomllib.loads((PYTHON / 'pyproject.toml').read_text(encoding='utf-8'))
    release = r'==[0-9]+(?:\.[0-9]+)+'
    pinned = {
        'flit_core': pyproject['build-system']['requires'],
        'build': pyproject['dependency-groups']['build'],
        'pip': re.findall(r'-m pip install (pip\S*)$', (REPOSITORY / 'scripts' / 'build-python.sh').read_text(), re.M),
    }
    for tool, requirements in pinned.items():
        assert len(requirements) == 1 and re.fullmatch(tool + release, requirements[0]), (tool, requirements)
    # python/pylock.build.toml locks the same releases with their hashes, for a build without a package index.
    lock = tomllib.loads((PYTHON / 'pylock.build.toml').read_text(encoding='utf-8'))
    locked = {package['name'].replace('-', '_'): package['version'] for package in lock['packages']}
    for tool, requirements in pinned.items():
        assert locked.get(tool) == requirements[0].split('==')[1], (tool, locked.get(tool))


def test_the_package_carries_the_major_version_of_the_language():
    version = tomllib.loads((PYTHON / 'pyproject.toml').read_text(encoding='utf-8'))['project']['version']
    language = re.search(r'\*\*Version:\*\* ([0-9.]+)', (REPOSITORY / 'docs' / 'lima-spec.md').read_text('utf-8'))
    assert version.split('.')[0] == language.group(1).split('.')[0]
    changelog = (PYTHON / 'CHANGELOG.md').read_text(encoding='utf-8')
    sections = re.findall(r'^## \[([^\]]+)\]', changelog, re.MULTILINE)
    # A released package names its version. Before its first release it holds unreleased changes only.
    assert version in sections or sections == ['Unreleased']


def test_the_package_license_is_the_repository_license():
    assert (PYTHON / 'LICENSE').read_bytes() == (REPOSITORY / 'LICENSE').read_bytes()


@pytest.mark.parametrize('name', ['README.md', 'CHANGELOG.md'])
def test_published_documents_link_absolutely(name):
    # Package indexes show these files outside the repository, where relative links break.
    text = (PYTHON / name).read_text(encoding='utf-8')
    assert [link for link in re.findall(r'\]\(([^)]*)\)', text) if not link.startswith('https://')] == []
