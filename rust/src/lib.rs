//! Lima 2.3, a format for the metadata of a document: a strict subset of YAML's block and flow notation with
//! references between values.
//!
//! [`parse`] reads a document with its references resolved, and [`parse_core`] reads Lima Core, where a reference
//! is text. Both return the document's mapping as a [`Value`], or the one [`LimaError`] the specification selects.
//! [`split_front_matter`] finds the document in a Markdown file, between its front matter fences.
//!
//! ```
//! use lima::{parse, ParseOptions, Value};
//!
//! let meta = parse("title: Notes\nslug: ${title}", ParseOptions::default())?;
//! assert_eq!(meta.get("slug"), Some(&Value::from("Notes")));
//! # Ok::<(), lima::LimaError>(())
//! ```
//!
//! Each module implements the sections of the specification its first line names, and mirrors the module of the
//! same name in the TypeScript reference.

#![forbid(unsafe_code)]

mod api;
mod block;
mod block_scalar;
mod chars;
mod document;
mod errors;
mod evaluate;
mod flow;
mod front_matter;
mod key_grammar;
mod keys;
mod limits;
mod partials;
mod quoted_lines;
mod reader;
mod result;
mod scalars;
mod tokens;
mod unicode_key_table;
mod value;
mod writer;

#[allow(deprecated)]
pub use api::parse_references;
pub use api::{parse, parse_core, CoreOptions, ParseMode, ParseOptions, WarningCallback};
pub use errors::{Diagnostic, LimaDiagnosticCode, LimaError};
pub use front_matter::{split_front_matter, FrontMatterFinding, FrontMatterSplit};
pub use value::{Instant, Mapping, Value};
pub use writer::{stringify_core, CoreMapping, CorePathPart, CoreValue, CoreWriteCode, CoreWriteError, OrderedMapping};

/// The examples of the README, compiled and run with the documentation tests.
#[cfg(doctest)]
#[doc = include_str!("../README.md")]
struct ReadmeExamples;
