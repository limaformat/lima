import re
from bisect import bisect_right

from .unicode_key_table import UNICODE_KEY_RANGES

# Each range is (first, last, mask) with mask 1 for L, 2 for M and 4 for N (Unicode 18.0.0, §3).
_FIRST = UNICODE_KEY_RANGES[0::3]
_LAST = UNICODE_KEY_RANGES[1::3]
_MASK = UNICODE_KEY_RANGES[2::3]
_ASCII_NAME = re.compile('[A-Za-z0-9_]+')


def _unicode_key_category(code_point: int) -> int:
    index = bisect_right(_FIRST, code_point) - 1
    return _MASK[index] if index >= 0 and code_point <= _LAST[index] else 0


def is_key_initial(c: str) -> bool:
    code_point = ord(c)
    if code_point <= 0x7f:
        return c == '_' or '0' <= c <= '9' or 'A' <= c <= 'Z' or 'a' <= c <= 'z'
    return _unicode_key_category(code_point) & 5 != 0  # L or N


def is_key_character(c: str) -> bool:
    code_point = ord(c)
    if code_point <= 0x7f:
        return is_key_initial(c) or c in ':-*'
    return code_point == 0xb7 or _unicode_key_category(code_point) != 0  # L, M or N


def is_valid_unquoted_key(name: str, allow_slash: bool = False) -> bool:
    # Each ASCII letter, digit or underscore is valid at every key position.
    if _ASCII_NAME.fullmatch(name):
        return True
    if not name or not is_key_initial(name[0]):
        return False
    return all(is_key_character(c) or allow_slash and c == '/' for c in name[1:])
