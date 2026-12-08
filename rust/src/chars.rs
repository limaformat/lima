//! §1. Whitespace, padding and the comment boundary.
//!
//! Scanners keep byte offsets at character boundaries, so retained text is a slice of the source. An ASCII
//! delimiter occupies one byte, and no byte of a longer character equals one.

/// The byte at an offset. `None` marks the end of the line.
pub(crate) fn look_ahead(text: &str, offset: usize) -> Option<u8> {
    text.as_bytes().get(offset).copied()
}

pub(crate) fn char_at(text: &str, offset: usize) -> Option<char> {
    text[offset..].chars().next()
}

fn char_before(text: &str, offset: usize) -> Option<char> {
    text[..offset].chars().next_back()
}

/// The offset after the character at `offset`.
pub(crate) fn next_code_point(text: &str, offset: usize) -> usize {
    offset + char_at(text, offset).map_or(1, char::len_utf8)
}

/// The §1 whitespace set.
pub(crate) fn is_white(c: char) -> bool {
    matches!(
        c,
        '\u{9}'..='\u{d}'
            | ' '
            | '\u{a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

pub(crate) fn white(text: &str, offset: usize) -> bool {
    offset < text.len() && char_at(text, offset).is_some_and(is_white)
}

pub(crate) fn skip_space(text: &str, mut start: usize, end: usize) -> usize {
    while start < end {
        match char_at(text, start) {
            Some(c) if is_white(c) => start += c.len_utf8(),
            _ => break,
        }
    }
    start
}

pub(crate) fn trim_end(text: &str, start: usize, mut end: usize) -> usize {
    while end > start {
        match char_before(text, end) {
            Some(c) if is_white(c) => end -= c.len_utf8(),
            _ => break,
        }
    }
    end
}

/// The text without the whitespace at its edges.
pub(crate) fn trim(text: &str) -> &str {
    text.trim_matches(is_white)
}

pub(crate) fn padding(text: &str, offset: usize) -> bool {
    matches!(look_ahead(text, offset), Some(b' ' | b'\t'))
}

pub(crate) fn skip_padding(text: &str, mut start: usize, end: usize) -> usize {
    while start < end && padding(text, start) {
        start += 1;
    }
    start
}

pub(crate) fn trim_padding(text: &str, start: usize, mut end: usize) -> usize {
    while end > start && padding(text, end - 1) {
        end -= 1;
    }
    end
}

/// The offset of a byte at or after `from`, as JavaScript's `indexOf` finds it.
pub(crate) fn index_of(text: &str, byte: u8, from: usize) -> Option<usize> {
    let rest = text.as_bytes().get(from..)?;
    rest.iter().position(|&b| b == byte).map(|i| from + i)
}

/// §4.1 step 3. The comment boundary of one slice, found from left to right: a hash outside quoted regions starts a
/// comment at the start of the slice or after padding. Other whitespace before a hash is text (§1). The scan
/// collects the offset of each such character in `wide`, and its caller reports them.
pub(crate) struct CommentScan {
    pub start: usize,
    pub wide: Vec<usize>,
}

impl CommentScan {
    pub fn new(start: usize) -> Self {
        Self {
            start,
            wide: Vec::new(),
        }
    }
}

pub(crate) fn starts_comment(text: &str, scan: &mut CommentScan, i: usize) -> bool {
    if i == scan.start || i > 0 && padding(text, i - 1) {
        return true;
    }
    if let Some(c) = char_before(text, i).filter(|&c| is_white(c)) {
        scan.wide.push(i - c.len_utf8());
    }
    false
}

/// The first comment at or after `from`, or the line end.
pub(crate) fn comment_start(text: &str, scan: &mut CommentScan, from: usize) -> usize {
    let mut next = index_of(text, b'#', from);
    while let Some(i) = next {
        if starts_comment(text, scan, i) {
            return i;
        }
        next = index_of(text, b'#', i + 1);
    }
    text.len()
}
