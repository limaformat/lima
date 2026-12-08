//! §3. The characters of an unquoted key.

use crate::unicode_key_table::UNICODE_KEY_RANGES;

const LETTER: u32 = 1;
const MARK: u32 = 2;
const NUMBER: u32 = 4;

/// The general category of a character above ASCII as the key grammar sees it: letter, mark, number, or zero.
/// The table lists ranges in ascending order as triples of first, last and category.
fn unicode_key_category(c: char) -> u32 {
    let code_point = u32::from(c);
    let mut low = 0;
    let mut high = UNICODE_KEY_RANGES.len() / 3;
    while low < high {
        let mid = (low + high) / 2;
        let range = &UNICODE_KEY_RANGES[mid * 3..mid * 3 + 3];
        if code_point < range[0] {
            high = mid;
        } else if code_point > range[1] {
            low = mid + 1;
        } else {
            return range[2];
        }
    }
    0
}

pub(crate) fn is_key_initial(c: char) -> bool {
    if c.is_ascii() {
        return c == '_' || c.is_ascii_alphanumeric();
    }
    unicode_key_category(c) & (LETTER | NUMBER) != 0
}

pub(crate) fn is_key_character(c: char) -> bool {
    if c.is_ascii() {
        return is_key_initial(c) || c == ':' || c == '-' || c == '*';
    }
    c == '\u{b7}' || unicode_key_category(c) & (LETTER | MARK | NUMBER) != 0
}

/// `allow_slash` admits the slash of a partial name (§8).
pub(crate) fn is_valid_unquoted_key(name: &str, allow_slash: bool) -> bool {
    let mut characters = name.chars();
    let Some(initial) = characters.next() else {
        return false;
    };
    is_key_initial(initial) && characters.all(|c| is_key_character(c) || allow_slash && c == '/')
}
