//! §2 steps 3–4. The text of a document, its physical lines and the count of its top-level entries.

use crate::chars::{look_ahead, skip_padding, skip_space};
use crate::errors::{line_message, Diagnostic, LimaDiagnosticCode, LimaError};
use crate::keys::{block_key, Key};
use crate::limits::{limit, DOCUMENT_BYTES, TOP_ENTRIES};

pub(crate) struct Line<'a> {
    pub number: usize,
    pub text: &'a str,
    pub indent: usize,
    pub content_start: usize,
    pub top_key: Option<Key<'a>>,
}

/// The end of the physical line break at `offset`, if one starts there: CRLF, CR or LF.
fn line_break_end(bytes: &[u8], offset: usize) -> Option<usize> {
    match bytes.get(offset) {
        Some(b'\r') if bytes.get(offset + 1) == Some(&b'\n') => Some(offset + 2),
        Some(b'\r' | b'\n') => Some(offset + 1),
        _ => None,
    }
}

/// §2 step 3. The document as text. Bytes that are not UTF-8 have no character: the first one is reported at its
/// physical line, before the length of the document is looked at.
pub(crate) fn document_text(input: &[u8]) -> Result<&str, LimaError> {
    std::str::from_utf8(input).map_err(|error| {
        let offset = error.valid_up_to();
        let mut line = 1;
        let mut i = 0;
        while i < offset {
            match line_break_end(input, i) {
                Some(end) => {
                    line += 1;
                    i = end;
                }
                None => i += 1,
            }
        }
        let detail = format!("ill-formed UTF-8: byte 0x{:02X}", input[offset]);
        Diagnostic::at_line(
            LimaDiagnosticCode::InvalidDocument,
            line,
            line_message(line, &detail, None),
        )
        .into()
    })
}

pub(crate) fn document_lines(input: &str) -> Result<Vec<Line<'_>>, LimaError> {
    if input.len() > DOCUMENT_BYTES {
        return Err(limit("document bytes", DOCUMENT_BYTES, 1, None));
    }
    let mut lines = Vec::new();
    let mut count = 0;
    let mut start = 0;
    loop {
        // Structural readers trim their slices. Literal bodies need the physical text.
        let mut end = start;
        let mut next = None;
        while end < input.len() {
            next = line_break_end(input.as_bytes(), end);
            if next.is_some() {
                break;
            }
            end += 1;
        }
        let text = &input[start..end];
        let mut indent = 0;
        while look_ahead(text, indent) == Some(b' ') {
            indent += 1;
        }
        let content_start = skip_padding(text, indent, text.len());
        // §2 step 4. Speed only: reuse the lexical key in the block reader.
        let top_key = if content_start == 0 {
            block_key(text, skip_space(text, 0, text.len()), 0)
        } else {
            None
        };
        if top_key.as_ref().is_some_and(|key| key.valid) {
            count += 1;
            if count > TOP_ENTRIES {
                return Err(limit("top-level entries", TOP_ENTRIES, 1, None));
            }
        }
        lines.push(Line {
            top_key,
            text,
            number: lines.len() + 1,
            indent,
            content_start,
        });
        match next {
            Some(after) => start = after,
            None => return Ok(lines),
        }
    }
}
