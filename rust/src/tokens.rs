//! §9.1. Reference tokens in a plain or block scalar.

use crate::chars::{char_at, index_of, look_ahead};
use crate::key_grammar::{is_key_character, is_key_initial};

/// Where a token stands in the document, and its spelling: all a diagnostic says of it. `physical` is the byte
/// offset of the `$` in its physical line. Only a selected diagnostic needs it converted to a column.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Site<'a> {
    pub line: usize,
    pub physical: usize,
    pub token: &'a str,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum TokenKind {
    Document,
    Partial,
    Escape,
    Invalid,
}

/// `start` and `end` are the token's byte offsets in the produced string.
#[derive(Clone, Debug)]
pub(crate) struct Token<'a> {
    pub site: Site<'a>,
    pub start: usize,
    pub end: usize,
    pub kind: TokenKind,
    pub path: Vec<&'a str>,
}

impl Token<'_> {
    /// A reference that names a value, in either namespace.
    pub fn is_reference(&self) -> bool {
        matches!(self.kind, TokenKind::Document | TokenKind::Partial)
    }
}

/// The tokens of `text`, which starts at byte `physical` of line `line` and at byte `offset` of the produced string.
pub(crate) fn scan_tokens<'a>(
    text: &'a str,
    line: usize,
    physical: usize,
    offset: usize,
) -> Vec<Token<'a>> {
    let mut tokens = Vec::new();
    let mut next = index_of(text, b'$', 0);
    while let Some(i) = next {
        let opener = look_ahead(text, i + 1);
        let partial = opener == Some(b'(');
        if opener != Some(b'$') && !partial && opener != Some(b'{') {
            next = index_of(text, b'$', i + 1);
            continue;
        }
        let mut j = i + 2;
        let mut path = Vec::new();
        let mut kind = if opener == Some(b'$') {
            TokenKind::Escape
        } else {
            TokenKind::Invalid
        };
        let mut end = j;
        while kind != TokenKind::Escape {
            let Some(initial) = char_at(text, j).filter(|&c| is_key_initial(c)) else {
                break;
            };
            let start = j;
            j += initial.len_utf8();
            while let Some(c) = char_at(text, j) {
                if !(is_key_character(c) || partial && path.is_empty() && c == '/') {
                    break;
                }
                j += c.len_utf8();
            }
            path.push(&text[start..j]);
            let delimiter = look_ahead(text, j);
            if delimiter != Some(b'.') {
                if delimiter == Some(if partial { b')' } else { b'}' }) {
                    kind = if partial {
                        TokenKind::Partial
                    } else {
                        TokenKind::Document
                    };
                    end = j + 1;
                }
                break;
            }
            j += 1;
        }
        let site = Site {
            line,
            physical: physical + i,
            token: &text[i..end],
        };
        tokens.push(Token {
            site,
            start: offset + i,
            end: offset + end,
            kind,
            path,
        });
        next = index_of(text, b'$', end);
    }
    tokens
}
