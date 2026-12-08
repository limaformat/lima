//! §10. Diagnostics: the codes, the structured fields, the error type and the shared recovery.

use std::error::Error;
use std::fmt;
use std::ops::Deref;

use crate::chars::{is_white, skip_padding};
use crate::reader::Reader;

/// The codes of §10.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum LimaDiagnosticCode {
    InvalidDocument,
    InvalidEscape,
    InvalidQuote,
    InvalidDate,
    InvalidNumber,
    InvalidReferenceSyntax,
    InvalidReferenceShape,
    InvalidIndentation,
    UnrecognizedLine,
    InvalidFlowSyntax,
    UnsupportedYaml,
    DuplicateKey,
    ResourceLimit,
    UnresolvedReference,
    InvalidInterpolation,
    InvalidPartial,
}

impl LimaDiagnosticCode {
    /// The code as the specification spells it, such as `INVALID_DOCUMENT`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::InvalidDocument => "INVALID_DOCUMENT",
            Self::InvalidEscape => "INVALID_ESCAPE",
            Self::InvalidQuote => "INVALID_QUOTE",
            Self::InvalidDate => "INVALID_DATE",
            Self::InvalidNumber => "INVALID_NUMBER",
            Self::InvalidReferenceSyntax => "INVALID_REFERENCE_SYNTAX",
            Self::InvalidReferenceShape => "INVALID_REFERENCE_SHAPE",
            Self::InvalidIndentation => "INVALID_INDENTATION",
            Self::UnrecognizedLine => "UNRECOGNIZED_LINE",
            Self::InvalidFlowSyntax => "INVALID_FLOW_SYNTAX",
            Self::UnsupportedYaml => "UNSUPPORTED_YAML",
            Self::DuplicateKey => "DUPLICATE_KEY",
            Self::ResourceLimit => "RESOURCE_LIMIT",
            Self::UnresolvedReference => "UNRESOLVED_REFERENCE",
            Self::InvalidInterpolation => "INVALID_INTERPOLATION",
            Self::InvalidPartial => "INVALID_PARTIAL",
        }
    }
}

impl fmt::Display for LimaDiagnosticCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// One error or warning: its code, its message and every field §10 lists for its row. A field that does not apply
/// is `None`.
#[derive(Clone, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub struct Diagnostic {
    pub code: LimaDiagnosticCode,
    /// The binding's own text. It names its subject and, where §10.1 has one, a hint.
    pub message: String,
    /// The physical line, counted from one.
    pub line: Option<usize>,
    /// The column of a reference's `$`, counted from one in code points.
    pub column: Option<usize>,
    /// The spelling of a reference, or the two-character opener of a malformed one.
    pub token: Option<String>,
    /// The decoded duplicate key.
    pub key: Option<String>,
    /// The partial name as supplied.
    pub partial: Option<String>,
    /// The value path inside a partial (§8.1).
    pub path: Option<String>,
}

impl Diagnostic {
    pub(crate) fn new(code: LimaDiagnosticCode, message: String) -> Self {
        Self {
            code,
            message,
            line: None,
            column: None,
            token: None,
            key: None,
            partial: None,
            path: None,
        }
    }

    pub(crate) fn at_line(code: LimaDiagnosticCode, line: usize, message: String) -> Self {
        Self {
            line: Some(line),
            ..Self::new(code, message)
        }
    }
}

impl fmt::Display for Diagnostic {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

/// The error of a call: one diagnostic. It dereferences to its [`Diagnostic`], so `error.code` and `error.line`
/// read the fields directly.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LimaError(Box<Diagnostic>);

impl LimaError {
    pub fn diagnostic(&self) -> &Diagnostic {
        &self.0
    }

    pub fn into_diagnostic(self) -> Diagnostic {
        *self.0
    }
}

impl From<Diagnostic> for LimaError {
    fn from(diagnostic: Diagnostic) -> Self {
        Self(Box::new(diagnostic))
    }
}

impl Deref for LimaError {
    type Target = Diagnostic;

    fn deref(&self) -> &Diagnostic {
        &self.0
    }
}

impl fmt::Display for LimaError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl Error for LimaError {}

/// The text in double quotes with every character that could hide or reorder it written as an escape: the quote,
/// the backslash, the controls, the line and paragraph separators and the bidirectional controls.
pub(crate) fn quote_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\0'..='\u{1f}' | '\u{7f}'..='\u{9f}' | '\u{2028}' | '\u{2029}' => escape(&mut out, c),
            // Bidi_Control.
            '\u{61c}'
            | '\u{200e}'
            | '\u{200f}'
            | '\u{202a}'..='\u{202e}'
            | '\u{2066}'..='\u{2069}' => escape(&mut out, c),
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}

fn escape(out: &mut String, c: char) {
    out.push_str(&format!("\\u{:04x}", u32::from(c)));
}

const PREVIEW_LENGTH: usize = 120;

pub(crate) fn quote_preview(text: &str) -> String {
    match text.char_indices().nth(PREVIEW_LENGTH) {
        Some((end, _)) => quote_text(&format!("{}…", &text[..end])),
        None => quote_text(text),
    }
}

pub(crate) fn line_message(line: usize, detail: &str, hint: Option<&str>) -> String {
    match hint {
        Some(hint) => format!("{detail} at line {line}. {hint}"),
        None => format!("{detail} at line {line}"),
    }
}

/// What a recovery adds to its diagnostic.
#[derive(Default)]
pub(crate) struct Extra<'a> {
    pub key: Option<&'a str>,
    pub hint: Option<&'a str>,
}

impl<'a> Extra<'a> {
    pub fn hint(hint: &'a str) -> Self {
        Self {
            key: None,
            hint: Some(hint),
        }
    }
}

/// §10. Strict mode refuses the condition. Non-strict mode warns and the caller applies the recovery.
pub(crate) fn recover(
    ctx: &mut Reader<'_>,
    code: LimaDiagnosticCode,
    line: usize,
    detail: &str,
    extra: Extra<'_>,
) -> Result<(), LimaError> {
    let mut diagnostic = Diagnostic::at_line(code, line, line_message(line, detail, extra.hint));
    diagnostic.key = extra.key.map(str::to_owned);
    if ctx.strict {
        return Err(diagnostic.into());
    }
    ctx.warn(diagnostic);
    Ok(())
}

/// The scanner has delimited a run of whitespace. Report its first non-padding character.
pub(crate) fn check_padding(run: &str, ctx: &mut Reader<'_>, line: usize) -> Result<(), LimaError> {
    let first = skip_padding(run, 0, run.len());
    let Some(c) = run[first..].chars().next() else {
        return Ok(());
    };
    debug_assert!(
        run[first..].chars().all(is_white),
        "expected whitespace at a padding boundary"
    );
    recover(
        ctx,
        LimaDiagnosticCode::UnsupportedYaml,
        line,
        &format!("U+{:04X} in structural whitespace", u32::from(c)),
        Extra::hint("Use a space or tab for padding, or quote the text"),
    )
}
