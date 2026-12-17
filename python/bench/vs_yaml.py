"""Reading speed of strict Lima Core against PyYAML, the YAML reader of Python front matter tools: CSafeLoader
(libyaml, C) as python-frontmatter and MkDocs read, and SafeLoader (pure Python) as Material for MkDocs' blog and
MyST-Parser read. The counterpart of js/bench/vs-yaml.ts and go/bench, on the same six documents. Written for PyYAML
6.0.5. The tests import it with a stand-in for PyYAML and time nothing; the package does not hold it. Run it from a
repository checkout:

    python bench/vs_yaml.py [--json]
"""
import gc
import json
import math
import platform
import sys
import timeit
from dataclasses import dataclass
from datetime import date, datetime, time, timezone
from functools import partial
from pathlib import Path
from typing import Any, Callable

PYTHON = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PYTHON / 'src'))

from limaformat import parse_core  # noqa: E402

DOCUMENTS = PYTHON.parent / 'go' / 'bench' / 'yaml-documents.json'
SAMPLES = 7


@dataclass(frozen=True)
class Reader:
    """A reader and its call: its label in the text output, its name in the JSON output as the cross-language runners
    name an implementation, and the call that is timed."""
    label: str
    implementation: str
    read: Callable[[str], Any]


def documents() -> list[tuple[str, str]]:
    """The name and the text of each of the six documents of the YAML comparisons."""
    with DOCUMENTS.open(encoding='utf-8') as file:
        return [(document['name'], '\n'.join(document['lines']) + '\n') for document in json.load(file)]


def readers(yaml) -> list[Reader]:
    """Lima with its strict default, and each loader of the PyYAML module given. A PyYAML built without libyaml has no
    CSafeLoader: the benchmark says so and leaves it out rather than time SafeLoader twice."""
    found = [Reader('Lima (parse_core)', 'python-lima-core', parse_core)]
    if hasattr(yaml, 'CSafeLoader'):
        found.append(Reader('PyYAML (CSafeLoader)', 'python-pyyaml-csafeloader',
                            partial(yaml.load, Loader=yaml.CSafeLoader)))
    else:
        print('yaml.CSafeLoader is missing, as PyYAML was built without libyaml: CSafeLoader is not measured',
              file=sys.stderr)
    found.append(Reader('PyYAML (SafeLoader)', 'python-pyyaml-safeloader', partial(yaml.load, Loader=yaml.SafeLoader)))
    return found


def difference(lima: Any, loaded: Any, path: str = '') -> str | None:
    """Where the value that Lima read differs from what a YAML reader loaded, as a path into the document, or None where
    they agree. A mapping's order does not count, a value equals one of its own type only (True is not 1), and an
    instant of Lima equals PyYAML's datetime of the same instant, or its date for midnight in UTC."""
    if isinstance(lima, dict) and isinstance(loaded, dict) and lima.keys() == loaded.keys():
        for key in lima:
            found = difference(lima[key], loaded[key], f'{path}/{key}')
            if found is not None:
                return found
        return None
    if isinstance(lima, list) and isinstance(loaded, list) and len(lima) == len(loaded):
        for index, (item, other) in enumerate(zip(lima, loaded)):
            found = difference(item, other, f'{path}/{index}')
            if found is not None:
                return found
        return None
    if isinstance(lima, datetime) and type(loaded) is date:
        loaded = datetime.combine(loaded, time(), timezone.utc)
    if type(lima) is type(loaded) and lima == loaded:
        return None
    return f'{path!r}: Lima {lima!r}, YAML {loaded!r}'


def check(named_documents: list[tuple[str, str]], all_readers: list[Reader]) -> None:
    """Reads every document once with every reader, before any timing. A document that a reader refuses, or that a
    YAML reader reads otherwise than Lima, stops the benchmark with its name."""
    for name, text in named_documents:
        values = []
        for reader in all_readers:
            try:
                values.append(reader.read(text))
            except Exception as error:
                raise SystemExit(f'{name}: {reader.label} refuses the document: {type(error).__name__}: {error}')
        lima = values[0]
        for reader, value in zip(all_readers[1:], values[1:]):
            found = difference(lima, value)
            if found is not None:
                raise SystemExit(f'{name}: Lima and {reader.label} read different values at {found}')


def measure(name: str, reader: Reader, text: str) -> dict[str, Any]:
    """The time of one call in microseconds over independent samples, as a row of the cross-language runners' JSON.
    timeit's autorange warms the reader up and finds the calls of a sample, the fewest that take 0.2 seconds or more.
    The garbage collector stays on, as in a program that reads front matter."""
    timer = timeit.Timer(partial(reader.read, text), setup=gc.enable)
    iterations, _ = timer.autorange()
    samples = sorted(timer.timeit(iterations) * 1e6 / iterations for _ in range(SAMPLES))
    median = samples[SAMPLES // 2]
    return {'name': name, 'implementation': reader.implementation, 'iterations': iterations, 'samples': SAMPLES,
            'medianUs': median, 'p95Us': samples[min(SAMPLES - 1, math.ceil(SAMPLES * 0.95) - 1)],
            'minUs': samples[0], 'maxUs': samples[-1], 'opsPerSec': 1e6 / median}


def main(arguments: list[str]) -> None:
    if arguments not in ([], ['--json']):
        raise SystemExit('Usage: python bench/vs_yaml.py [--json]')
    try:
        import yaml
    except ImportError:
        raise SystemExit('PyYAML is not installed; the benchmark is written for PyYAML 6.0.5: '
                         'pip install pyyaml==6.0.5') from None
    json_output = arguments == ['--json']
    all_readers = readers(yaml)
    named_documents = documents()
    check(named_documents, all_readers)
    if not json_output:
        print(f'PyYAML {yaml.__version__} on Python {platform.python_version()}\n')
    results = []
    for name, text in named_documents:
        rows = [measure(name, reader, text) for reader in all_readers]
        results += rows
        if not json_output:
            print(name)
            for reader, row in zip(all_readers, rows):
                print(f'  {reader.label:<28} median {row["medianUs"]:9.2f} us/op  p95 {row["p95Us"]:9.2f} us/op  '
                      f'{row["opsPerSec"]:9.0f} ops/sec')
            for reader, row in zip(all_readers[1:], rows[1:]):
                print(f'  → median: Lima is {row["medianUs"] / rows[0]["medianUs"]:.2f}x the speed of {reader.label}')
            print()
    if json_output:
        print(json.dumps({'pythonVersion': platform.python_version(), 'pyyamlVersion': yaml.__version__,
                          'results': results}, indent=2))


if __name__ == '__main__':
    main(sys.argv[1:])
