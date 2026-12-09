//! §2. The entry points, their options and the order of the phases.

use crate::block::read_document;
use crate::document::document_text;
use crate::errors::{Diagnostic, LimaError};
use crate::evaluate::evaluate;
use crate::partials::copy_partials;
use crate::reader::Reader;
use crate::value::{native, Copies, Entries, Mapping, Nodes, Value};

/// The reader [`parse`] dispatches to, with what only that reader takes.
///
/// §2 makes Core mode together with partials a call error. The partials are part of the references mode, so that
/// call cannot be written:
///
/// ```compile_fail
/// use lima::{parse, Mapping, ParseMode, ParseOptions};
///
/// let partials = Mapping::new();
/// let options = ParseOptions { mode: ParseMode::Core, partials: Some(&partials), ..Default::default() };
/// parse("a: 1", options);
/// ```
///
/// The call with partials names the mode they belong to:
///
/// ```
/// use lima::{parse, Mapping, ParseMode, ParseOptions};
///
/// let partials = Mapping::new();
/// let options = ParseOptions { mode: ParseMode::References { partials: Some(&partials) }, ..Default::default() };
/// parse("a: 1", options)?;
/// # Ok::<(), lima::LimaError>(())
/// ```
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ParseMode<'a> {
    /// Lima with references (§§8–9).
    References {
        /// The partials a `$(name)` reference selects from (§8). `None` is the empty set.
        partials: Option<&'a Mapping>,
    },
    /// Lima Core: a reference is text, and there are no partials.
    Core,
}

impl Default for ParseMode<'_> {
    /// The references mode without partials.
    fn default() -> Self {
        Self::References { partials: None }
    }
}

/// The receiver of warnings: called once for each recovery of a non-strict call, in order.
pub type WarningCallback<'a> = Box<dyn FnMut(Diagnostic) + 'a>;

/// The options of [`parse_core`]. `CoreOptions::default()` gives every default of §2.
pub struct CoreOptions<'a> {
    /// Whether the conditions of §10 are errors. With `false` each has its recovery and a warning. Default `true`.
    pub strict: bool,
    /// Called with each warning. Without a callback warnings are discarded. Default `None`.
    pub on_warning: Option<WarningCallback<'a>>,
}

impl Default for CoreOptions<'_> {
    fn default() -> Self {
        Self { strict: true, on_warning: None }
    }
}

/// The options of [`parse`]. `ParseOptions::default()` gives every default of §2.
pub struct ParseOptions<'a> {
    /// Default [`ParseMode::References`] without partials.
    pub mode: ParseMode<'a>,
    /// Whether the conditions of §10 are errors. With `false` each has its recovery and a warning. Default `true`.
    pub strict: bool,
    /// Called with each warning. Without a callback warnings are discarded. Default `None`.
    pub on_warning: Option<WarningCallback<'a>>,
}

impl Default for ParseOptions<'_> {
    fn default() -> Self {
        Self { mode: ParseMode::default(), strict: true, on_warning: None }
    }
}

// Keep the abstract kinds until the binding materialises the returned tree.
fn parse_value(input: &[u8], options: ParseOptions<'_>) -> Result<Value, LimaError> {
    let ParseOptions { mode, strict, on_warning } = options;
    // §2 step 1. The types hold the call contract, so no call fails it.
    let (references, partials) = match mode {
        ParseMode::References { partials } => (true, partials),
        ParseMode::Core => (false, None),
    };
    let mut ctx = Reader { strict, on_warning, nodes: Nodes::default(), references };
    let supplied = match partials {
        Some(partials) => copy_partials(&mut ctx.nodes, partials)?,
        None => Entries::default(),
    };
    let document = read_document(document_text(input)?, &mut ctx)?;
    if !(references && document.has_tokens) {
        return Ok(native(&document.root, &mut None));
    }
    let value = evaluate(&document, supplied, &mut ctx)?;
    Ok(native(&value, &mut Some(Copies::default())))
}

/// Reads a document as Lima Core and returns its mapping, a [`Value::Mapping`].
///
/// The document is text, or bytes that are read as UTF-8: bytes that are not are an `INVALID_DOCUMENT` error at
/// their line.
pub fn parse_core(input: impl AsRef<[u8]>, options: CoreOptions<'_>) -> Result<Value, LimaError> {
    let CoreOptions { strict, on_warning } = options;
    parse_value(input.as_ref(), ParseOptions { mode: ParseMode::Core, strict, on_warning })
}

/// Reads a document as Lima and returns its mapping, a [`Value::Mapping`], with its references resolved.
///
/// The document is text, or bytes that are read as UTF-8: bytes that are not are an `INVALID_DOCUMENT` error at
/// their line.
pub fn parse(input: impl AsRef<[u8]>, options: ParseOptions<'_>) -> Result<Value, LimaError> {
    parse_value(input.as_ref(), options)
}

/// The earlier name of [`parse`], with identical behaviour.
#[deprecated(note = "use `parse`")]
pub fn parse_references(input: impl AsRef<[u8]>, options: ParseOptions<'_>) -> Result<Value, LimaError> {
    parse(input, options)
}
