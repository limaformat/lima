//! §§1–2. The values a call returns and accepts as partials, and the reader's own value model.
//!
//! The reader works on nodes: immutable, numbered and shared, so that the copy a reference inserts costs one node
//! whatever it holds. The returned tree is built from them once, after References has checked the logical size.

use std::borrow::Borrow;
use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::hash::{Hash, Hasher};
use std::ops::Deref;
use std::rc::Rc;

use crate::tokens::Token;

/// A mapping: distinct keys, whose order has no meaning.
pub type Mapping = BTreeMap<String, Value>;

/// A Lima value (§1). A call returns a [`Value::Mapping`], and the values of partials are given as these.
#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Mapping(Mapping),
    Sequence(Vec<Value>),
    String(String),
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
        write!(
            f,
            "-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
            second / 3600,
            second / 60 % 60,
            second % 60
        )
    }
}

/// The proleptic Gregorian year, month and day of a count of days since 1970-01-01. The calendar repeats every
/// 400 years, an era of 146,097 days that this counts from a first of March.
fn civil_date(days: i64) -> (i64, i64, i64) {
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_from_march = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_from_march + 2) / 5 + 1;
    let month = if month_from_march < 10 {
        month_from_march + 3
    } else {
        month_from_march - 9
    };
    (year_of_era + era * 400 + i64::from(month <= 2), month, day)
}

/// Text of the value model: a slice of the document or of a partial, or text the reader built. Either clones
/// without copying its characters.
#[derive(Clone, Debug)]
pub(crate) enum Text<'a> {
    Source(&'a str),
    Built(Rc<str>),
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

impl Hash for Text<'_> {
    fn hash<H: Hasher>(&self, state: &mut H) {
        (**self).hash(state)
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
        Rc::new(Node {
            id: self.next_id(),
            kind,
        })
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
        Rc::new(Self {
            id,
            kind: Kind::Mapping(Rc::new(entries)),
        })
    }

    pub fn array(id: u32, items: Vec<NodeRef<'a>>) -> NodeRef<'a> {
        Rc::new(Self {
            id,
            kind: Kind::Array(Rc::new(items)),
        })
    }

    /// The children of a collection, and none for a scalar.
    pub fn children(&self) -> impl Iterator<Item = &NodeRef<'a>> {
        let (members, items): (&[(Text<'a>, NodeRef<'a>)], &[NodeRef<'a>]) = match &self.kind {
            Kind::Mapping(entries) => (&entries.members, &[]),
            Kind::Array(items) => (&[], items),
            _ => (&[], &[]),
        };
        members.iter().map(|(_, child)| child).chain(items)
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

/// A number or instant read from a document keeps its spelling, which interpolation inserts (§9.3). One supplied
/// in a partial has none.
#[derive(Clone, Debug)]
pub(crate) enum Kind<'a> {
    Mapping(Rc<Entries<'a>>),
    Array(Rc<Vec<NodeRef<'a>>>),
    Null,
    Bool(bool),
    Int {
        value: i64,
        spelling: Option<&'a str>,
    },
    Float {
        value: f64,
        spelling: Option<&'a str>,
    },
    Instant {
        epoch_seconds: i64,
        spelling: Option<&'a str>,
    },
    String {
        value: Text<'a>,
        tokens: Vec<Token<'a>>,
    },
}

/// The members of a mapping in the order their keys first appeared. A later member of the same key replaces the
/// earlier one in its place.
#[derive(Debug, Default)]
pub(crate) struct Entries<'a> {
    members: Vec<(Text<'a>, NodeRef<'a>)>,
    index: HashMap<Text<'a>, usize>,
}

impl<'a> Entries<'a> {
    pub fn get(&self, name: &str) -> Option<&NodeRef<'a>> {
        self.index.get(name).map(|&i| &self.members[i].1)
    }

    pub fn contains(&self, name: &str) -> bool {
        self.index.contains_key(name)
    }

    pub fn insert(&mut self, name: Text<'a>, value: NodeRef<'a>) {
        match self.index.get(&*name) {
            Some(&i) => self.members[i].1 = value,
            None => {
                self.index.insert(name.clone(), self.members.len());
                self.members.push((name, value));
            }
        }
    }

    pub fn iter(&self) -> impl Iterator<Item = (&Text<'a>, &NodeRef<'a>)> {
        self.members.iter().map(|(name, value)| (name, value))
    }
}

/// The returned tree of a checked result. Each occurrence of a shared node becomes a value of its own.
pub(crate) fn native(node: &Node<'_>) -> Value {
    match &node.kind {
        Kind::Mapping(entries) => Value::Mapping(
            entries
                .iter()
                .map(|(name, child)| (name.to_string(), native(child)))
                .collect(),
        ),
        Kind::Array(items) => Value::Sequence(items.iter().map(|item| native(item)).collect()),
        Kind::Null => Value::Null,
        Kind::Bool(value) => Value::Boolean(*value),
        Kind::Int { value, .. } => Value::Integer(*value),
        Kind::Float { value, .. } => Value::Float(*value),
        Kind::Instant { epoch_seconds, .. } => Value::Instant(Instant {
            epoch_seconds: *epoch_seconds,
        }),
        Kind::String { value, .. } => Value::String(value.to_string()),
    }
}
