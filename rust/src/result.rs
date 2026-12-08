//! §9.4. The checks on a resolved result, and the one failure a call reports.

use std::cmp::Ordering;
use std::collections::HashMap;

use crate::document::Line;
use crate::errors::{line_message, quote_text, Diagnostic, LimaDiagnosticCode, LimaError};
use crate::limits::{code_point_count, DEPTH, RESULT_NODES, STRING_LENGTH};
use crate::tokens::Site;
use crate::value::{Kind, Node, NodeRef};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum FailureKind {
    Interpolation,
    Shape,
    Length,
    Depth,
    Nodes,
    Unresolved,
}

impl FailureKind {
    fn condition(self) -> (LimaDiagnosticCode, String) {
        match self {
            Self::Interpolation => (
                LimaDiagnosticCode::InvalidInterpolation,
                "cannot interpolate this collection".to_owned(),
            ),
            Self::Shape => (
                LimaDiagnosticCode::InvalidReferenceShape,
                "reference inserts an array as an array element".to_owned(),
            ),
            Self::Length => (
                LimaDiagnosticCode::ResourceLimit,
                format!("interpolated string exceeds {STRING_LENGTH} characters"),
            ),
            Self::Depth => (
                LimaDiagnosticCode::ResourceLimit,
                format!("result depth exceeds {DEPTH}"),
            ),
            Self::Nodes => (
                LimaDiagnosticCode::ResourceLimit,
                format!("result node count exceeds {RESULT_NODES}"),
            ),
            Self::Unresolved => (
                LimaDiagnosticCode::UnresolvedReference,
                "unresolved reference".to_owned(),
            ),
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Failure<'a> {
    pub kind: FailureKind,
    pub site: Site<'a>,
}

pub(crate) fn compare_sites(a: &Site<'_>, b: &Site<'_>) -> Ordering {
    (a.line, a.physical).cmp(&(b.line, b.physical))
}

pub(crate) fn earliest_site<'a>(a: Option<Site<'a>>, b: Option<Site<'a>>) -> Option<Site<'a>> {
    match (a, b) {
        (Some(a), Some(b)) => Some(if compare_sites(&a, &b).is_le() { a } else { b }),
        (a, b) => a.or(b),
    }
}

/// §9.4 step 5. Shape takes precedence over a limit at the same insertion.
pub(crate) fn earlier<'a>(a: Option<Failure<'a>>, b: Option<Failure<'a>>) -> Option<Failure<'a>> {
    let (Some(first), Some(second)) = (a, b) else {
        return a.or(b);
    };
    let order = compare_sites(&first.site, &second.site);
    if order.is_eq() && second.kind == FailureKind::Shape {
        return b;
    }
    if order.is_le() {
        a
    } else {
        b
    }
}

/// The collection a pure reference inserted: the value it copies, the token that inserted it and the earliest
/// token that took part in selecting it.
pub(crate) struct Insertion<'a> {
    pub source: NodeRef<'a>,
    pub site: Site<'a>,
    pub participant: Site<'a>,
}

#[derive(Clone, Copy)]
struct Summary<'a> {
    nodes: usize,
    depth: usize,
    any: Option<Site<'a>>,
    deepest: Option<Site<'a>>,
}

/// Immutable logical copies share children. Sum each edge's contribution but measure each distinct node only once,
/// before allocating the returned tree.
struct Measurement<'a, 'r> {
    insertions: &'r HashMap<u32, Insertion<'a>>,
    measured: HashMap<u32, Summary<'a>>,
    failure: Option<Failure<'a>>,
}

fn measure<'a>(state: &mut Measurement<'a, '_>, v: &Node<'a>) -> Summary<'a> {
    if let Some(previous) = state.measured.get(&v.id) {
        return *previous;
    }
    let insertions = state.insertions;
    // Copies differ only in provenance. Reuse the backing root's summary too, so many copies of one wide collection
    // never rescan its edges.
    if let Some(insertion) = insertions.get(&v.id) {
        let source = measure(state, &insertion.source);
        let copy = Summary {
            any: earliest_site(source.any, Some(insertion.participant)),
            deepest: earliest_site(source.deepest, Some(insertion.participant)),
            ..source
        };
        state.measured.insert(v.id, copy);
        return copy;
    }
    let mut summary = Summary {
        nodes: 1,
        depth: 0,
        any: None,
        deepest: None,
    };
    if v.is_collection() {
        summary.depth = 1;
        let in_array = matches!(v.kind, Kind::Array(_));
        for child in v.children() {
            if in_array && matches!(child.kind, Kind::Array(_)) {
                // §4.2 and §8.1 admit no array as an array's element, so a reference inserted this one.
                let insertion = insertions
                    .get(&child.id)
                    .expect("an array in an array was inserted");
                state.failure = earlier(
                    state.failure,
                    Some(Failure {
                        kind: FailureKind::Shape,
                        site: insertion.site,
                    }),
                );
            }
            let s = measure(state, child);
            summary.nodes = (summary.nodes + s.nodes).min(RESULT_NODES + 1);
            summary.any = earliest_site(summary.any, s.any);
            match (s.depth + 1).cmp(&summary.depth) {
                Ordering::Greater => {
                    summary.depth = s.depth + 1;
                    summary.deepest = s.deepest;
                }
                Ordering::Equal => summary.deepest = earliest_site(summary.deepest, s.deepest),
                Ordering::Less => {}
            }
        }
    }
    state.measured.insert(v.id, summary);
    summary
}

/// §9.4 steps 3–5. `initial` is the failure the tokens selected, if any.
pub(crate) fn check_result<'a>(
    root: &Node<'a>,
    insertions: &HashMap<u32, Insertion<'a>>,
    initial: Option<Failure<'a>>,
    lines: &[Line<'_>],
) -> Result<(), LimaError> {
    let mut state = Measurement {
        measured: HashMap::new(),
        insertions,
        failure: initial,
    };
    let total = measure(&mut state, root);
    let mut failure = state.failure;
    // The Core tree is within both limits (§2 step 5, §7), so a result beyond one holds an insertion.
    if total.depth > DEPTH + 1 {
        let site = total.deepest.expect("a result too deep holds an insertion");
        failure = earlier(
            failure,
            Some(Failure {
                kind: FailureKind::Depth,
                site,
            }),
        );
    }
    if total.nodes > RESULT_NODES {
        let site = total
            .any
            .expect("a result with too many nodes holds an insertion");
        failure = earlier(
            failure,
            Some(Failure {
                kind: FailureKind::Nodes,
                site,
            }),
        );
    }
    match failure {
        Some(failure) => {
            Err(diagnostic_of(failure.kind, with_columns(lines, &[failure.site])[0]).into())
        }
        None => Ok(()),
    }
}

/// Each site with its column, for sites in physical order. Code points are counted once along a line (§1).
pub(crate) fn with_columns<'a>(lines: &[Line<'_>], sites: &[Site<'a>]) -> Vec<(Site<'a>, usize)> {
    let (mut line, mut offset, mut column) = (0, 0, 1);
    let mut located = Vec::with_capacity(sites.len());
    for &site in sites {
        if site.line != line {
            line = site.line;
            offset = 0;
            column = 1;
        }
        column += code_point_count(&lines[line - 1].text[offset..site.physical]);
        offset = site.physical;
        located.push((site, column));
    }
    located
}

pub(crate) fn diagnostic_of(kind: FailureKind, (site, column): (Site<'_>, usize)) -> Diagnostic {
    let (code, detail) = kind.condition();
    let message = line_message(
        site.line,
        &format!("{detail}: {}", quote_text(site.token)),
        None,
    );
    let mut diagnostic = Diagnostic::at_line(code, site.line, message);
    diagnostic.column = Some(column);
    diagnostic.token = Some(site.token.to_owned());
    diagnostic
}
