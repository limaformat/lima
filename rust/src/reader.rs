//! The state of one call, and the plain scalar every unconverted spelling becomes.

use crate::document::Line;
use crate::errors::{Diagnostic, LimaError};
use crate::keys::decode_region;
use crate::limits::{limit, too_long, STRING_LENGTH};
use crate::tokens::{scan_tokens, Token};
use crate::value::{Kind, NodeRef, Nodes, Text};

/// The state of one call. Its lifetime is the warning callback's. The nodes borrow their text from the document
/// and the partials and carry that lifetime themselves.
pub(crate) struct Reader<'a> {
    pub strict: bool,
    pub on_warning: Option<Box<dyn FnMut(Diagnostic) + 'a>>,
    pub nodes: Nodes,
    pub references: bool,
}

impl Reader<'_> {
    /// §2. A missing callback discards the warning.
    pub fn warn(&mut self, diagnostic: Diagnostic) {
        if let Some(on_warning) = &mut self.on_warning {
            on_warning(diagnostic);
        }
    }
}

/// Scan the uninterrupted source runs between escapes on a physical line of quoted text.
pub(crate) fn quoted_text<'a>(
    ctx: &mut Reader<'_>,
    line: &Line<'a>,
    before: usize,
    end: usize,
    delimiter: u8,
    tokens: &mut Vec<Token<'a>>,
    offset: usize,
) -> Result<String, LimaError> {
    let references = ctx.references;
    decode_region(line.text, before, end, delimiter, ctx, line.number, |run, physical, decoded| {
        if references {
            tokens.extend(scan_tokens(run, line.number, physical, offset + decoded));
        }
    })
}

/// Every plain spelling, including a recovery, retains precisely this slice.
pub(crate) fn plain<'a>(
    ctx: &mut Reader<'_>,
    line: &Line<'a>,
    start: usize,
    end: usize,
) -> Result<NodeRef<'a>, LimaError> {
    let value = &line.text[start..end];
    if too_long(value, STRING_LENGTH) {
        return Err(limit("string length", STRING_LENGTH, line.number, Some(value)));
    }
    let tokens =
        if ctx.references && value.contains('$') { scan_tokens(value, line.number, start, 0) } else { Vec::new() };
    Ok(ctx.nodes.node(Kind::String { value: Text::Source(value), tokens, quoted: false }))
}
