//! §7. All maxima are inclusive.

use crate::errors::{line_message, quote_preview, Diagnostic, LimaDiagnosticCode, LimaError};

pub(crate) const DOCUMENT_BYTES: usize = 65536;
pub(crate) const TOP_ENTRIES: usize = 128;
pub(crate) const KEY_LENGTH: usize = 128;
pub(crate) const STRING_LENGTH: usize = 16384;
pub(crate) const DEPTH: usize = 16;
pub(crate) const PARTIAL_COUNT: usize = 128;
pub(crate) const PARTIAL_NODES: usize = 4096;
pub(crate) const RESULT_NODES: usize = 65536;
pub(crate) const EDGES: usize = 8;
/// 2⁵³ − 1, the largest integer of the safe range (§6).
pub(crate) const SAFE_INTEGER: i64 = 9_007_199_254_740_991;

/// The error of a quantity over its maximum, with the source spelling that holds it.
pub(crate) fn limit(
    quantity: &str,
    maximum: usize,
    line: usize,
    source: Option<&str>,
) -> LimaError {
    let detail = match source {
        Some(source) => format!("{quantity} exceeds {maximum}: {}", quote_preview(source)),
        None => format!("{quantity} exceeds {maximum}"),
    };
    Diagnostic::at_line(
        LimaDiagnosticCode::ResourceLimit,
        line,
        line_message(line, &detail, None),
    )
    .into()
}

/// The length §7 bounds: Unicode code points.
pub(crate) fn code_point_count(text: &str) -> usize {
    text.chars().count()
}

/// An encoded string occupies at least one byte per code point.
pub(crate) fn too_long(text: &str, maximum: usize) -> bool {
    text.len() > maximum && code_point_count(text) > maximum
}
