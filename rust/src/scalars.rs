//! §6. Scalar conversion.
//!
//! Each lexical production is a function that accepts exactly its spellings. Numeric conversion is reached only
//! after the decimal grammar accepts the spelling.

use std::borrow::Cow;

use crate::errors::{quote_preview, recover, Extra, LimaDiagnosticCode, LimaError};
use crate::limits::SAFE_INTEGER;
use crate::reader::Reader;
use crate::value::{Instant, Kind, Node, NodeRef};

pub(crate) const BLOCK_SCALAR_HINT: &str =
    "Use a mapping key with | or |- for multiline text and ^^ to join lines, or quote a one-line string";

/// A cursor over the bytes of a candidate spelling. The productions hold ASCII only.
struct Lexer<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Lexer<'a> {
    fn new(text: &'a str) -> Self {
        Self { bytes: text.as_bytes(), at: 0 }
    }

    /// Consume one byte of the set, if the next is one.
    fn one_of(&mut self, set: &[u8]) -> bool {
        let found = self.bytes.get(self.at).is_some_and(|byte| set.contains(byte));
        self.at += usize::from(found);
        found
    }

    /// Consume a run of bytes of the set and return its length.
    fn run(&mut self, set: &[u8]) -> usize {
        let start = self.at;
        while self.one_of(set) {}
        self.at - start
    }

    fn digits(&mut self) -> usize {
        self.run(b"0123456789")
    }

    /// Consume an exponent if one starts here. False for an exponent marker without digits.
    fn optional_exponent(&mut self) -> bool {
        if !self.one_of(b"eE") {
            return true;
        }
        self.one_of(b"+-");
        self.digits() > 0
    }

    fn at_end(&self) -> bool {
        self.at == self.bytes.len()
    }
}

/// Whether `text` has the shape of `picture`, in which `d` stands for a digit, `s` for a sign and any other
/// character for itself.
fn shaped(text: &str, picture: &str) -> bool {
    text.len() == picture.len()
        && text.bytes().zip(picture.bytes()).all(|(byte, expected)| match expected {
            b'd' => byte.is_ascii_digit(),
            b's' => byte == b'+' || byte == b'-',
            _ => byte == expected,
        })
}

/// `number`: an optional minus, an integer without a leading zero and an optional fraction, or a fraction alone,
/// then an optional exponent.
fn is_number(text: &str) -> bool {
    let mut lexer = Lexer::new(text);
    lexer.one_of(b"-");
    let leading_zero = lexer.bytes.get(lexer.at) == Some(&b'0');
    let integer = lexer.digits();
    if leading_zero && integer > 1 {
        return false;
    }
    let fraction = lexer.one_of(b".").then(|| lexer.digits());
    if fraction == Some(0) || integer == 0 && fraction.is_none() {
        return false;
    }
    lexer.optional_exponent() && lexer.at_end()
}

/// `date`: a calendar date, alone or with a time of day and a zone.
fn is_date(text: &str) -> bool {
    shaped(text, "dddd-dd-dd") || shaped(text, "dddd-dd-ddTdd:dd:ddZ") || shaped(text, "dddd-dd-ddTdd:dd:ddsdd:dd")
}

/// The length of a `short-field`.
fn one_or_two(count: usize) -> bool {
    count == 1 || count == 2
}

/// A year and two instances of `short-field`, with a hyphen between them.
fn short_date(lexer: &mut Lexer<'_>) -> bool {
    lexer.digits() == 4
        && lexer.one_of(b"-")
        && one_or_two(lexer.digits())
        && lexer.one_of(b"-")
        && one_or_two(lexer.digits())
}

/// `timestamp-shape` (§6 step 5): the date-times YAML 1.2.2 reads that `date` does not.
fn is_timestamp_shape(text: &str) -> bool {
    let mut lexer = Lexer::new(text);
    if !short_date(&mut lexer) || !lexer.one_of(b"Tt") && lexer.run(b" \t") == 0 {
        return false;
    }
    if !(one_or_two(lexer.digits()) && lexer.one_of(b":") && lexer.digits() == 2) {
        return false;
    }
    if lexer.one_of(b":") {
        if lexer.digits() != 2 {
            return false;
        }
        if lexer.one_of(b".") {
            lexer.digits();
        }
    }
    if lexer.at_end() {
        return true;
    }
    lexer.run(b" \t");
    if lexer.one_of(b"Zz") {
        return lexer.at_end();
    }
    if !lexer.one_of(b"+-") {
        return false;
    }
    // An offset is hours, hours and minutes with a colon, or four digits.
    let hours = lexer.digits();
    let offset =
        if lexer.one_of(b":") { one_or_two(hours) && lexer.digits() == 2 } else { one_or_two(hours) || hours == 4 };
    offset && lexer.at_end()
}

/// §6 step 5. A date-time with a space for T, a fraction after the seconds, a space before the zone or an offset
/// without its colon.
struct LooseDateTime<'a> {
    day: &'a str,
    clock: &'a str,
    has_fraction: bool,
    zone: &'a str,
}

fn loose_date_time(text: &str) -> Option<LooseDateTime<'_>> {
    let day = text.get(..10).filter(|day| shaped(day, "dddd-dd-dd"))?;
    if !matches!(text.as_bytes().get(10), Some(b'T' | b' ')) {
        return None;
    }
    let clock = text.get(11..19).filter(|clock| shaped(clock, "dd:dd:dd"))?;
    let mut lexer = Lexer { bytes: text.as_bytes(), at: 19 };
    let has_fraction = lexer.one_of(b".");
    if has_fraction {
        lexer.digits();
    }
    lexer.one_of(b" ");
    let zone = text.get(lexer.at..)?;
    let valid = zone == "Z" || shaped(zone, "sdd:dd") || shaped(zone, "sdddd");
    valid.then_some(LooseDateTime { day, clock, has_fraction, zone })
}

/// YAML 1.2.2 §10.3.2, after Lima's null, boolean and decimal conversions.
fn is_yaml_scalar(text: &str) -> bool {
    if matches!(text, "True" | "TRUE" | "False" | "FALSE" | "Null" | "NULL" | ".nan" | ".NaN" | ".NAN") {
        return true;
    }
    if let Some(digits) = text.strip_prefix("0o") {
        return !digits.is_empty() && digits.bytes().all(|byte| (b'0'..=b'7').contains(&byte));
    }
    if let Some(digits) = text.strip_prefix("0x") {
        return !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_hexdigit());
    }
    let unsigned = text.strip_prefix(['+', '-']).unwrap_or(text);
    matches!(unsigned, ".inf" | ".Inf" | ".INF") || is_yaml_decimal(unsigned)
}

/// A decimal number in YAML's wider grammar, after its sign: leading zeros, or a point without a fraction.
fn is_yaml_decimal(unsigned: &str) -> bool {
    let mut lexer = Lexer::new(unsigned);
    let integer = lexer.digits();
    let fraction = lexer.one_of(b".").then(|| lexer.digits());
    if integer == 0 && fraction.unwrap_or(0) == 0 {
        return false;
    }
    lexer.optional_exponent() && lexer.at_end()
}

/// A base prefix in either case and any digits of that base, after an optional sign where the base is two or eight.
fn is_yaml_based(unsigned: &str) -> bool {
    let (digits, signed): (&[u8], bool) = match unsigned.as_bytes() {
        [b'0', b'b' | b'B', ..] => (b"01", true),
        [b'0', b'o' | b'O', ..] => (b"01234567", true),
        [b'0', b'x' | b'X', ..] => (b"0123456789abcdefABCDEF", false),
        _ => return false,
    };
    let mut lexer = Lexer { bytes: unsigned.as_bytes(), at: 2 };
    if signed {
        lexer.one_of(b"+-");
    }
    lexer.run(digits);
    lexer.at_end()
}

/// A number in base sixty: an integer without a leading zero, or a float that ends in a point and any digits.
fn is_yaml_sexagesimal(unsigned: &str) -> bool {
    let mut lexer = Lexer::new(unsigned);
    if lexer.digits() == 0 {
        return false;
    }
    let mut sixties = 0;
    while lexer.one_of(b":") {
        // `sixty`: one digit, or two of which the first is at most five.
        let first = lexer.at;
        match lexer.digits() {
            1 => {}
            2 if lexer.bytes[first] <= b'5' => {}
            _ => return false,
        }
        sixties += 1;
    }
    if sixties == 0 {
        return false;
    }
    if lexer.at_end() {
        return !unsigned.starts_with('0');
    }
    lexer.one_of(b".") && {
        lexer.digits();
        lexer.at_end()
    }
}

/// A date with a `short-clock`: after `T` with a zone, or after spaces without one.
fn is_yaml_short_clock_date(text: &str) -> bool {
    let mut lexer = Lexer::new(text);
    if !short_date(&mut lexer) {
        return false;
    }
    let zoned = lexer.one_of(b"Tt");
    if !zoned && lexer.run(b" ") == 0 {
        return false;
    }
    let clock = one_or_two(lexer.digits())
        && lexer.one_of(b":")
        && one_or_two(lexer.digits())
        && lexer.one_of(b":")
        && one_or_two(lexer.digits());
    if !clock || lexer.one_of(b".,") && lexer.digits() == 0 {
        return false;
    }
    let zone = &text[lexer.at..];
    if zoned {
        zone == "Z" || shaped(zone, "sdd:dd")
    } else {
        zone.is_empty()
    }
}

/// `yaml-typed-key`, for a key candidate without its underscores: a superset of what a YAML reader types as a number
/// or as a date and `key_requires_quotes` does not take. A number, also after a base prefix or in base sixty, and a
/// date with a clock whose minutes or seconds have one digit.
pub(crate) fn is_yaml_typed_key(text: &str) -> bool {
    let unsigned = text.strip_prefix(['+', '-']).unwrap_or(text);
    is_yaml_decimal(unsigned)
        || is_yaml_based(unsigned)
        || is_yaml_sexagesimal(unsigned)
        || is_yaml_short_clock_date(text)
}

/// §6 step 1. An anchor, alias or tag, or a block scalar header Lima does not have: a folded header, a keep
/// indicator or an indentation indicator.
fn is_unsupported(text: &str) -> bool {
    matches!(
        text.as_bytes(),
        [b'&' | b'*' | b'!', ..]
            | [b'>']
            | [b'>', b'+' | b'-']
            | [b'|', b'+']
            | [b'|' | b'>', b'1'..=b'9']
            | [b'|' | b'>', b'+' | b'-', b'1'..=b'9']
            | [b'|' | b'>', b'1'..=b'9', b'+' | b'-']
    )
}

fn days_before_year(year: i64) -> i64 {
    let y = year - 1;
    365 * y + y.div_euclid(4) - y.div_euclid(100) + y.div_euclid(400)
}

const MONTH_START: [i64; 13] = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365];

fn days_before_month(year: i64, month: i64) -> i64 {
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    MONTH_START[(month - 1) as usize] + i64::from(month > 2 && leap)
}

/// The lexical production has already checked these ASCII digits.
fn two_digits(bytes: &[u8], offset: usize) -> i64 {
    i64::from(bytes[offset] - b'0') * 10 + i64::from(bytes[offset + 1] - b'0')
}

/// The instant of a `date` spelling, or none when a component, the offset or the resulting UTC year is invalid.
fn epoch_seconds(text: &str) -> Option<i64> {
    let bytes = text.as_bytes();
    let epoch = days_before_year(1970);
    let year = two_digits(bytes, 0) * 100 + two_digits(bytes, 2);
    let (month, day) = (two_digits(bytes, 5), two_digits(bytes, 8));
    let (mut hour, mut minute, mut second, mut zone_hour, mut zone_minute) = (0, 0, 0, 0, 0);
    let mut sign = b'Z';
    if bytes.len() > 10 {
        hour = two_digits(bytes, 11);
        minute = two_digits(bytes, 14);
        second = two_digits(bytes, 17);
        sign = bytes[19];
        if sign != b'Z' {
            zone_hour = two_digits(bytes, 20);
            zone_minute = two_digits(bytes, 23);
        }
    }
    if year == 0 || !(1..=12).contains(&month) || day < 1 {
        return None;
    }
    if day > days_before_month(year, month + 1) - days_before_month(year, month) {
        return None;
    }
    if hour > 23
        || minute > 59
        || second > 59
        || zone_hour > 14
        || zone_minute > 59
        || zone_hour == 14 && zone_minute != 0
    {
        return None;
    }
    let days = days_before_year(year) - epoch + days_before_month(year, month) + day - 1;
    let direction = if sign == b'-' { -1 } else { 1 };
    let offset = direction * (zone_hour * 60 + zone_minute);
    let seconds = ((days * 24 + hour) * 60 + minute - offset) * 60 + second;
    (-epoch * 86400..(days_before_year(10000) - epoch) * 86400).contains(&seconds).then_some(seconds)
}

/// Prefix test for §6, including the three words true, false and null in any case.
pub(crate) fn typed_prefix(text: &str) -> bool {
    let bytes = text.as_bytes();
    if matches!(bytes.first(), Some(b'0'..=b'9' | b'+' | b'.' | b'~' | b'-')) {
        return true;
    }
    bytes.get(..2).is_some_and(|word| [b"tr", b"fa", b"nu"].iter().any(|prefix| word.eq_ignore_ascii_case(*prefix)))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Form {
    Null,
    Bool,
    Int,
    Float,
    Date,
    Timestamp,
    Yaml,
}

/// The same scalar productions apply to values and unquoted key candidates.
fn scalar_form(text: &str) -> Option<Form> {
    Some(match text {
        "null" | "~" => Form::Null,
        "true" | "false" => Form::Bool,
        _ if is_number(text) => {
            if text.contains(['.', 'e', 'E']) {
                Form::Float
            } else {
                Form::Int
            }
        }
        _ if is_date(text) => Form::Date,
        _ if is_timestamp_shape(text) => Form::Timestamp,
        _ if is_yaml_scalar(text) => Form::Yaml,
        _ => return None,
    })
}

/// The value of an integer spelling of `number` within the safe range. The range has sixteen digits.
fn safe_integer(text: &str) -> Option<i64> {
    let digits = text.strip_prefix('-').unwrap_or(text);
    if digits.len() > 16 {
        return None;
    }
    text.parse::<i64>().ok().filter(|value| value.abs() <= SAFE_INTEGER)
}

pub(crate) fn key_requires_quotes(text: &str) -> bool {
    match scalar_form(text) {
        Some(Form::Null) => text != "null",
        // An integer is its own spelling as a key, except minus zero.
        Some(Form::Int) => safe_integer(text).is_none() || text == "-0",
        Some(Form::Float | Form::Date | Form::Timestamp | Form::Yaml) => true,
        Some(Form::Bool) | None => false,
    }
}

/// The float of a spelling that Rust parses, or none for one outside binary64: an infinity, or a zero from a
/// mantissa that is not zero. IEEE 754, round to nearest, ties to even. A zero is positive.
fn binary64(text: &str) -> Option<f64> {
    let value: f64 = text.parse().expect("a number spelling parses as a float");
    let mantissa = text.split(['e', 'E']).next().unwrap_or(text);
    let underflow = value == 0.0 && mantissa.bytes().any(|byte| (b'1'..=b'9').contains(&byte));
    (value.is_finite() && !underflow).then_some(if value == 0.0 { 0.0 } else { value })
}

/// The decimal numbers of `yaml-shared-scalar`: a plus sign before a whole number and an optional fraction, or a
/// whole number of either sign and a point with no digit after it. Whether the spelling is a float, or none for
/// another spelling.
fn yaml_decimal(text: &str) -> Option<bool> {
    let mut lexer = Lexer::new(text);
    let plus = lexer.one_of(b"+");
    if !plus {
        lexer.one_of(b"-");
    }
    let leading_zero = lexer.bytes.get(lexer.at) == Some(&b'0');
    let whole = lexer.digits();
    let fraction = lexer.one_of(b".").then(|| lexer.digits());
    if whole == 0 || leading_zero && whole > 1 || !lexer.at_end() {
        return None;
    }
    match fraction {
        Some(0) => Some(true),
        Some(_) if plus => Some(true),
        None if plus => Some(false),
        _ => None,
    }
}

/// §6 step 6. The value that the YAML readers agree on for a spelling `is_yaml_scalar` accepts, which a recovery
/// returns: a boolean or a null in another case, or a number that §6 step 3 accepts with a plus sign, with a point
/// and no digit after it, or in hexadecimal. No number takes an exponent. Every other spelling stays a string.
fn yaml_value(text: &str) -> Option<Kind<'_>> {
    let spelling = Some(text);
    match text {
        "Null" | "NULL" => return Some(Kind::Null),
        "True" | "TRUE" | "False" | "FALSE" => return Some(Kind::Bool { value: text.starts_with('T'), spelling }),
        _ => {}
    }
    if let Some(digits) = text.strip_prefix("0x") {
        let value = i64::from_str_radix(digits, 16).ok().filter(|&value| value <= SAFE_INTEGER)?;
        return Some(Kind::Int { spelling, value });
    }
    if yaml_decimal(text)? {
        binary64(text).map(|value| Kind::Float { spelling, value })
    } else {
        safe_integer(&text[1..]).map(|value| Kind::Int { spelling, value })
    }
}

/// An unconverted spelling remains a source string under §4.1.
pub(crate) fn convert<'a>(text: &'a str, ctx: &mut Reader<'_>, line: usize) -> Result<Option<NodeRef<'a>>, LimaError> {
    let form = if typed_prefix(text) { scalar_form(text) } else { None };
    let spelling = Some(text);
    let kind = if is_unsupported(text) {
        let hint = if text.starts_with(['|', '>']) { BLOCK_SCALAR_HINT } else { "Quote the value to keep its text" };
        let detail = format!("unsupported YAML spelling: {}", quote_preview(text));
        recover(ctx, LimaDiagnosticCode::UnsupportedYaml, line, &detail, Extra::hint(hint))?;
        None
    } else {
        match form {
            None => None,
            Some(Form::Null) => Some(Kind::Null),
            Some(Form::Bool) => Some(Kind::Bool { value: text == "true", spelling: None }),
            Some(Form::Float) => {
                // The grammar is a subset of the one Rust parses.
                let value = binary64(text);
                if value.is_none() {
                    let detail = format!("number outside binary64 range: {}", quote_preview(text));
                    recover(ctx, LimaDiagnosticCode::InvalidNumber, line, &detail, Extra::default())?;
                }
                value.map(|value| Kind::Float { spelling, value })
            }
            Some(Form::Int) => match safe_integer(text) {
                Some(value) => Some(Kind::Int { spelling, value }),
                None => {
                    let detail = format!("integer outside safe range: {}", quote_preview(text));
                    let hint = Extra::hint("Quote the value to keep its text");
                    recover(ctx, LimaDiagnosticCode::InvalidNumber, line, &detail, hint)?;
                    None
                }
            },
            Some(Form::Date) => match epoch_seconds(text) {
                Some(epoch_seconds) => Some(Kind::Instant { spelling, epoch_seconds }),
                None => {
                    let detail = format!("invalid date: {}", quote_preview(text));
                    recover(ctx, LimaDiagnosticCode::InvalidDate, line, &detail, Extra::default())?;
                    None
                }
            },
            Some(Form::Timestamp) => {
                let mut hint =
                    "Use T and a zone such as Z or +01:00. Add seconds (:00) if omitted, or quote the value".to_owned();
                let mut seconds = None;
                if let Some(LooseDateTime { day, clock, has_fraction, zone }) = loose_date_time(text) {
                    let zone = if zone.len() == 5 { format!("{}:{}", &zone[..3], &zone[3..]) } else { zone.to_owned() };
                    let corrected = format!("{day}T{clock}{zone}");
                    seconds = epoch_seconds(&corrected);
                    hint = if seconds.is_none() {
                        "A component of the date, time or offset is out of range. Correct it, or quote the value"
                            .to_owned()
                    } else if has_fraction {
                        format!("Lima's spelling is {corrected}, in whole seconds: the fraction is dropped")
                    } else {
                        format!("Lima's spelling is {corrected}")
                    };
                }
                let detail = format!("timestamp outside Lima's date grammar: {}", quote_preview(text));
                recover(ctx, LimaDiagnosticCode::InvalidDate, line, &detail, Extra::hint(&hint))?;
                seconds.map(|epoch_seconds| Kind::Instant { spelling, epoch_seconds })
            }
            Some(Form::Yaml) => {
                let detail = format!("unsupported YAML scalar: {}", quote_preview(text));
                let hint = Extra::hint("Quote the value or use Lima's spelling");
                recover(ctx, LimaDiagnosticCode::UnsupportedYaml, line, &detail, hint)?;
                yaml_value(text)
            }
        }
    };
    Ok(kind.map(|kind| ctx.nodes.node(kind)))
}

/// Whether twice a positive finite float is exactly the odd number `odd_multiple` times ten to the `power`. A float
/// is an odd number times a power of two, and so is `odd_multiple` × 5^power × 2^power: the two are equal when
/// their odd numbers and their powers of two are.
fn is_half_of(value: f64, odd_multiple: u128, power: i32) -> bool {
    let bits = value.to_bits();
    let (fraction, biased_exponent) = (bits & ((1 << 52) - 1), (bits >> 52) as i32);
    let (mantissa, exponent) =
        if biased_exponent == 0 { (fraction, -1074) } else { (fraction | 1 << 52, biased_exponent - 1075) };
    let zeros = mantissa.trailing_zeros();
    let (odd, power_of_two) = (u128::from(mantissa >> zeros), exponent + zeros as i32);
    // A product too large for the arithmetic is larger than any number it is compared with here.
    let times_fives =
        |number: u128| 5u128.checked_pow(power.unsigned_abs()).and_then(|fives| fives.checked_mul(number));
    power_of_two + 1 == power
        && if power >= 0 { times_fives(odd_multiple) == Some(odd) } else { times_fives(odd) == Some(odd_multiple) }
}

/// The digits of ECMAScript's `Number::toString` for a positive finite float, and the power of ten of the first
/// one: the fewest digits that read back as the float, of several such spellings the closest to it, and of two
/// equally close the one with the even last digit. Rust's exponent format gives the fewest digits and a closest
/// spelling, but of two equally close not always the even one: 1000000000000000.25 lies midway between …0.2 and
/// …0.3, and Rust writes …0.3. So an odd last digit is looked at again.
fn shortest_digits(value: f64) -> (String, i32) {
    let scientific = format!("{value:e}");
    let (mantissa, exponent) = scientific.split_once('e').expect("the exponent format has an exponent");
    let digits: String = mantissa.chars().filter(char::is_ascii_digit).collect();
    let exponent = exponent.parse::<i32>().expect("the exponent is an integer");
    // At most seventeen digits distinguish a float.
    let number = digits.parse::<u64>().expect("the digits of a float are a number");
    if number % 2 == 0 {
        return (digits, exponent);
    }
    let last_place = exponent - (digits.len() as i32 - 1);
    for neighbour in [number - 1, number + 1] {
        // A neighbour with another count of digits would be a shorter spelling, and there is none.
        let spelling = neighbour.to_string();
        let equally_close = is_half_of(value, u128::from(number) + u128::from(neighbour), last_place);
        if spelling.len() == digits.len() && equally_close && format!("{spelling}e{last_place}").parse() == Ok(value) {
            return (spelling, exponent);
        }
    }
    (digits, exponent)
}

/// §9.3: ECMAScript's `Number::toString` in radix ten, without the plus sign of a positive exponent.
pub(crate) fn float_text(value: f64) -> String {
    if value == 0.0 {
        return "0".to_owned();
    }
    let (digits, exponent) = shortest_digits(value.abs());
    // The value is 0.digits times ten to the n, the form in which ECMAScript states the notation thresholds.
    let n = exponent + 1;
    let k = digits.len() as i32;
    let sign = if value < 0.0 { "-" } else { "" };
    if k <= n && n <= 21 {
        format!("{sign}{digits}{}", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        let (whole, fraction) = digits.split_at(n as usize);
        format!("{sign}{whole}.{fraction}")
    } else if -6 < n && n <= 0 {
        format!("{sign}0.{}{digits}", "0".repeat(-n as usize))
    } else {
        let (first, rest) = digits.split_at(1);
        let point = if rest.is_empty() { "" } else { "." };
        format!("{sign}{first}{point}{rest}e{}", n - 1)
    }
}

/// The text of a scalar in a string (§9.3 step 3).
pub(crate) fn scalar_text<'n>(scalar: &'n Node<'_>) -> Cow<'n, str> {
    match &scalar.kind {
        Kind::Null => Cow::Borrowed(""),
        Kind::Bool { spelling: Some(spelling), .. } => Cow::Borrowed(spelling),
        Kind::Bool { value, spelling: None } => Cow::Borrowed(if *value { "true" } else { "false" }),
        Kind::String { value, .. } => Cow::Borrowed(value),
        Kind::Instant { spelling: Some(spelling), .. }
        | Kind::Float { spelling: Some(spelling), .. }
        | Kind::Int { spelling: Some(spelling), .. } => Cow::Borrowed(spelling),
        Kind::Instant { epoch_seconds, spelling: None } => {
            Cow::Owned(Instant { epoch_seconds: *epoch_seconds }.to_string())
        }
        Kind::Float { value, spelling: None } => Cow::Owned(float_text(*value)),
        Kind::Int { value, spelling: None } => Cow::Owned(value.to_string()),
        Kind::Mapping(_) | Kind::Array(_) => unreachable!("§9.3 step 1 has rejected a collection"),
    }
}
