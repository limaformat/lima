//! §8.1. Supplied partials. Host values end at this boundary.
//!
//! A partial is a [`Value`], so Rust's types already hold what the specification checks by descriptor in a
//! dynamic host: every key is a string of Unicode scalar values, no member is an accessor or a hole, and no value
//! contains itself. A mapping is a `BTreeMap`, whose order of strings by their bytes is the order by code points
//! that step 1 prescribes.

use crate::errors::{quote_preview, Diagnostic, LimaDiagnosticCode, LimaError};
use crate::key_grammar::is_valid_unquoted_key;
use crate::limits::{
    too_long, DEPTH, KEY_LENGTH, PARTIAL_COUNT, PARTIAL_NODES, SAFE_INTEGER, STRING_LENGTH,
};
use crate::value::{Entries, Kind, Mapping, Node, NodeRef, Nodes, Text, Value};

/// The UTC years 0001 through 9999 as seconds since the Unix epoch.
const FIRST_INSTANT: i64 = -62_135_596_800;
const END_OF_INSTANTS: i64 = 253_402_300_800;

/// Where a partial fails: nowhere for the set as a whole, at a name, or at a value path.
#[derive(Clone, Copy)]
enum Location<'p> {
    Set,
    Name(&'p str),
    Path { partial: &'p str, path: &'p str },
}

fn invalid(message: &str, location: Location<'_>) -> LimaError {
    let mut diagnostic = Diagnostic::new(LimaDiagnosticCode::InvalidPartial, message.to_owned());
    match location {
        Location::Set => {}
        Location::Name(partial) => {
            diagnostic.message = format!("{message}: {}", quote_preview(partial));
            diagnostic.partial = Some(partial.to_owned());
        }
        Location::Path { partial, path } => {
            diagnostic.message = format!("{message} at {}", quote_preview(path));
            diagnostic.partial = Some(partial.to_owned());
            diagnostic.path = Some(path.to_owned());
        }
    }
    diagnostic.into()
}

struct PartialReader<'p, 'r> {
    nodes: &'r mut Nodes,
    count: usize,
    partial: &'p str,
    /// The path of the value being visited. A member extends it and takes its extension off again.
    path: String,
}

impl PartialReader<'_, '_> {
    fn invalid(&self, message: &str) -> LimaError {
        invalid(
            message,
            Location::Path {
                partial: self.partial,
                path: &self.path,
            },
        )
    }
}

fn member<'p>(
    state: &mut PartialReader<'p, '_>,
    parent_is_sequence: bool,
    value: &'p Value,
    level: usize,
) -> Result<NodeRef<'p>, LimaError> {
    state.count += 1;
    if state.count > PARTIAL_NODES {
        return Err(invalid(
            &format!("partial nodes exceed {PARTIAL_NODES}"),
            Location::Set,
        ));
    }
    let kind = match value {
        Value::Null => Kind::Null,
        Value::String(text) => {
            if too_long(text, STRING_LENGTH) {
                let message = format!(
                    "string longer than {STRING_LENGTH} characters: {}",
                    quote_preview(text)
                );
                return Err(state.invalid(&message));
            }
            Kind::String {
                value: Text::Source(text),
                tokens: Vec::new(),
            }
        }
        Value::Boolean(value) => Kind::Bool(*value),
        Value::Integer(value) => {
            if value.unsigned_abs() > SAFE_INTEGER.unsigned_abs() {
                return Err(state.invalid(&format!("integer outside the safe range: {value}")));
            }
            Kind::Int {
                value: *value,
                spelling: None,
            }
        }
        Value::Float(value) => {
            if !value.is_finite() {
                return Err(state.invalid(&format!("number that is not finite: {value}")));
            }
            // Negative zero is zero (step 3).
            Kind::Float {
                value: if *value == 0.0 { 0.0 } else { *value },
                spelling: None,
            }
        }
        Value::Instant(instant) => {
            if !(FIRST_INSTANT..END_OF_INSTANTS).contains(&instant.epoch_seconds) {
                return Err(state.invalid(&format!(
                    "instant outside the years 0001 through 9999: {instant}"
                )));
            }
            Kind::Instant {
                epoch_seconds: instant.epoch_seconds,
                spelling: None,
            }
        }
        Value::Sequence(items) => {
            if parent_is_sequence {
                return Err(state.invalid("direct array element is an array"));
            }
            if level > DEPTH {
                return Err(state.invalid(&format!("partial depth exceeds {DEPTH}")));
            }
            let id = state.nodes.next_id();
            let mut copied = Vec::with_capacity(items.len());
            let length = state.path.len();
            for (i, element) in items.iter().enumerate() {
                state.path.push_str(&format!("[{i}]"));
                copied.push(member(state, true, element, level + 1)?);
                state.path.truncate(length);
            }
            return Ok(Node::array(id, copied));
        }
        Value::Mapping(members) => {
            if level > DEPTH {
                return Err(state.invalid(&format!("partial depth exceeds {DEPTH}")));
            }
            let id = state.nodes.next_id();
            let mut copied = Entries::default();
            let length = state.path.len();
            for (key, element) in members {
                // An invalid key is reported at the containing mapping's path (step 2).
                if too_long(key, KEY_LENGTH) {
                    let message = format!(
                        "key longer than {KEY_LENGTH} characters: {}",
                        quote_preview(key)
                    );
                    return Err(state.invalid(&message));
                }
                state.path.push('.');
                state.path.push_str(key);
                copied.insert(Text::Source(key), member(state, false, element, level + 1)?);
                state.path.truncate(length);
            }
            return Ok(Node::mapping(id, copied));
        }
    };
    Ok(state.nodes.node(kind))
}

/// §8.1 steps 1–5. Validate and copy every partial, used or not.
pub(crate) fn copy_partials<'p>(
    nodes: &mut Nodes,
    supplied: &'p Mapping,
) -> Result<Entries<'p>, LimaError> {
    if supplied.len() > PARTIAL_COUNT {
        return Err(invalid(
            &format!("partial count exceeds {PARTIAL_COUNT}"),
            Location::Set,
        ));
    }
    for name in supplied.keys() {
        if too_long(name, KEY_LENGTH) || !is_valid_unquoted_key(name, true) {
            let message = format!("invalid partial name (maximum {KEY_LENGTH} characters)");
            return Err(invalid(&message, Location::Name(name)));
        }
    }
    let mut result = Entries::default();
    let mut count = 0;
    for (name, value) in supplied {
        let mut state = PartialReader {
            nodes,
            count,
            partial: name,
            path: name.clone(),
        };
        result.insert(Text::Source(name), member(&mut state, false, value, 1)?);
        count = state.count;
    }
    Ok(result)
}
