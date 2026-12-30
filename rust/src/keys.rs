//! §3. Keys, separators and quoted text.

use crate::chars::{
    char_at, comment_start, index_of, is_white, look_ahead, next_code_point, padding, trim_end, trim_padding,
    CommentScan,
};
use crate::errors::{check_padding, quote_preview, quote_text, recover, Extra, LimaDiagnosticCode, LimaError};
use crate::key_grammar::{is_key_character, is_key_initial, is_valid_unquoted_key};
use crate::limits::{limit, too_long, KEY_LENGTH};
use crate::reader::Reader;
use crate::scalars::{key_requires_quotes, typed_prefix};
use crate::value::{Entries, Text};

pub(crate) fn quote(c: Option<u8>) -> bool {
    matches!(c, Some(b'"' | b'\''))
}

/// §3.1. Return the closing character, or end for an unclosed region.
pub(crate) fn quote_end(text: &str, start: usize, end: usize) -> usize {
    closing_quote(text, start, end, text.as_bytes()[start])
}

/// The closing character of the region whose text starts after `start`, where its opening delimiter stands. A later
/// line of a quoted value (§5.5) has none and names the delimiter.
pub(crate) fn closing_quote(text: &str, start: usize, end: usize, delimiter: u8) -> usize {
    let bytes = text.as_bytes();
    let mut next = index_of(text, delimiter, start + 1);
    while let Some(mut i) = next.filter(|&i| i < end) {
        if delimiter == b'\'' {
            if i + 1 == end || bytes.get(i + 1) != Some(&b'\'') {
                return i;
            }
            i += 1; // paired apostrophes
        } else {
            let mut backslashes = 0;
            while i - backslashes > start && bytes[i - backslashes - 1] == b'\\' {
                backslashes += 1;
            }
            if backslashes % 2 == 0 {
                return i;
            }
        }
        next = index_of(text, delimiter, i + 1);
    }
    end
}

fn simple_escape(kind: char) -> Option<char> {
    Some(match kind {
        '"' | '\\' | '/' => kind,
        'n' => '\n',
        'r' => '\r',
        't' => '\t',
        'b' => '\u{8}',
        'f' => '\u{c}',
        _ => return None,
    })
}

/// The text of the quoted region from the quote at `start` to its closing quote at `close`.
pub(crate) fn decode(
    text: &str,
    start: usize,
    close: usize,
    ctx: &mut Reader<'_>,
    line: usize,
) -> Result<String, LimaError> {
    decode_region(text, start, close, text.as_bytes()[start], ctx, line, |_, _, _| {})
}

/// The text of a region in the quotes of `delimiter`: what stands after `start` and before `close`.
pub(crate) fn decode_region<'a>(
    text: &'a str,
    start: usize,
    close: usize,
    delimiter: u8,
    ctx: &mut Reader<'_>,
    line: usize,
    mut source: impl FnMut(&'a str, usize, usize),
) -> Result<String, LimaError> {
    let body = &text[start + 1..close];
    let marker = if delimiter == b'\'' { delimiter } else { b'\\' };
    let mut out = String::with_capacity(body.len());
    let mut copied = 0;
    loop {
        let escape = index_of(body, marker, copied).unwrap_or(body.len());
        let run = &body[copied..escape];
        source(run, start + 1 + copied, out.len());
        out.push_str(run);
        if escape == body.len() {
            break;
        }
        if delimiter == b'\'' {
            out.push('\'');
            copied = escape + 2;
            continue;
        }
        let kind = char_at(body, escape + 1);
        copied = escape + 1 + kind.map_or(0, char::len_utf8);
        if let Some(simple) = kind.and_then(simple_escape) {
            out.push(simple);
            continue;
        }
        let count = match kind {
            Some('x') => 2,
            Some('u') => 4,
            Some('U') => 8,
            _ => 0,
        };
        let mut n: u32 = 0;
        let mut digits = 0;
        while digits < count {
            let Some(digit) = char_at(body, copied).and_then(|c| c.to_digit(16)) else {
                break;
            };
            n = n * 16 + digit;
            copied += 1;
            digits += 1;
        }
        // No surrogate is a character, so its escape has no scalar value.
        match char::from_u32(n).filter(|_| count != 0 && digits == count) {
            Some(scalar) => out.push(scalar),
            None => {
                let spelling = &body[escape..copied];
                let surrogate = digits == count && (0xd800..=0xdfff).contains(&n);
                let hint = if kind == Some('0') {
                    Some("Write \\u0000 for U+0000")
                } else if surrogate {
                    Some("Write the scalar literally or with one eight-digit \\U escape")
                } else {
                    None
                };
                let detail = format!("invalid escape: {}", quote_text(spelling));
                recover(ctx, LimaDiagnosticCode::InvalidEscape, line, &detail, Extra { key: None, hint })?;
                out.push_str(spelling);
            }
        }
    }
    Ok(out)
}

pub(crate) fn separator(text: &str, i: usize) -> bool {
    look_ahead(text, i) == Some(b':') && padding(text, i + 1)
}

/// A leading question mark is the YAML explicit-key indicator only at a boundary.
pub(crate) fn explicit_key(
    text: &str,
    start: usize,
    end: usize,
    ctx: &mut Reader<'_>,
    line: usize,
) -> Result<bool, LimaError> {
    if look_ahead(text, start) != Some(b'?') || start + 1 != end && !padding(text, start + 1) {
        return Ok(false);
    }
    let hint = Extra::hint("Use an ordinary mapping entry, or quote the text");
    recover(ctx, LimaDiagnosticCode::UnsupportedYaml, line, "explicit YAML key", hint)?;
    Ok(true)
}

/// YAML 1.2.2 §5.3. No plain scalar starts with one of these, apart from the three that `is_plain_key` admits.
const YAML_INDICATORS: &[u8] = b"-?:,[]{}#&*!|>'\"%@`";

/// §3 step 4.3. Whether YAML prints every character of `text` and no YAML reader takes one for a line break: none is
/// a C0 control, the tab among them, U+007F, a C1 control, U+2028, U+2029, U+FFFE or U+FFFF.
fn is_printable(text: &str) -> bool {
    !text
        .chars()
        .any(|c| matches!(c, '\0'..='\x1f' | '\x7f'..='\u{9f}' | '\u{2028}' | '\u{2029}' | '\u{fffe}' | '\u{ffff}'))
}

/// YAML 1.2.2 §7.4.2. The colon of an implicit key stands at most this many characters beyond the start of the key.
const YAML_IMPLICIT_KEY: usize = 1024;

/// §3 step 4.7. Whether a YAML reader takes a key of this extent: the key with the padding before its colon.
fn fits_implicit_key(extent: &str) -> bool {
    !too_long(extent, YAML_IMPLICIT_KEY)
}

/// §3 step 4.5. Whether the candidate starts as a number or a date does: with a digit or a point, after any signs,
/// underscores and commas.
fn starts_like_number(candidate: &str) -> bool {
    let first = candidate.bytes().find(|byte| !matches!(byte, b'+' | b'-' | b'_' | b','));
    matches!(first, Some(b'0'..=b'9' | b'.'))
}

/// §3 step 4. Whether the candidate from `start` to `end` of the line `text` is a plain key candidate: no name, but
/// a plain scalar on one line for YAML (YAML 1.2.2 §7.3.3) as a block key or, with `flow`, as a flow key, which
/// starts as no number and no date does (step 4.5). A hash after a space and a colon before one end the separator
/// search (§3 step 1), so neither stands in a candidate.
fn is_plain_key(text: &str, start: usize, end: usize, flow: bool) -> bool {
    let candidate = &text[start..end];
    let Some(&first) = candidate.as_bytes().first() else {
        return false;
    };
    // A dash starts a plain scalar before a character that is no white space, as do the other two in a block.
    if first == b'-' || !flow && (first == b'?' || first == b':') {
        if padding(text, start + 1) {
            return false;
        }
    } else if YAML_INDICATORS.contains(&first) {
        return false;
    }
    // The YAML 1.1 readers end a plain scalar at a question mark in a flow collection.
    if flow && candidate.bytes().skip(1).any(|byte| b"?,[]{}".contains(&byte)) {
        return false;
    }
    // §3 step 4.6. A YAML reader takes three dashes at the start of a line for a document marker, whatever follows.
    if start == 0 && text.starts_with("---") {
        return false;
    }
    // §3 step 4.5. Not the merge key, and no start of a number or a date.
    candidate != "<<" && !starts_like_number(candidate)
}

/// Why an unquoted key requires quotes (§3 step 3): it is a typed scalar, or a plain key candidate.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum NeedsQuotes {
    No,
    Typed,
    Plain,
}

#[derive(Clone, Debug)]
pub(crate) struct Key<'a> {
    pub start: usize,
    pub end: usize,
    pub colon: usize,
    pub padding_start: usize,
    pub needs_quotes: NeedsQuotes,
    pub valid: bool,
    pub spelling: &'a str,
    /// In a recognised block key, the offsets of wide whitespace before a hash that the separator search passed
    /// over.
    pub wide_before_hash: Vec<usize>,
}

/// The key candidate before the colon, in a flow collection or in a block.
pub(crate) fn key_at(text: &str, start: usize, colon: usize, raw_start: usize, flow: bool) -> Key<'_> {
    // Recognition sets aside whitespace other than padding at either edge. The spelling keeps it (§1).
    let end = trim_end(text, start, colon);
    let quoted = quote(look_ahead(text, start));
    let last = trim_padding(text, raw_start, colon);
    let candidate = &text[start..end];
    let typed = typed_prefix(candidate) && key_requires_quotes(candidate);
    let name = is_valid_unquoted_key(candidate);
    // A YAML reader refuses a tab in the padding on either side of a plain key, a character that YAML does not print
    // also in the whitespace that the spelling keeps, and a key whose colon stands too far beyond its start.
    let mut before = raw_start;
    while before > 0 && padding(text, before - 1) {
        before -= 1;
    }
    let plain = !quoted
        && !typed
        && !name
        && is_plain_key(text, start, end, flow)
        && is_printable(&text[before..colon])
        && fits_implicit_key(&text[raw_start..colon]);
    let has_wide_edge = raw_start < start || end < last;
    // A delimited key ends at its closing quote: whitespace after it is text that the quote does not cover.
    let valid = if quoted {
        quote_end(text, start, end) + 1 == end && (start > raw_start || end == last)
    } else {
        typed || plain || name || (start == end && raw_start < start)
    };
    // A key with wide whitespace at an edge has the diagnostic of that edge, and is text with it.
    let needs_quotes = match (has_wide_edge, typed, plain) {
        (false, true, _) => NeedsQuotes::Typed,
        (false, false, true) => NeedsQuotes::Plain,
        _ => NeedsQuotes::No,
    };
    Key {
        start: raw_start,
        end: last,
        colon,
        valid,
        padding_start: end,
        spelling: if has_wide_edge { &text[raw_start..last] } else { candidate },
        needs_quotes,
        wide_before_hash: Vec::new(),
    }
}

/// §3 step 1. The separator search stops at the comment boundary of the line's slice (§4.1 step 3), which starts at
/// `raw_start`, before any whitespace the key candidate sets aside. Counting top-level entries precedes every local
/// diagnostic (§2 step 4), so the search records the wide whitespace it meets before a hash in a recognised key,
/// and `check_key` reports it. A skipped line needs no such check, and an item kept as text is scanned as a value.
pub(crate) fn block_key(text: &str, start: usize, raw_start: usize) -> Option<Key<'_>> {
    let mut scan = CommentScan::new(raw_start);
    let mut from = start;
    if quote(look_ahead(text, raw_start)) {
        let close = quote_end(text, start, text.len());
        if close == text.len() {
            return None;
        }
        from = close + 1;
    }
    let end = comment_start(text, &mut scan, from);
    let mut next = index_of(text, b':', from);
    while let Some(i) = next.filter(|&i| i < end) {
        if i + 1 == text.len() || separator(text, i) {
            let mut key = key_at(text, start, i, raw_start, false);
            // A hash after the separator belongs to the value, whose own scan reports it.
            if key.valid {
                key.wide_before_hash = scan.wide.into_iter().filter(|&offset| offset < i).collect();
            }
            return Some(key);
        }
        next = index_of(text, b':', i + 1);
    }
    None
}

/// §3 step 2. Diagnose the key's comment scan and its edge before applying invalid-key recovery.
pub(crate) fn check_key(text: &str, key: &Key<'_>, ctx: &mut Reader<'_>, line: usize) -> Result<bool, LimaError> {
    for &offset in &key.wide_before_hash {
        check_padding(&text[offset..next_code_point(text, offset)], ctx, line)?;
    }
    check_padding(&text[key.padding_start..key.colon], ctx, line)?;
    Ok(key.valid)
}

/// §10.1. The nested form of a dotted candidate whose components strict mode reads as keys.
fn nested_form(candidate: &str) -> Option<String> {
    let parts: Vec<&str> = candidate.split('.').collect();
    let is_key = |part: &&str| is_valid_unquoted_key(part) && !key_requires_quotes(part) && !too_long(part, KEY_LENGTH);
    if parts.len() < 2 || !parts.iter().all(is_key) {
        return None;
    }
    let outer = quote_preview(&format!("{}:", parts[0]));
    let inner = quote_preview(&format!("{}:", parts[1]));
    Some(format!("{outer} with {inner} indented below it"))
}

/// §10.1. The first key of an object item says so: YAML reads a mapping there, where the author of a sentence with
/// a colon meant a string.
fn plain_key_hint(spelling: &str, first_of_item: bool) -> String {
    if first_of_item {
        return "Quote the key for a mapping, or quote the whole item for a string".to_owned();
    }
    match nested_form(spelling) {
        Some(nested) => format!("Quote the key to keep its spelling, or write {nested}"),
        None => "Quote the key to keep its spelling".to_owned(),
    }
}

/// §3 step 3. Called only after ownership, kind and lexical validity are established.
pub(crate) fn member_name<'a>(
    text: &'a str,
    key: &Key<'a>,
    parent: &Entries<'a>,
    ctx: &mut Reader<'_>,
    line: usize,
    first_of_item: bool,
) -> Result<Text<'a>, LimaError> {
    let spelling = quote_preview(key.spelling);
    let (detail, hint) = match key.needs_quotes {
        NeedsQuotes::No => (None, String::new()),
        NeedsQuotes::Typed => {
            (Some(format!("typed YAML key: {spelling}")), "Quote the key to keep its spelling".into())
        }
        NeedsQuotes::Plain => {
            let place = if first_of_item { " in sequence item" } else { "" };
            (Some(format!("plain YAML key{place}: {spelling}")), plain_key_hint(key.spelling, first_of_item))
        }
    };
    if let Some(detail) = detail {
        recover(ctx, LimaDiagnosticCode::UnsupportedYaml, line, &detail, Extra::hint(&hint))?;
    }
    let name = if quote(look_ahead(text, key.start)) {
        Text::from(decode(text, key.start, key.end - 1, ctx, line)?)
    } else {
        Text::Source(key.spelling)
    };
    if too_long(&name, KEY_LENGTH) {
        return Err(limit("key length", KEY_LENGTH, line, Some(key.spelling)));
    }
    if parent.contains(&name) {
        let detail = format!("duplicate key: {}", quote_text(&name));
        recover(ctx, LimaDiagnosticCode::DuplicateKey, line, &detail, Extra { key: Some(&name), hint: None })?;
    }
    Ok(name)
}

/// §10.1. Use only the already delimited candidate for diagnostic hints.
pub(crate) fn key_hint(candidate: &str, has_separator: bool) -> Option<String> {
    if let Some(first) = candidate.chars().next().filter(|&c| is_white(c)) {
        return Some(format!("U+{:04X} before key. Use spaces for indentation", u32::from(first)));
    }
    let candidate = candidate.trim_end_matches(is_white);
    if candidate.starts_with('%') {
        return Some("Remove the YAML directive and strip surrounding front matter delimiters".to_owned());
    }
    if candidate == "---" || candidate == "..." {
        return Some("YAML document marker. Strip surrounding front matter delimiters".to_owned());
    }
    if let Some(wide) = candidate.find('：').filter(|&wide| wide > 0) {
        if is_valid_unquoted_key(&candidate[..wide]) {
            return Some("Use U+003A followed by a space, tab or line end".to_owned());
        }
    }
    if !has_separator {
        return None;
    }
    if candidate == "<<" {
        return Some("YAML merge keys are unsupported".to_owned());
    }
    if let Some(nested) = nested_form(candidate) {
        return Some(format!("Write {nested}"));
    }
    if candidate.chars().any(is_white) {
        return Some("Quote a key containing whitespace".to_owned());
    }
    let first = look_ahead(candidate, 0);
    if quote(first) || matches!(first, Some(b'[' | b'{')) {
        return None;
    }
    if let Some(c) = candidate.chars().find(|&c| !is_key_character(c)) {
        return Some(format!("Quote a key containing {}", quote_text(c.encode_utf8(&mut [0; 4]))));
    }
    let initial = candidate.chars().next().filter(|&c| !is_key_initial(c))?;
    Some(format!("Quote a key starting with {}", quote_text(initial.encode_utf8(&mut [0; 4]))))
}
