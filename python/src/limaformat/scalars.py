from __future__ import annotations

import math
import re
from datetime import timedelta

from .errors import Context, quote_preview, recover
from .limits import SAFE_INTEGER
from .value import EPOCH, Nodes, Value, nil

# §6. The patterns transcribe complete lexical productions and are applied with fullmatch. Numeric conversion is
# reached only after the decimal grammar accepts the spelling.
_NUMBER = re.compile('-?(?:(?:0|[1-9][0-9]*)(?:[.][0-9]+)?|[.][0-9]+)(?:[eE][+-]?[0-9]+)?')
_DATE = re.compile('[0-9]{4}-[0-9]{2}-[0-9]{2}(?:T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:Z|[+-][0-9]{2}:[0-9]{2}))?')
_TIMESTAMP_SHAPE = re.compile(
    '[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:[Tt]|[ \t]+)[0-9]{1,2}:[0-9]{2}(?::[0-9]{2}(?:[.][0-9]*)?)?'
    '(?:[ \t]*(?:[Zz]|[+-](?:[0-9]{1,2}(?::[0-9]{2})?|[0-9]{4})))?')
# §6 step 5. A date-time with a space for T, a fraction after the seconds, a space before the zone or an offset
# without its colon. The groups are the day, the clock, the fraction and the zone.
_LOOSE_DATE_TIME = re.compile(
    '([0-9]{4}-[0-9]{2}-[0-9]{2})[T ]([0-9]{2}:[0-9]{2}:[0-9]{2})([.][0-9]*)? ?(Z|[+-][0-9]{2}:?[0-9]{2})')
# YAML 1.2.2 §10.3.2, after Lima's null, boolean and decimal conversions.
_YAML_SCALAR = re.compile(
    'True|TRUE|False|FALSE|Null|NULL|0o[0-7]+|0x[0-9a-fA-F]+'
    '|[+-]?(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)(?:[eE][+-]?[0-9]+)?|[+-]?[.](?:inf|Inf|INF)|[.](?:nan|NaN|NAN)')
# §6 step 6. The spellings of YAML that the YAML readers read alike: the booleans and the null in another case, and
# the numbers with a plus sign, with a point and no digit after it, and in hexadecimal. No number takes an exponent.
_YAML_WORDS = {'True': True, 'TRUE': True, 'False': False, 'FALSE': False, 'Null': None, 'NULL': None}
_YAML_DECIMAL = re.compile('[+](?:0|[1-9][0-9]*)(?:[.][0-9]+)?|[+-]?(?:0|[1-9][0-9]*)[.]')
_YAML_HEXADECIMAL = re.compile('0x[0-9a-fA-F]+')
BLOCK_SCALAR_HINT = ('Use a mapping key with | or |- for multiline text and ^^ to join lines, or quote a one-line '
                     'string')
_YAML_HEADER = re.compile('>[+-]?|[|][+]|[|>](?:[+-]?[1-9]|[1-9][+-])')
_NONZERO_DIGIT = re.compile('[1-9]')
_EXPONENT = re.compile('[eE]')


def _unsupported(text: str) -> bool:
    return text[:1] in ('&', '*', '!') or _YAML_HEADER.fullmatch(text) is not None


def _days_before_year(year: int) -> int:
    y = year - 1
    return 365 * y + y // 4 - y // 100 + y // 400


_EPOCH_DAYS = _days_before_year(1970)
_MONTH_START = (0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365)


def _days_before_month(year: int, month: int) -> int:
    leap = year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)
    return _MONTH_START[month - 1] + (1 if month > 2 and leap else 0)


# The lexical production has already checked these ASCII digits.
def _two_digits(text: str, offset: int) -> int:
    return int(text[offset:offset + 2])


def _epoch_seconds(text: str) -> int | None:
    year = _two_digits(text, 0) * 100 + _two_digits(text, 2)
    month = _two_digits(text, 5)
    day = _two_digits(text, 8)
    hour = minute = second = zone_hour = zone_minute = 0
    sign = 'Z'
    if len(text) > 10:
        hour = _two_digits(text, 11)
        minute = _two_digits(text, 14)
        second = _two_digits(text, 17)
        sign = text[19]
        if sign != 'Z':
            zone_hour = _two_digits(text, 20)
            zone_minute = _two_digits(text, 23)
    if (year == 0 or month < 1 or month > 12 or day < 1
            or day > _days_before_month(year, month + 1) - _days_before_month(year, month)
            or hour > 23 or minute > 59 or second > 59 or zone_hour > 14 or zone_minute > 59
            or zone_hour == 14 and zone_minute != 0):
        return None
    days = _days_before_year(year) - _EPOCH_DAYS + _days_before_month(year, month) + day - 1
    offset = (-1 if sign == '-' else 1) * (zone_hour * 60 + zone_minute)
    seconds = ((days * 24 + hour) * 60 + minute - offset) * 60 + second
    if -_EPOCH_DAYS * 86400 <= seconds < (_days_before_year(10000) - _EPOCH_DAYS) * 86400:
        return seconds
    return None


# Prefix test for §6, including the three words true, false and null.
TYPED_PREFIX = re.compile('(?i:[0-9+.~-]|tr|fa|nu)')


# The same scalar productions apply to values and unquoted key candidates.
def _scalar_form(text: str) -> str | None:
    if text == 'null' or text == '~':
        return 'null'
    if text == 'true' or text == 'false':
        return 'bool'
    if _NUMBER.fullmatch(text):
        return 'float' if any(c in text for c in '.eE') else 'int'
    if _DATE.fullmatch(text):
        return 'date'
    if _TIMESTAMP_SHAPE.fullmatch(text):
        return 'timestamp'
    if _YAML_SCALAR.fullmatch(text):
        return 'yaml'
    return None


_SAFE_INTEGER_DIGITS = len(str(SAFE_INTEGER))


# §6 step 3. A spelling of more digits than the largest safe integer is out of range without converting it, which
# also keeps Python's limit on integer conversion out of reach.
def _safe_integer(text: str) -> int | None:
    if len(text.lstrip('-')) > _SAFE_INTEGER_DIGITS:
        return None
    value = int(text)
    return value if abs(value) <= SAFE_INTEGER else None


def key_requires_quotes(text: str) -> bool:
    form = _scalar_form(text)
    if form == 'null':
        return text != 'null'
    if form == 'int':
        value = _safe_integer(text)
        return value is None or str(value) != text
    return form in ('float', 'date', 'timestamp', 'yaml')


# §6 step 3. The float of a decimal spelling, or None where it overflows or rounds a nonzero value to zero.
def _float(text: str) -> float | None:
    value = float(text)  # IEEE 754, round to nearest, ties to even.
    mantissa = _EXPONENT.split(text, maxsplit=1)[0]
    if math.isfinite(value) and (value != 0 or not _NONZERO_DIGIT.search(mantissa)):
        return value if value != 0 else 0.0
    return None


# §6 step 6. The value that the YAML readers agree on for a spelling of YAML, which a recovery returns: a boolean
# or a null in another case, or a number that §6 step 3 accepts. Every other spelling stays a string.
def _yaml_value(text: str, nodes: Nodes) -> Value | None:
    if text in _YAML_WORDS:
        word = _YAML_WORDS[text]
        return nil(nodes) if word is None else Value(nodes, 'bool', spelling=text, value=word)
    if _YAML_HEXADECIMAL.fullmatch(text):
        value = int(text, 16)
        return None if value > SAFE_INTEGER else Value(nodes, 'int', spelling=text, value=value)
    if not _YAML_DECIMAL.fullmatch(text):
        return None
    if '.' not in text:
        value = _safe_integer(text[1:])
        return None if value is None else Value(nodes, 'int', spelling=text, value=value)
    number = _float(text)
    return None if number is None else Value(nodes, 'float', spelling=text, value=number)


# An unconverted spelling remains a source string under §4.1.
def convert(text: str, ctx: Context, nodes: Nodes, line: int) -> Value | None:
    form = _scalar_form(text) if TYPED_PREFIX.match(text) else None
    if _unsupported(text):
        hint = BLOCK_SCALAR_HINT if text[0] in '|>' else 'Quote the value to keep its text'
        recover(ctx, 'UNSUPPORTED_YAML', line, f'unsupported YAML spelling: {quote_preview(text)}', hint=hint)
    elif form == 'null':
        return nil(nodes)
    elif form == 'bool':
        return Value(nodes, 'bool', value=text == 'true')
    elif form == 'float':
        value = _float(text)
        if value is not None:
            return Value(nodes, 'float', spelling=text, value=value)
        recover(ctx, 'INVALID_NUMBER', line, f'number outside binary64 range: {quote_preview(text)}')
    elif form == 'int':
        value = _safe_integer(text)
        if value is not None:
            return Value(nodes, 'int', spelling=text, value=value)
        recover(ctx, 'INVALID_NUMBER', line, f'integer outside safe range: {quote_preview(text)}',
                hint='Quote the value to keep its text')
    elif form == 'date':
        seconds = _epoch_seconds(text)
        if seconds is not None:
            return Value(nodes, 'instant', spelling=text, epoch_seconds=seconds)
        recover(ctx, 'INVALID_DATE', line, f'invalid date: {quote_preview(text)}')
    elif form == 'timestamp':
        loose = _LOOSE_DATE_TIME.fullmatch(text)
        hint = 'Use T and a zone such as Z or +01:00. Add seconds (:00) if omitted, or quote the value'
        seconds = None
        if loose is not None:
            day, clock, fraction, zone = loose.groups()
            spelling = f'{day}T{clock}{f"{zone[:3]}:{zone[3:]}" if len(zone) == 5 else zone}'
            seconds = _epoch_seconds(spelling)
            if seconds is None:
                hint = 'A component of the date, time or offset is out of range. Correct it, or quote the value'
            else:
                dropped = '' if fraction is None else ', in whole seconds: the fraction is dropped'
                hint = f"Lima's spelling is {spelling}{dropped}"
        recover(ctx, 'INVALID_DATE', line, f"timestamp outside Lima's date grammar: {quote_preview(text)}", hint=hint)
        if seconds is not None:
            return Value(nodes, 'instant', spelling=text, epoch_seconds=seconds)
    elif form == 'yaml':
        recover(ctx, 'UNSUPPORTED_YAML', line, f'unsupported YAML scalar: {quote_preview(text)}',
                hint="Quote the value or use Lima's spelling")
        return _yaml_value(text, nodes)
    return None


def instant_text(epoch_seconds: int) -> str:
    moment = EPOCH + timedelta(seconds=epoch_seconds)
    return (f'{moment.year:04d}-{moment.month:02d}-{moment.day:02d}'
            f'T{moment.hour:02d}:{moment.minute:02d}:{moment.second:02d}Z')


def float_text(value: float) -> str:
    """§9.3: ECMAScript Number::toString in radix ten, without the plus sign of a positive exponent.

    Python's repr selects the same shortest round-trip digits. Only the notation differs.
    """
    if value == 0:
        return '0'
    sign = '-' if value < 0 else ''
    mantissa, _, exponent = repr(abs(value)).partition('e')
    whole, _, fraction = mantissa.partition('.')
    all_digits = whole + fraction
    digits = all_digits.lstrip('0')
    # The value is 0.digits times 10 to the n, the form in which ECMAScript states the notation thresholds.
    n = len(whole) + int(exponent or '0') - (len(all_digits) - len(digits))
    digits = digits.rstrip('0')
    k = len(digits)
    if k <= n <= 21:
        return sign + digits + '0' * (n - k)
    if 0 < n <= 21:
        return sign + digits[:n] + '.' + digits[n:]
    if -6 < n <= 0:
        return sign + '0.' + '0' * -n + digits
    rest = '.' + digits[1:] if k > 1 else ''
    return f'{sign}{digits[0]}{rest}e{n - 1}'


def scalar_text(s: Value) -> str:
    kind = s.kind
    if kind == 'null':
        return ''
    if kind == 'bool':
        return s.spelling if s.spelling is not None else 'true' if s.value else 'false'
    if kind == 'string':
        return s.value
    if kind == 'instant':
        return s.spelling if s.spelling is not None else instant_text(s.epoch_seconds)
    if kind == 'float':
        return s.spelling if s.spelling is not None else float_text(s.value)
    if kind == 'int':
        return s.spelling if s.spelling is not None else str(s.value)
    raise AssertionError(f'Expected a scalar, found {kind}')
