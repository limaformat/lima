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

#[derive(Clone, Debug)]
pub(crate) struct Key<'a> {
    pub start: usize,
    pub end: usize,
    pub colon: usize,
    pub padding_start: usize,
    pub typed: bool,
    pub valid: bool,
    pub spelling: &'a str,
    /// In a recognised block key, the offsets of wide whitespace before a hash that the separator search passed
    /// over.
    pub wide_before_hash: Vec<usize>,
}

pub(crate) fn key_at(text: &str, start: usize, colon: usize, raw_start: usize) -> Key<'_> {
    // Recognition sets aside whitespace other than padding at either edge. The spelling keeps it (§1).
    let end = trim_end(text, start, colon);
    let quoted = quote(look_ahead(text, start));
    let last = trim_padding(text, raw_start, colon);
    let candidate = &text[start..end];
    let typed = typed_prefix(candidate) && key_requires_quotes(candidate);
    let has_wide_edge = raw_start < start || end < last;
    // A delimited key ends at its closing quote: whitespace after it is text that the quote does not cover.
    let valid = if quoted {
        quote_end(text, start, end) + 1 == end && (start > raw_start || end == last)
    } else {
        typed || is_valid_unquoted_key(candidate) || (start == end && raw_start < start)
    };
    Key {
        start: raw_start,
        end: last,
        colon,
        valid,
        padding_start: end,
        spelling: if has_wide_edge { &text[raw_start..last] } else { candidate },
        typed: typed && !has_wide_edge,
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
            let mut key = key_at(text, start, i, raw_start);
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

/// §3 step 3. Called only after ownership, kind and lexical validity are established.
pub(crate) fn member_name<'a>(
    text: &'a str,
    key: &Key<'a>,
    parent: &Entries<'a>,
    ctx: &mut Reader<'_>,
    line: usize,
) -> Result<Text<'a>, LimaError> {
    if key.typed {
        let detail = format!("typed YAML key: {}", quote_preview(key.spelling));
        let hint = Extra::hint("Quote the key to keep its spelling");
        recover(ctx, LimaDiagnosticCode::UnsupportedYaml, line, &detail, hint)?;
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
    let parts: Vec<&str> = candidate.split('.').collect();
    if parts.len() > 1 && parts.iter().all(|part| is_valid_unquoted_key(part)) {
        let outer = quote_preview(&format!("{}:", parts[0]));
        let inner = quote_preview(&format!("{}:", parts[1]));
        return Some(format!("Write {outer} with {inner} indented below it"));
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
