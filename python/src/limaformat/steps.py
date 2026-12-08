"""Recursive procedures on an explicit stack.

A procedure that would call itself is written as a generator: it yields the generator of each call it needs and
receives that call's result. run drives them on a list, so their depth follows the data and never the interpreter's
recursion limit. A deep caller cannot meet RecursionError, and the limit stays as the caller set it.
"""
from __future__ import annotations

from collections.abc import Generator
from typing import Any, TypeVar

T = TypeVar('T')

# A procedure's generator: it yields calls, receives their results and returns its own.
Steps = Generator[Generator[Any, Any, Any], Any, T]


def run(start: Steps[T]) -> T:
    stack: list[Steps[Any]] = [start]
    result: Any = None
    while True:
        try:
            call = stack[-1].send(result)
        except StopIteration as finished:
            stack.pop()
            if not stack:
                return finished.value
            result = finished.value
        else:
            stack.append(call)
            result = None
