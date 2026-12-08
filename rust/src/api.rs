//! §2. The entry points, their options and the order of the phases.

use crate::block::read_document;
use crate::document::document_text;
use crate::errors::{Diagnostic, LimaError};
use crate::evaluate::evaluate;
use crate::partials::copy_partials;
use crate::reader::Reader;
use crate::value::{native, Entries, Mapping, Nodes, Value};

/// The reader [`parse`] dispatches to.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ParseMode {
    /// Lima with references (§§8–9).
    #[default]
    References,
    /// Lima Core: a reference is text.
    Core,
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
        Self {
            strict: true,
            on_warning: None,
        }
    }
}

/// The options of [`parse`]. `ParseOptions::default()` gives every default of §2.
pub struct ParseOptions<'a> {
    /// Default [`ParseMode::References`].
    pub mode: ParseMode,
    /// The partials a `$(name)` reference selects from (§8). Default `None`, the empty set. Core mode has none.
    pub partials: Option<&'a Mapping>,
    /// Whether the conditions of §10 are errors. With `false` each has its recovery and a warning. Default `true`.
    pub strict: bool,
    /// Called with each warning. Without a callback warnings are discarded. Default `None`.
    pub on_warning: Option<WarningCallback<'a>>,
}

impl Default for ParseOptions<'_> {
    fn default() -> Self {
        Self {
            mode: ParseMode::References,
            partials: None,
            strict: true,
            on_warning: None,
        }
    }
}

/// The first words of the panic of a call that breaks the call contract (§2 step 1).
const CALL_ERROR: &str = "Lima call error";

// Keep the abstract kinds until the binding materialises the returned tree.
fn parse_value(input: &[u8], options: ParseOptions<'_>) -> Result<Value, LimaError> {
    let ParseOptions {
        mode,
        partials,
        strict,
        on_warning,
    } = options;
    let references = mode == ParseMode::References;
    // §2 step 1. The types hold the rest of the call contract.
    if !references && partials.is_some() {
        panic!("{CALL_ERROR}: Core mode has no partials");
    }
    let mut ctx = Reader {
        strict,
        on_warning,
        nodes: Nodes::default(),
        references,
    };
    let supplied = match partials {
        Some(partials) => copy_partials(&mut ctx.nodes, partials)?,
        None => Entries::default(),
    };
    let document = read_document(document_text(input)?, &mut ctx)?;
    if !(references && document.has_tokens) {
        return Ok(native(&document.root));
    }
    let value = evaluate(&document, supplied, &mut ctx)?;
    Ok(native(&value))
}

/// Reads a document as Lima Core and returns its mapping, a [`Value::Mapping`].
///
/// The document is text, or bytes that are read as UTF-8: bytes that are not are an `INVALID_DOCUMENT` error at
/// their line.
pub fn parse_core(input: impl AsRef<[u8]>, options: CoreOptions<'_>) -> Result<Value, LimaError> {
    let CoreOptions { strict, on_warning } = options;
    parse_value(
        input.as_ref(),
        ParseOptions {
            mode: ParseMode::Core,
            partials: None,
            strict,
            on_warning,
        },
    )
}

/// Reads a document as Lima and returns its mapping, a [`Value::Mapping`], with its references resolved.
///
/// The document is text, or bytes that are read as UTF-8: bytes that are not are an `INVALID_DOCUMENT` error at
/// their line.
///
/// # Panics
///
/// Panics with a message that starts `Lima call error` when the options select [`ParseMode::Core`] and supply
/// partials. §2 makes that a call error, a mistake of the program and not of the document.
pub fn parse(input: impl AsRef<[u8]>, options: ParseOptions<'_>) -> Result<Value, LimaError> {
    parse_value(input.as_ref(), options)
}

/// The earlier name of [`parse`], with identical behaviour.
#[deprecated(note = "use `parse`")]
pub fn parse_references(
    input: impl AsRef<[u8]>,
    options: ParseOptions<'_>,
) -> Result<Value, LimaError> {
    parse(input, options)
}
