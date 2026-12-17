//! §13. Canonical Core writing.

use std::borrow::Cow;
use std::collections::{BTreeMap, HashSet};
use std::fmt::{self, Write};

use crate::chars::is_white;
use crate::key_grammar::{is_key_initial, is_valid_unquoted_key};
use crate::limits::{too_long, DEPTH, DOCUMENT_BYTES, KEY_LENGTH, SAFE_INTEGER, STRING_LENGTH, TOP_ENTRIES};
use crate::scalars::float_text;
use crate::value::{Mapping, Value, END_OF_INSTANTS, FIRST_INSTANT};

/// A mapping in supplied order. Repeated keys are refused by the writer.
pub type OrderedMapping<'a> = Vec<(String, CoreValue<'a>)>;

/// Input for the Core writer, with an ordered form available at any mapping level.
/// A reader's value can be used as a whole subtree without copying it.
#[derive(Clone, Debug)]
pub enum CoreValue<'a> {
    Native(Cow<'a, Value>),
    Mapping(BTreeMap<String, Self>),
    OrderedMapping(OrderedMapping<'a>),
    Sequence(Vec<Self>),
}

impl From<Value> for CoreValue<'_> {
    fn from(value: Value) -> Self {
        Self::Native(Cow::Owned(value))
    }
}

impl<'a> From<&'a Value> for CoreValue<'a> {
    fn from(value: &'a Value) -> Self {
        Self::Native(Cow::Borrowed(value))
    }
}

impl From<Mapping> for CoreValue<'_> {
    fn from(mapping: Mapping) -> Self {
        Value::Mapping(mapping).into()
    }
}

impl<'a> From<OrderedMapping<'a>> for CoreValue<'a> {
    fn from(mapping: OrderedMapping<'a>) -> Self {
        Self::OrderedMapping(mapping)
    }
}

/// A component of the path from the root to a failed write.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CorePathPart {
    Key(String),
    Index(usize),
}

/// A canonical write failure.
#[derive(Debug, PartialEq, Eq)]
pub struct CoreWriteError {
    pub code: CoreWriteCode,
    pub message: String,
    pub path: Vec<CorePathPart>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CoreWriteCode {
    InvalidValue,
    ResourceLimit,
}

impl CoreWriteCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::InvalidValue => "INVALID_VALUE",
            Self::ResourceLimit => "RESOURCE_LIMIT",
        }
    }
}

impl fmt::Display for CoreWriteError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for CoreWriteError {}

/// A borrowed root mapping for canonical Core writing.
#[derive(Clone, Copy, Debug)]
pub enum CoreMapping<'a> {
    Native(&'a Mapping),
    Sorted(&'a BTreeMap<String, CoreValue<'a>>),
    Ordered(&'a OrderedMapping<'a>),
}

impl CoreMapping<'_> {
    fn len(&self) -> usize {
        match self {
            Self::Native(mapping) => mapping.len(),
            Self::Sorted(mapping) => mapping.len(),
            Self::Ordered(mapping) => mapping.len(),
        }
    }
}

/// Write a mapping as canonical strict Core (§13). Native maps write in ascending key order.
///
/// The argument's type enforces the root shape.
///
/// ```compile_fail
/// use lima::{stringify_core, Value};
/// stringify_core(&Value::Null.into());
/// ```
pub fn stringify_core(mapping: CoreMapping<'_>) -> Result<String, CoreWriteError> {
    if mapping.len() > TOP_ENTRIES {
        return Err(limit(Vec::new(), "top-level entries", TOP_ENTRIES));
    }
    let mut writer = Writer::default();
    writer.mapping(mapping, "", "")?;
    Ok(writer.text)
}

fn limit(path: Vec<CorePathPart>, quantity: &str, maximum: usize) -> CoreWriteError {
    CoreWriteError { code: CoreWriteCode::ResourceLimit, message: format!("{quantity} exceeds {maximum}"), path }
}

fn escaped(c: char) -> bool {
    matches!(c, '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{a0}' | '\u{2028}' | '\u{2029}' | '\u{feff}' | '\u{fffe}' | '\u{ffff}')
}

fn plain(text: &str) -> bool {
    if !text.chars().next().is_some_and(|c| c == '$' || is_key_initial(c) && !c.is_ascii_digit()) {
        return false;
    }
    if text.ends_with(is_white) || text.ends_with(':') || text.contains(": ") || reserved(text) {
        return false;
    }
    let mut previous = ' ';
    for c in text.chars() {
        if escaped(c) || c == '#' && is_white(previous) {
            return false;
        }
        previous = c;
    }
    true
}

fn reserved(text: &str) -> bool {
    matches!(
        text,
        "y" | "Y"
            | "n"
            | "N"
            | "yes"
            | "Yes"
            | "YES"
            | "no"
            | "No"
            | "NO"
            | "on"
            | "On"
            | "ON"
            | "off"
            | "Off"
            | "OFF"
            | "true"
            | "True"
            | "TRUE"
            | "false"
            | "False"
            | "FALSE"
            | "null"
            | "Null"
            | "NULL"
    )
}

fn quote(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str(r#"\""#),
            '\\' => out.push_str(r"\\"),
            '\u{8}' => out.push_str(r"\b"),
            '\t' => out.push_str(r"\t"),
            '\n' => out.push_str(r"\n"),
            '\u{c}' => out.push_str(r"\f"),
            '\r' => out.push_str(r"\r"),
            _ if escaped(c) => write!(out, r"\u{:04X}", u32::from(c)).unwrap(),
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}

fn literal(text: &str) -> Option<(&'static str, &str)> {
    if !text.contains('\n') {
        return None;
    }
    let (header, body) = text.strip_suffix('\n').map_or(("|-", text), |body| ("|", body));
    if body.is_empty() || body.ends_with('\n') || body.trim_start_matches('\n').starts_with(' ') {
        return None;
    }
    if body.split('\n').any(|line| line.ends_with(' ') || line.starts_with("^^") || line.contains(escaped)) {
        return None;
    }
    Some((header, body))
}

#[derive(Default)]
struct Writer {
    text: String,
    path: Vec<CorePathPart>,
}

impl Writer {
    fn invalid(&self, message: impl Into<String>) -> CoreWriteError {
        CoreWriteError { code: CoreWriteCode::InvalidValue, message: message.into(), path: self.path.clone() }
    }

    fn line(&mut self, parts: &[&str]) -> Result<(), CoreWriteError> {
        if self.text.len() + parts.iter().map(|part| part.len()).sum::<usize>() + 1 > DOCUMENT_BYTES {
            return Err(limit(Vec::new(), "document bytes", DOCUMENT_BYTES));
        }
        for part in parts {
            self.text.push_str(part);
        }
        self.text.push('\n');
        Ok(())
    }

    fn depth(&self) -> Result<(), CoreWriteError> {
        if self.path.len() > DEPTH {
            return Err(limit(self.path.clone(), "container depth", DEPTH));
        }
        Ok(())
    }

    fn mapping(&mut self, mapping: CoreMapping<'_>, padding: &str, first: &str) -> Result<(), CoreWriteError> {
        match mapping {
            CoreMapping::Native(entries) => self.entries(entries.iter(), padding, first, false, Self::native),
            CoreMapping::Sorted(entries) => self.entries(entries.iter(), padding, first, false, Self::value),
            CoreMapping::Ordered(entries) => {
                self.entries(entries.iter().map(|(key, value)| (key, value)), padding, first, true, Self::value)
            }
        }
    }

    fn entries<'a, 'p, T: 'a>(
        &mut self,
        entries: impl Iterator<Item = (&'a String, &'a T)>,
        padding: &'p str,
        mut start: &'p str,
        ordered: bool,
        write_value: impl Fn(&mut Self, &T, &str, &str, bool) -> Result<(), CoreWriteError>,
    ) -> Result<(), CoreWriteError> {
        let mut seen = HashSet::new();
        for (key, value) in entries {
            if ordered && !seen.insert(key) {
                return Err(self.invalid(format!("repeated mapping key: {key:?}")));
            }
            self.entry(key, start, |writer, prefix| write_value(writer, value, padding, prefix, false))?;
            start = padding;
        }
        Ok(())
    }

    fn entry(
        &mut self,
        key: &str,
        start: &str,
        write_value: impl FnOnce(&mut Self, &str) -> Result<(), CoreWriteError>,
    ) -> Result<(), CoreWriteError> {
        if too_long(key, KEY_LENGTH) {
            return Err(limit(self.path.clone(), "mapping key length", KEY_LENGTH));
        }
        // §13 step 5.8. A key that holds a slash stays quoted: its canonical bytes are frozen within Lima 2.x.
        let spelling = if plain(key) && is_valid_unquoted_key(key) && !key.contains('/') {
            Cow::Borrowed(key)
        } else {
            Cow::Owned(quote(key))
        };
        self.path.push(CorePathPart::Key(key.into()));
        write_value(self, &format!("{start}{spelling}:"))?;
        self.path.pop();
        Ok(())
    }

    fn mapping_value(
        &mut self,
        mapping: CoreMapping<'_>,
        padding: &str,
        prefix: &str,
        in_sequence: bool,
    ) -> Result<(), CoreWriteError> {
        self.depth()?;
        if mapping.len() == 0 {
            return self.line(&[prefix, " {}"]);
        }
        let padding = format!("{padding}  ");
        if in_sequence {
            self.mapping(mapping, &padding, &format!("{prefix} "))
        } else {
            self.line(&[prefix])?;
            self.mapping(mapping, &padding, &padding)
        }
    }

    fn sequence<T>(
        &mut self,
        items: &[T],
        padding: &str,
        prefix: &str,
        in_sequence: bool,
        write_item: impl Fn(&mut Self, &T, &str, &str, bool) -> Result<(), CoreWriteError>,
    ) -> Result<(), CoreWriteError> {
        if in_sequence {
            return Err(self.invalid("direct sequence element is a sequence"));
        }
        self.depth()?;
        if items.is_empty() {
            return self.line(&[prefix, " []"]);
        }
        self.line(&[prefix])?;
        let padding = format!("{padding}  ");
        let prefix = format!("{padding}-");
        for (index, item) in items.iter().enumerate() {
            self.path.push(CorePathPart::Index(index));
            write_item(self, item, &padding, &prefix, true)?;
            self.path.pop();
        }
        Ok(())
    }

    fn string(&mut self, text: &str, padding: &str, prefix: &str, in_sequence: bool) -> Result<(), CoreWriteError> {
        if too_long(text, STRING_LENGTH) {
            return Err(limit(self.path.clone(), "string length", STRING_LENGTH));
        }
        if !in_sequence {
            if let Some((header, body)) = literal(text) {
                self.line(&[prefix, " ", header])?;
                for line in body.split('\n') {
                    if line.is_empty() {
                        self.line(&[])?;
                    } else {
                        self.line(&[padding, "  ", line])?;
                    }
                }
                return Ok(());
            }
        }
        if plain(text) {
            self.line(&[prefix, " ", text])
        } else {
            self.line(&[prefix, " ", &quote(text)])
        }
    }

    fn native(&mut self, value: &Value, padding: &str, prefix: &str, in_sequence: bool) -> Result<(), CoreWriteError> {
        let spelling = match value {
            Value::Mapping(mapping) => {
                return self.mapping_value(CoreMapping::Native(mapping), padding, prefix, in_sequence)
            }
            Value::Sequence(items) => return self.sequence(items, padding, prefix, in_sequence, Self::native),
            Value::String(text) => return self.string(text, padding, prefix, in_sequence),
            Value::Null => "null".into(),
            Value::Boolean(value) => value.to_string(),
            Value::Integer(value) => {
                if !(-SAFE_INTEGER..=SAFE_INTEGER).contains(value) {
                    return Err(self.invalid("integer outside the safe range"));
                }
                value.to_string()
            }
            Value::Float(value) => {
                if !value.is_finite() {
                    return Err(self.invalid("expected a finite float"));
                }
                let mut text = float_text(*value);
                if !text.contains(['.', 'e']) {
                    text.push_str(".0");
                }
                text
            }
            Value::Instant(instant) => {
                if !(FIRST_INSTANT..END_OF_INSTANTS).contains(&instant.epoch_seconds) {
                    return Err(self.invalid("instant outside UTC years 0001–9999"));
                }
                let mut text = instant.to_string();
                if instant.epoch_seconds % 86400 == 0 {
                    text.truncate(10);
                }
                text
            }
        };
        self.line(&[prefix, " ", &spelling])
    }

    fn value(
        &mut self,
        value: &CoreValue<'_>,
        padding: &str,
        prefix: &str,
        in_sequence: bool,
    ) -> Result<(), CoreWriteError> {
        match value {
            CoreValue::Native(value) => self.native(value, padding, prefix, in_sequence),
            CoreValue::Mapping(mapping) => {
                self.mapping_value(CoreMapping::Sorted(mapping), padding, prefix, in_sequence)
            }
            CoreValue::OrderedMapping(mapping) => {
                self.mapping_value(CoreMapping::Ordered(mapping), padding, prefix, in_sequence)
            }
            CoreValue::Sequence(items) => self.sequence(items, padding, prefix, in_sequence, Self::value),
        }
    }
}
