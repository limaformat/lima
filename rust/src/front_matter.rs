//! Front matter fences (docs/front-matter-fences.md): split a Markdown file at its front matter fences. Lima reads
//! the text between them, and this companion says where they stand. The sections and steps below are the
//! companion's.

use crate::chars::skip_padding;
use crate::document::line_break_end;

/// The finding of an opening fence that no fence closes (§2 step 5).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FrontMatterFinding {
    /// `frontmatter/unclosed`.
    pub id: &'static str,
    /// The line of the first hyphen of the opening fence, counted from one.
    pub line: usize,
    /// The column of that hyphen, counted from one in code points: 2 after a byte order mark.
    pub column: usize,
    /// What to write instead: a closing `---`.
    pub hint: &'static str,
}

/// The parts of a Markdown file (§3), as slices of the input. Offsets count UTF-8 bytes from the start of the input,
/// ends exclusive, and lie on character boundaries, so each one slices the input.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FrontMatterSplit<'a> {
    /// A file without front matter: its first line opens no block.
    None {
        /// The whole input, a leading byte order mark included.
        body: &'a str,
    },
    /// A file with front matter: the document that Lima reads, and the Markdown after it.
    Present {
        /// The lines between the fences, with the line break before the closing fence.
        document: &'a str,
        /// The text after the closing fence and its line break.
        body: &'a str,
        /// The line of the input on which the document starts, counted from one.
        document_start_line: usize,
        document_start: usize,
        document_end: usize,
        body_start: usize,
    },
    /// A file whose front matter does not close. It has no document and no body.
    Malformed { finding: FrontMatterFinding },
}

const HINT: &str =
    "Close the front matter with a line ---, or write a thematic break at the start of the Markdown as ***";

/// §2 step 2: three hyphens and padding, the whole of a line without its line break.
fn is_fence(line: &str) -> bool {
    line.starts_with("---") && skip_padding(line, 3, line.len()) == line.len()
}

/// §2 step 1: the physical line that starts at `start`, without its line break, and the offset after that line
/// break. The last line ends at the end of the input.
fn line_at(input: &str, start: usize) -> (&str, usize) {
    let bytes = input.as_bytes();
    let mut end = start;
    while end < bytes.len() {
        if let Some(next) = line_break_end(bytes, end) {
            return (&input[start..end], next);
        }
        end += 1;
    }
    (&input[start..], input.len())
}

/// Splits a Markdown file at its front matter fences, in one pass over its physical lines (§2). A position at line
/// `line` and column `column` of the document lies in the input at line `document_start_line + line - 1` and the same
/// column (§4).
///
/// The input is text, which `&str` always is. A file read as bytes is decoded first: `std::str::from_utf8` keeps a
/// byte order mark as U+FEFF, which the opening fence may follow. Bytes are no input:
///
/// ```compile_fail
/// lima::split_front_matter(b"---\ntitle: x\n---\n");
/// ```
///
/// The call with the decoded text:
///
/// ```
/// use lima::{split_front_matter, FrontMatterSplit};
///
/// let file = std::str::from_utf8(b"\xEF\xBB\xBF---\ntitle: x\n---\n")?;
/// assert!(matches!(split_front_matter(file), FrontMatterSplit::Present { document: "title: x\n", .. }));
/// # Ok::<(), std::str::Utf8Error>(())
/// ```
pub fn split_front_matter(input: &str) -> FrontMatterSplit<'_> {
    let (opener, document_start) = line_at(input, 0);
    // Step 2: one byte order mark, on the first line only.
    let after_byte_order_mark = opener.strip_prefix('\u{feff}');
    if !is_fence(after_byte_order_mark.unwrap_or(opener)) {
        return FrontMatterSplit::None { body: input };
    }
    // Step 3: the first fence line after the opener closes, also the line right after it.
    let mut start = document_start;
    while start < input.len() {
        let (line, next) = line_at(input, start);
        if is_fence(line) {
            return FrontMatterSplit::Present {
                document: &input[document_start..start],
                body: &input[next..],
                // The opener is line 1.
                document_start_line: 2,
                document_start,
                document_end: start,
                body_start: next,
            };
        }
        start = next;
    }
    let column = if after_byte_order_mark.is_some() { 2 } else { 1 };
    FrontMatterSplit::Malformed {
        finding: FrontMatterFinding { id: "frontmatter/unclosed", line: 1, column, hint: HINT },
    }
}
