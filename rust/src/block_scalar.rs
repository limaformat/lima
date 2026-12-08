//! §5.3. Block scalars: Lima's literal body and YAML's folded one.

use crate::chars::{look_ahead, padding, skip_padding, trim};
use crate::document::Line;
use crate::errors::{quote_preview, recover, Extra, LimaDiagnosticCode, LimaError};
use crate::limits::{code_point_count, limit, STRING_LENGTH};
use crate::reader::Reader;
use crate::scalars::BLOCK_SCALAR_HINT;
use crate::tokens::{scan_tokens, Token};
use crate::value::{Kind, NodeRef};

pub(crate) struct Cursor<'a, 'r> {
    pub lines: &'r [Line<'a>],
    pub line_index: usize,
}

/// The margin of a body no line reaches: every line is shallower than it.
const NO_MARGIN: usize = usize::MAX;

/// The value of a block scalar while its lines are joined. Each retained line keeps its physical line and offset
/// for its tokens (§9.1). A separator, the space or the line breaks that joining supplies, is outside every scanned
/// span.
struct Joining<'a, 'h> {
    header: &'h Line<'a>,
    references: bool,
    value: String,
    tokens: Vec<Token<'a>>,
    size: usize,
}

impl<'a, 'h> Joining<'a, 'h> {
    fn new(ctx: &Reader<'_>, header: &'h Line<'a>) -> Self {
        Self {
            header,
            references: ctx.references,
            value: String::new(),
            tokens: Vec::new(),
            size: 0,
        }
    }

    /// Whether a line has been added. No added line is empty.
    fn started(&self) -> bool {
        !self.value.is_empty()
    }

    /// §7. The string is over the bound as soon as it would be if this line were its last, with the final break it
    /// would then have. A separator is ASCII, so its bytes are its code points.
    fn add(
        &mut self,
        separator: &str,
        text: &'a str,
        line: &Line<'a>,
        physical: usize,
        final_break: &str,
    ) -> Result<(), LimaError> {
        self.size += separator.len() + code_point_count(text);
        if self.size + final_break.len() > STRING_LENGTH {
            let header = trim(self.header.text);
            return Err(limit(
                "block scalar length",
                STRING_LENGTH,
                self.header.number,
                Some(header),
            ));
        }
        if self.references {
            self.tokens.extend(scan_tokens(
                text,
                line.number,
                physical,
                self.value.len() + separator.len(),
            ));
        }
        self.value.push_str(separator);
        self.value.push_str(text);
        Ok(())
    }

    fn scalar(mut self, final_break: &str, ctx: &mut Reader<'_>) -> NodeRef<'a> {
        if self.started() {
            self.value.push_str(final_break);
        }
        ctx.nodes.node(Kind::String {
            value: self.value.into(),
            tokens: self.tokens,
        })
    }
}

fn only_padding(text: &str) -> bool {
    skip_padding(text, 0, text.len()) == text.len()
}

/// The indentation of the body's first text line, the margin, if it is deeper than the key's offset `k`.
fn margin_of(first_text: Option<&Line<'_>>, k: usize) -> usize {
    first_text
        .map(|line| line.indent)
        .filter(|&indent| indent > k)
        .unwrap_or(NO_MARGIN)
}

/// §5.3 steps 1–4. The body of a literal header is Lima's own.
pub(crate) fn literal_scalar<'a>(
    cursor: &mut Cursor<'a, '_>,
    k: usize,
    header: &Line<'a>,
    ctx: &mut Reader<'_>,
    marker: &str,
) -> Result<NodeRef<'a>, LimaError> {
    let lines = cursor.lines;
    let first = cursor.line_index;
    // Locate the first nonempty line before assigning any indentation to blank lines.
    while cursor.line_index < lines.len() && only_padding(lines[cursor.line_index].text) {
        cursor.line_index += 1;
    }
    let first_text = cursor.line_index;
    let margin = margin_of(lines.get(first_text), k);
    while cursor.line_index < lines.len() {
        let line = &lines[cursor.line_index];
        if line.indent < margin && !only_padding(line.text) {
            break;
        }
        cursor.line_index += 1;
    }
    let body = &lines[first..cursor.line_index];
    // Step 2 visits every body line before any is joined, so its reports precede a length failure.
    for (i, line) in body.iter().enumerate() {
        // Every nonempty body line reaches the margin in spaces (step 1).
        if only_padding(line.text) && look_ahead(line.text, line.indent) == Some(b'\t') {
            let hint = Extra::hint("Use only spaces on empty lines");
            let detail = "tab on an empty block scalar line";
            recover(
                ctx,
                LimaDiagnosticCode::InvalidIndentation,
                line.number,
                detail,
                hint,
            )?;
        } else if first + i < first_text && line.text.len() > margin {
            let hint = Extra::hint("Use an empty line or align it with the first text line");
            let detail = "excess indentation on a leading empty block scalar line";
            recover(
                ctx,
                LimaDiagnosticCode::InvalidIndentation,
                line.number,
                detail,
                hint,
            )?;
        }
    }
    // Step 4. Clip supplies a final break, also at the end of input. Strip has none.
    let final_break = if marker == "|" { "\n" } else { "" };
    let mut value = Joining::new(ctx, header);
    let mut last_nonempty = false;
    let mut pending_breaks = 0;
    for line in body {
        let content = if line.indent < margin {
            ""
        } else {
            &line.text[margin..]
        };
        if content.is_empty() {
            pending_breaks += 1;
            last_nonempty = false;
            continue;
        }
        // Step 3. A line that starts with the join marker continues the line before it.
        let join = content.starts_with("^^");
        let text = if join { &content[2..] } else { content };
        if text.is_empty() {
            continue;
        }
        let separator = if join && last_nonempty {
            " ".to_owned()
        } else {
            "\n".repeat(pending_breaks + usize::from(value.started()))
        };
        value.add(
            &separator,
            text,
            line,
            margin + content.len() - text.len(),
            final_break,
        )?;
        last_nonempty = true;
        pending_breaks = 0;
    }
    Ok(value.scalar(final_break, ctx))
}

/// §5.3 step 5. YAML 1.2.2 defines the extent and the value of a folded body, and this function follows YAML's
/// text, with the key's offset as the parent indentation. Returns `None` where YAML rejects the body: nothing is
/// consumed or reported then, and the caller reads the header as a scalar.
pub(crate) fn folded_scalar<'a>(
    cursor: &mut Cursor<'a, '_>,
    k: usize,
    header: &Line<'a>,
    ctx: &mut Reader<'_>,
    marker: &str,
) -> Result<Option<NodeRef<'a>>, LimaError> {
    let lines = cursor.lines;
    let empty = |line: &Line<'_>| line.indent == line.text.len();
    // YAML §8.1.1.1. The first line that is not only spaces fixes the content indentation if it is deeper than the
    // parent, whatever its first character. An empty line before it with more spaces is an error.
    let mut first_text = cursor.line_index;
    let mut longest_empty = 0;
    while first_text < lines.len() && empty(&lines[first_text]) {
        longest_empty = longest_empty.max(lines[first_text].text.len());
        first_text += 1;
    }
    let margin = margin_of(lines.get(first_text), k);
    if longest_empty > margin {
        return Ok(None);
    }
    let detail = format!("folded block scalar: {}", quote_preview(marker));
    recover(
        ctx,
        LimaDiagnosticCode::UnsupportedYaml,
        header.number,
        &detail,
        Extra::hint(BLOCK_SCALAR_HINT),
    )?;
    // YAML §8.1.1.2. Strip excludes the final break. Clip keeps the one that ends the last content line, and the
    // last line of the input may have none.
    let final_break = |last: usize| {
        if marker == ">-" || last + 1 == lines.len() {
            ""
        } else {
            "\n"
        }
    };
    let mut value = Joining::new(ctx, header);
    let mut last_content = first_text;
    let mut last_spaced = false;
    let mut empty_lines = 0;
    // A line with fewer leading spaces than the content has, and more than spaces, ends the scalar.
    while cursor.line_index < lines.len() {
        let line = &lines[cursor.line_index];
        if line.indent < margin && !empty(line) {
            break;
        }
        let content = if line.indent < margin {
            ""
        } else {
            &line.text[margin..]
        };
        if content.is_empty() {
            empty_lines += 1;
        } else {
            // YAML §8.1.3. The break between two text lines folds into a space, and each empty line between them
            // is a break. Beside a line that starts with a space or tab every break stays.
            let spaced = padding(content, 0);
            let separator = if !value.started() {
                "\n".repeat(empty_lines)
            } else if spaced || last_spaced {
                "\n".repeat(empty_lines + 1)
            } else if empty_lines == 0 {
                " ".to_owned()
            } else {
                "\n".repeat(empty_lines)
            };
            value.add(
                &separator,
                content,
                line,
                margin,
                final_break(cursor.line_index),
            )?;
            last_content = cursor.line_index;
            last_spaced = spaced;
            empty_lines = 0;
        }
        cursor.line_index += 1;
    }
    Ok(Some(value.scalar(final_break(last_content), ctx)))
}
