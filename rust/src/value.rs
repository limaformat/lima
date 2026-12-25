//! §§1–2. The values a call returns and accepts as partials, and the reader's own value model.
//!
//! The reader works on nodes: immutable, numbered and shared, so that the copy a reference inserts costs one node
//! whatever it holds. The returned tree is built from them once, after References has checked the logical size.

use std::borrow::Borrow;
use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::ops::Deref;
use std::rc::Rc;
use std::sync::Arc;

use crate::tokens::Token;

/// A mapping: distinct keys, whose order has no meaning.
pub type Mapping = BTreeMap<String, Value>;

/// A Lima value (§1). A call returns a [`Value::Mapping`], and the values of partials are given as these.
#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Mapping(Mapping),
    Sequence(Vec<Value>),
    /// Text, which a clone shares. In a result, a string and the copies that references made of it (§9.3) are one
    /// allocation. `Value::from` builds a string from a `&str` or a `String`, or takes an existing `Arc<str>`.
    String(Arc<str>),
    /// An integer of the safe range, −(2⁵³ − 1) through 2⁵³ − 1.
    Integer(i64),
    /// A finite binary64 number.
    Float(f64),
    Boolean(bool),
    Null,
    Instant(Instant),
}

impl Value {
    pub fn as_mapping(&self) -> Option<&Mapping> {
        match self {
            Self::Mapping(mapping) => Some(mapping),
            _ => None,
        }
    }

    pub fn as_sequence(&self) -> Option<&[Value]> {
        match self {
            Self::Sequence(items) => Some(items),
            _ => None,
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Self::String(text) => Some(text),
            _ => None,
        }
    }

    /// The member of a mapping with this key. `None` for a missing key and for any other value.
    pub fn get(&self, key: &str) -> Option<&Value> {
        self.as_mapping()?.get(key)
    }
}

impl From<&str> for Value {
    fn from(text: &str) -> Self {
        Self::String(text.into())
    }
}

impl From<String> for Value {
    fn from(text: String) -> Self {
        Self::String(text.into())
    }
}

impl From<Arc<str>> for Value {
    fn from(text: Arc<str>) -> Self {
        Self::String(text)
    }
}

/// The UTC years 0001 through 9999 as seconds since the Unix epoch.
pub(crate) const FIRST_INSTANT: i64 = -62_135_596_800;
pub(crate) const END_OF_INSTANTS: i64 = 253_402_300_800;

/// An instant: whole seconds since the Unix epoch, in UTC (§2). A document's instants lie in the years 0001
/// through 9999. It displays as `YYYY-MM-DDTHH:MM:SSZ`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Instant {
    pub epoch_seconds: i64,
}

impl fmt::Display for Instant {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (year, month, day) = civil_date(self.epoch_seconds.div_euclid(86400));
        let second = self.epoch_seconds.rem_euclid(86400);
        // Outside the four-digit years ISO 8601 writes a sign, as ECMAScript does with six digits.
        if (0..=9999).contains(&year) {
            write!(f, "{year:04}")?;
        } else {
            write!(f, "{year:+07}")?;
        }
        write!(f, "-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", second / 3600, second / 60 % 60, second % 60)
    }
}

/// The proleptic Gregorian year, month and day of a count of days since 1970-01-01. The calendar repeats every
/// 400 years, an era of 146,097 days that this counts from a first of March.
fn civil_date(days: i64) -> (i64, i64, i64) {
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_from_march = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_from_march + 2) / 5 + 1;
    let month = if month_from_march < 10 { month_from_march + 3 } else { month_from_march - 9 };
    (year_of_era + era * 400 + i64::from(month <= 2), month, day)
}

/// Text of the value model: a borrowed slice or an owned allocation. Either clones without copying its characters,
/// and owned text is the allocation that the returned value holds.
#[derive(Clone, Debug)]
pub(crate) enum Text<'a> {
    Source(&'a str),
    Built(Arc<str>),
}

impl Deref for Text<'_> {
    type Target = str;

    fn deref(&self) -> &str {
        match self {
            Self::Source(text) => text,
            Self::Built(text) => text,
        }
    }
}

impl From<String> for Text<'_> {
    fn from(text: String) -> Self {
        Self::Built(text.into())
    }
}

impl Borrow<str> for Text<'_> {
    fn borrow(&self) -> &str {
        self
    }
}

impl PartialEq for Text<'_> {
    fn eq(&self, other: &Self) -> bool {
        **self == **other
    }
}

impl Eq for Text<'_> {}

impl PartialOrd for Text<'_> {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Text<'_> {
    fn cmp(&self, other: &Self) -> Ordering {
        (**self).cmp(&**other)
    }
}

/// The source of node numbers. A number identifies a node for the whole call.
#[derive(Default)]
pub(crate) struct Nodes {
    next_id: u32,
}

impl Nodes {
    pub fn next_id(&mut self) -> u32 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    pub fn node<'a>(&mut self, kind: Kind<'a>) -> NodeRef<'a> {
        Rc::new(Node { id: self.next_id(), kind })
    }

    pub fn nil<'a>(&mut self) -> NodeRef<'a> {
        self.node(Kind::Null)
    }
}

pub(crate) type NodeRef<'a> = Rc<Node<'a>>;

#[derive(Debug)]
pub(crate) struct Node<'a> {
    pub id: u32,
    pub kind: Kind<'a>,
}

impl<'a> Node<'a> {
    /// A mapping whose number was taken when its first member was read.
    pub fn mapping(id: u32, entries: Entries<'a>) -> NodeRef<'a> {
        Rc::new(Self { id, kind: Kind::Mapping(Rc::new(entries)) })
    }

    pub fn array(id: u32, items: Vec<NodeRef<'a>>) -> NodeRef<'a> {
        Rc::new(Self { id, kind: Kind::Array(Rc::new(items)) })
    }

    /// The children of a collection, and none for a scalar.
    pub fn children(&self) -> impl Iterator<Item = &NodeRef<'a>> {
        let (entries, items): (Option<&Entries<'a>>, &[NodeRef<'a>]) = match &self.kind {
            Kind::Mapping(entries) => (Some(entries), &[]),
            Kind::Array(items) => (None, items),
            _ => (None, &[]),
        };
        entries.into_iter().flat_map(|entries| entries.members.values()).chain(items)
    }

    /// The members of a mapping.
    pub fn entries(&self) -> Option<&Entries<'a>> {
        match &self.kind {
            Kind::Mapping(entries) => Some(entries),
            _ => None,
        }
    }

    pub fn is_collection(&self) -> bool {
        matches!(self.kind, Kind::Mapping(_) | Kind::Array(_))
    }
}

/// A document within the byte limit (§7) nests a few hundred levels deep before its depth is checked (§2 step 5).
/// Releasing such a tree node by node would use the thread's stack once per level, so the last owner of a node
/// releases what is below it from a list.
impl Drop for Node<'_> {
    fn drop(&mut self) {
        let mut pending = Vec::new();
        release_children(&mut self.kind, &mut pending);
        while let Some(child) = pending.pop() {
            if let Some(mut node) = Rc::into_inner(child) {
                release_children(&mut node.kind, &mut pending);
            }
        }
    }
}

/// Move the children of a collection that no copy shares to `pending`, leaving the collection empty.
fn release_children<'a>(kind: &mut Kind<'a>, pending: &mut Vec<NodeRef<'a>>) {
    match kind {
        Kind::Mapping(entries) => {
            if let Some(entries) = Rc::get_mut(entries) {
                pending.extend(std::mem::take(&mut entries.members).into_values());
            }
        }
        Kind::Array(items) => {
            if let Some(items) = Rc::get_mut(items) {
                pending.append(items);
            }
        }
        _ => {}
    }
}

/// A number or instant read from a document keeps its spelling, which interpolation inserts (§9.3), and so does a
/// boolean in a spelling of YAML (§6 step 6). One supplied in a partial has none.
#[derive(Clone, Debug)]
pub(crate) enum Kind<'a> {
    Mapping(Rc<Entries<'a>>),
    Array(Rc<Vec<NodeRef<'a>>>),
    Null,
    Bool { value: bool, spelling: Option<&'a str> },
    Int { value: i64, spelling: Option<&'a str> },
    Float { value: f64, spelling: Option<&'a str> },
    Instant { epoch_seconds: i64, spelling: Option<&'a str> },
    String { value: Text<'a>, tokens: Vec<Token<'a>>, quoted: bool },
}

/// The members of a mapping by key. Their order has no meaning (§1): a diagnostic is selected by its position in
/// the document, never by the order in which the members of a mapping are visited.
#[derive(Debug, Default)]
pub(crate) struct Entries<'a> {
    members: BTreeMap<Text<'a>, NodeRef<'a>>,
}

impl<'a> Entries<'a> {
    pub fn get(&self, name: &str) -> Option<&NodeRef<'a>> {
        self.members.get(name)
    }

    pub fn contains(&self, name: &str) -> bool {
        self.members.contains_key(name)
    }

    /// Add a member. A later member of the same key replaces the earlier one.
    pub fn insert(&mut self, name: Text<'a>, value: NodeRef<'a>) {
        self.members.insert(name, value);
    }

    pub fn iter(&self) -> impl Iterator<Item = (&Text<'a>, &NodeRef<'a>)> {
        self.members.iter()
    }
}

/// The strings of a returned tree that are slices of the input. A reference copies a string without its characters
/// (§9.3), so a string and its copies are one slice, known by where it starts and how long it is, and become one
/// allocation. Built text is one already.
#[derive(Default)]
pub(crate) struct Copies {
    by_slice: HashMap<(usize, usize), Arc<str>>,
}

impl Copies {
    fn text(&mut self, slice: &str) -> Arc<str> {
        self.by_slice.entry((slice.as_ptr() as usize, slice.len())).or_insert_with(|| slice.into()).clone()
    }
}

/// The returned tree of a checked result. Each occurrence of a shared node becomes a value of its own, except that
/// the occurrences of a string share its text. A document without references has no copies to look for.
pub(crate) fn native(node: &Node<'_>, copies: &mut Option<Copies>) -> Value {
    match &node.kind {
        Kind::Mapping(entries) => {
            Value::Mapping(entries.iter().map(|(name, child)| (name.to_string(), native(child, copies))).collect())
        }
        Kind::Array(items) => Value::Sequence(items.iter().map(|item| native(item, copies)).collect()),
        Kind::Null => Value::Null,
        Kind::Bool { value, .. } => Value::Boolean(*value),
        Kind::Int { value, .. } => Value::Integer(*value),
        Kind::Float { value, .. } => Value::Float(*value),
        Kind::Instant { epoch_seconds, .. } => Value::Instant(Instant { epoch_seconds: *epoch_seconds }),
        Kind::String { value: Text::Built(text), .. } => Value::String(text.clone()),
        Kind::String { value: Text::Source(slice), .. } => Value::String(match copies {
            Some(copies) => copies.text(slice),
            None => (*slice).into(),
        }),
    }
}
