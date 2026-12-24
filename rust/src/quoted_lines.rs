//! §5.5. A quoted value over several lines, which non-strict mode reads as YAML does.

use crate::block_scalar::Cursor;
use crate::chars::{look_ahead, skip_padding, trim, trim_padding};
use crate::document::Line;
use crate::errors::{quote_preview, recover, Extra, LimaDiagnosticCode, LimaError};
use crate::keys::{closing_quote, quote};
use crate::limits::{limit, too_long, STRING_LENGTH};
use crate::reader::{quoted_text, Reader};
use crate::value::{Kind, NodeRef};

/// On recovery, a quoted value of a block entry or item that its line leaves open is the scalar YAML 1.2.2 reads
/// over the following lines. Its extent and its folding are YAML's (§7.3.1, §7.3.2 and §6.5), and §3.1 finds the
/// closing quote and decodes the text of each line. The quote stands at the offset `start` of the line `opening`,
/// in a collection whose members stand at the offset `p`, and the cursor is at the line after it. Returns none
/// where no such value begins or YAML rejects the scalar: nothing is consumed or reported then, and the caller
/// reads the line alone.
pub(crate) fn quoted_lines<'a>(
    cursor: &mut Cursor<'a, '_>,
    p: usize,
    opening: &Line<'a>,
    start: usize,
    ctx: &mut Reader<'_>,
) -> Result<Option<NodeRef<'a>>, LimaError> {
    let Some(delimiter) = look_ahead(opening.text, start).filter(|&c| !ctx.strict && quote(Some(c))) else {
        return Ok(None);
    };
    let mut close = closing_quote(opening.text, start, opening.text.len(), delimiter);
    if close < opening.text.len() {
        return Ok(None);
    }
    let lines = cursor.lines;
    // The source of each line's text, which starts after the offset before, and what joins it to the text so far.
    let mut pieces: Vec<(&Line<'a>, usize, usize, String)> = Vec::new();
    let mut line = opening;
    let mut next = cursor.line_index;
    let mut before = start;
    let mut separator = String::new();
    while close == line.text.len() {
        let text = line.text;
        // YAML §6.5 drops the padding before a line break. A backslash in double quotes takes the character after it
        // (§3.1): padding it takes stays, and a line break it takes is no content (YAML §7.3.1).
        let mut end = trim_padding(text, before + 1, text.len());
        let mut backslashes = 0;
        while delimiter == b'"' && end - backslashes > before + 1 && text.as_bytes()[end - backslashes - 1] == b'\\' {
            backslashes += 1;
        }
        let escaped_break = backslashes % 2 == 1 && end == text.len();
        if escaped_break {
            end -= 1;
        } else if backslashes % 2 == 1 {
            end += 1;
        }
        // A later line has a character of text before its next break (YAML production 115). One that holds only the
        // backslash of an escaped break has none.
        if line.number > opening.number && end == before + 1 {
            return Ok(None);
        }
        pieces.push((line, before, end, separator));
        // An empty line is a line break of the value. YAML's has the spaces of a text line, or nothing but spaces.
        let mut empty_lines = 0;
        while let Some(empty) = lines.get(next).filter(|line| line.content_start == line.text.len()) {
            if empty.indent <= p && empty.indent < empty.text.len() {
                return Ok(None);
            }
            next += 1;
            empty_lines += 1;
        }
        // The input ends inside the quotes, or a line of text has no more leading spaces than the collection's
        // members.
        let Some(following) = lines.get(next).filter(|line| line.indent > p) else {
            return Ok(None);
        };
        line = following;
        next += 1;
        before = line.content_start - 1;
        separator = match (empty_lines, escaped_break) {
            (0, true) => String::new(),
            (0, false) => " ".to_owned(),
            _ => "\n".repeat(empty_lines),
        };
        close = closing_quote(line.text, before, line.text.len(), delimiter);
    }
    // After the closing quote its line holds padding and a comment at most (§4.1 step 3).
    let after = skip_padding(line.text, close + 1, line.text.len());
    if after < line.text.len() && (look_ahead(line.text, after) != Some(b'#') || after == close + 1) {
        return Ok(None);
    }
    pieces.push((line, before, close, separator));
    let detail = format!("quoted value over several lines: {}", quote_preview(trim(&opening.text[start..])));
    let hint = Extra::hint(
        "Use a literal block where the value fits, or write one line with \\n for line breaks in double quotes",
    );
    recover(ctx, LimaDiagnosticCode::InvalidQuote, opening.number, &detail, hint)?;
    let mut tokens = Vec::new();
    let mut value = String::new();
    for (line, before, end, separator) in pieces {
        value.push_str(&separator);
        value.push_str(&quoted_text(ctx, line, before, end, delimiter, &mut tokens, value.len())?);
    }
    if too_long(&value, STRING_LENGTH) {
        return Err(limit("string length", STRING_LENGTH, opening.number, Some(&opening.text[start..])));
    }
    cursor.line_index = next;
    Ok(Some(ctx.nodes.node(Kind::String { value: value.into(), tokens, quoted: true })))
}
