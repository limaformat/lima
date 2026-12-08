# Scanners keep offsets at character boundaries so retained text is a slice of the source. A Python string is a
# sequence of code points, the unit §1 counts, so the next character is always one offset further. The empty string
# marks end of line.

# §1 whitespace. Python's str.isspace() differs from this set (it includes U+001C–U+001F and U+0085).
WHITESPACE = frozenset(
    '\t\n\x0b\x0c\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a'
    '\u2028\u2029\u202f\u205f\u3000\ufeff'
)
WHITESPACE_CHARACTERS = ''.join(sorted(WHITESPACE))


def look_ahead(text: str, offset: int) -> str:
    return text[offset] if offset < len(text) else ''


def white(text: str, offset: int) -> bool:
    return offset < len(text) and text[offset] in WHITESPACE


def skip_space(text: str, start: int, end: int) -> int:
    while start < end and text[start] in WHITESPACE:
        start += 1
    return start


def trim_end(text: str, start: int, end: int) -> int:
    while end > start and text[end - 1] in WHITESPACE:
        end -= 1
    return end


def padding(text: str, offset: int) -> bool:
    return offset < len(text) and text[offset] in ' \t'


def skip_padding(text: str, start: int, end: int) -> int:
    while start < end and text[start] in ' \t':
        start += 1
    return start


def trim_padding(text: str, start: int, end: int) -> int:
    while end > start and text[end - 1] in ' \t':
        end -= 1
    return end


def trim(text: str) -> str:
    """Remove §1 whitespace at both ends, for diagnostic previews."""
    return text.strip(WHITESPACE_CHARACTERS)


# §4.1. A hash starts a comment at the value start or after space or tab.
def starts_comment(text: str, start: int, i: int, on_wide=None) -> bool:
    if text[i] != '#':
        return False
    if i == start or padding(text, i - 1):
        return True
    if on_wide is not None and white(text, i - 1):
        on_wide(i - 1)
    return False


# §4.1 step 3. A hash separated from a closing delimiter solely by whitespace starts a comment. Whitespace other than
# padding before it is then a value edge, diagnosed there.
def comment_after_close(text: str, close: int, i: int) -> bool:
    return look_ahead(text, i) == '#' and i > close + 1 and skip_space(text, close + 1, i) == i


def comment_start(text: str, start: int, from_: int, on_wide=None) -> int:
    i = text.find('#', from_)
    while i >= 0:
        if starts_comment(text, start, i, on_wide):
            return i
        i = text.find('#', i + 1)
    return len(text)
