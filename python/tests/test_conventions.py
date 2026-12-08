"""Repository conventions for the Python package: RE2 patterns, Python 3.11 syntax, no runtime dependencies, and one
module per TypeScript reference module."""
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
    assert len(patterns) >= 10
    for compiled in patterns:
        pattern = compiled.pattern if isinstance(compiled.pattern, str) else compiled.pattern.decode('latin-1')
        assert re2_problems(pattern) == [], pattern


@pytest.mark.parametrize('path', SOURCES, ids=lambda path: path.name)
def test_every_pattern_is_compiled_once_at_module_level(path):
    assert re.findall(r'\bre\.(?!compile\b|Pattern\b)\w+\(', path.read_text(encoding='utf-8')) == []


def fstring_problems(tree: ast.AST, source: str) -> list[str]:
    """Python 3.11 forbids reusing the enclosing quote and backslashes inside an f-string's replacement fields."""
    problems = []
    for node in ast.walk(tree):
        if isinstance(node, ast.JoinedStr):
            text = ast.get_source_segment(source, node) or ''
            quote = text.lstrip('rRfFbBuU')[:1]
            for field in node.values:
                if isinstance(field, ast.FormattedValue):
                    expression = ast.get_source_segment(source, field.value) or ''
                    if quote in expression or '\\' in expression:
                        problems.append(text)
    return problems


@pytest.mark.parametrize('path', SOURCES + sorted((PYTHON / 'tests').glob('*.py')), ids=lambda path: path.name)
def test_sources_parse_as_python_3_11(path):
    source = path.read_text(encoding='utf-8')
    tree = ast.parse(source, feature_version=(3, 11))
    assert fstring_problems(tree, source) == []


def test_the_fstring_check_recognises_python_3_12_syntax():
    for source in ["f'{'a'}'", 'f"{"\\n".join(x)}"']:
        assert fstring_problems(ast.parse(source), source), source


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


def test_each_reference_module_has_its_python_counterpart():
    reference = REPOSITORY / 'js' / 'src'
    # The editor operation outline is not part of the parse contract (§2).
    expected = {path.stem.replace('-', '_') for path in reference.glob('*.ts')} - {'outline', 'index'} | {'__init__'}
    assert {path.stem for path in SOURCES} == expected


def test_the_package_carries_the_major_version_of_the_language():
    version = tomllib.loads((PYTHON / 'pyproject.toml').read_text(encoding='utf-8'))['project']['version']
    language = re.search(r'\*\*Version:\*\* ([0-9.]+)', (REPOSITORY / 'docs' / 'lima-spec.md').read_text('utf-8'))
    assert version.split('.')[0] == language.group(1).split('.')[0]
    changelog = (PYTHON / 'CHANGELOG.md').read_text(encoding='utf-8')
    assert f'## [{version}]' in changelog


def test_the_package_license_is_the_repository_license():
    assert (PYTHON / 'LICENSE').read_bytes() == (REPOSITORY / 'LICENSE').read_bytes()


@pytest.mark.parametrize('name', ['README.md', 'CHANGELOG.md'])
def test_published_documents_link_absolutely(name):
    # Package indexes show these files outside the repository, where relative links break.
    text = (PYTHON / name).read_text(encoding='utf-8')
    assert [link for link in re.findall(r'\]\(([^)]*)\)', text) if not link.startswith('https://')] == []
