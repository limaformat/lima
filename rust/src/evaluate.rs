//! §9. References: selection, completion within the edge budget, and the diagnosis of what stays unresolved.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use crate::block::Document;
use crate::errors::LimaError;
use crate::limits::{code_point_count, EDGES, STRING_LENGTH};
use crate::reader::Reader;
use crate::result::{
    check_result, compare_sites, diagnostic_of, earlier, earliest_site, with_columns, Failure, FailureKind, Insertion,
};
use crate::scalars::scalar_text;
use crate::tokens::{Site, Token, TokenKind};
use crate::value::{Entries, Kind, Node, NodeRef, Nodes, Text};

struct Selection<'a> {
    value: NodeRef<'a>,
    budget: usize,
    via: Option<Site<'a>>,
}

#[derive(Clone)]
struct Completion<'a> {
    value: NodeRef<'a>,
    resolved: bool,
}

struct Missing<'a> {
    site: Site<'a>,
    target: Option<u32>,
}

/// An incomplete value at its own site. Keep the required children and selected targets so a hard failure can
/// block its callers even across a cycle.
struct Demand<'a> {
    requires: Vec<u32>,
    missing: Vec<Missing<'a>>,
    hard: Option<Failure<'a>>,
    size: usize,
    success: Option<Site<'a>>,
}

/// The demands by node number, in the order their values were first found incomplete.
#[derive(Default)]
struct Demands<'a> {
    order: Vec<u32>,
    by_id: HashMap<u32, Demand<'a>>,
}

impl<'a> Demands<'a> {
    fn set(&mut self, id: u32, demand: Demand<'a>) {
        if self.by_id.insert(id, demand).is_none() {
            self.order.push(id);
        }
    }

    fn get(&self, id: u32) -> Option<&Demand<'a>> {
        self.by_id.get(&id)
    }

    fn iter(&self) -> impl Iterator<Item = (u32, &Demand<'a>)> {
        self.order.iter().filter_map(|&id| Some((id, self.get(id)?)))
    }
}

struct Evaluation<'a, 'r> {
    document: NodeRef<'a>,
    partials: Entries<'a>,
    nodes: &'r mut Nodes,
    strict: bool,
    insertions: HashMap<u32, Insertion<'a>>,
    unfinished_kinds: HashSet<u32>,
    unfinished_values: HashSet<u32>,
    /// The completions by remaining budget.
    completed: Vec<HashMap<u32, Completion<'a>>>,
    /// Whether an exposed array contains a collection, by node number and remaining budget.
    shapes: HashMap<(u32, usize), bool>,
    /// The rendered text and its length in code points, by completed backing array.
    array_texts: HashMap<u32, (String, usize)>,
    /// The resolved text of an interpolated string, by the number of its source. Every budget that resolves the
    /// string builds the same text, so all of them hold the first one built and its copies share it.
    texts: HashMap<u32, Arc<str>>,
    demands: Demands<'a>,
}

/// The token of a string that is one reference and nothing else.
fn pure<'n, 'a>(v: &'n Node<'a>) -> Option<&'n Token<'a>> {
    let Kind::String { value, tokens, quoted: false } = &v.kind else {
        return None;
    };
    match tokens.as_slice() {
        [token] if token.is_reference() && **value == *token.site.token => Some(token),
        _ => None,
    }
}

/// §9.2 steps 1–2. Selecting a field needs only the mapping's outer kind.
fn select<'a>(state: &mut Evaluation<'a, '_>, token: &Token<'a>, budget: usize) -> Option<Selection<'a>> {
    if budget == 0 {
        return None;
    }
    let (first, rest) = token.path.split_first()?;
    let namespace = if token.kind == TokenKind::Partial { Some(&state.partials) } else { state.document.entries() };
    let root = namespace?.get(first)?.clone();
    let mut current = Selection { value: root, budget: budget - 1, via: None };
    for name in rest {
        let seen = expose(state, current)?;
        let member = seen.value.entries()?.get(name)?.clone();
        current = Selection { value: member, budget: seen.budget, via: seen.via };
    }
    Some(current)
}

fn expose<'a>(state: &mut Evaluation<'a, '_>, selection: Selection<'a>) -> Option<Selection<'a>> {
    let Some(alias) = pure(&selection.value) else {
        return Some(selection);
    };
    let id = selection.value.id;
    if !state.unfinished_kinds.insert(id) {
        return None;
    }
    let target = select(state, alias, selection.budget).and_then(|next| expose(state, next));
    state.unfinished_kinds.remove(&id);
    let target = target?;
    let via = earliest_site(earliest_site(selection.via, Some(alias.site)), target.via);
    Some(Selection { via, ..target })
}

/// §9.3 steps 1–2. A later element can decide shape after an unresolved one.
/// The shape depends on the array and the budget left after exposing it.
fn invalid_shape<'a>(state: &mut Evaluation<'a, '_>, selection: Selection<'a>) -> bool {
    let Some(outer) = expose(state, selection) else {
        return false;
    };
    let Kind::Array(items) = &outer.value.kind else {
        return outer.value.is_collection();
    };
    let key = (outer.value.id, outer.budget);
    if let Some(&known) = state.shapes.get(&key) {
        return known;
    }
    #[cfg(test)]
    tests::SHAPE_SCANS.set(tests::SHAPE_SCANS.get() + 1);
    let invalid = items.iter().any(|item| {
        let element = expose(state, Selection { value: item.clone(), budget: outer.budget, via: None });
        element.is_some_and(|element| element.value.is_collection())
    });
    state.shapes.insert(key, invalid);
    invalid
}

/// §9.3 step 3. Shape and completeness have established a scalar or an array of scalars.
fn as_text<'s>(state: &'s mut Evaluation<'_, '_>, value: &'s Node<'_>) -> (Cow<'s, str>, usize) {
    let Kind::Array(items) = &value.kind else {
        let text = scalar_text(value);
        let size = code_point_count(&text);
        return (text, size);
    };
    // An array copy and its insertion source share the same items. The source's ID keys the cache without
    // borrowing the items from the node or taking ownership of their allocation.
    let backing = state.insertions.get(&value.id).map_or(value.id, |insertion| insertion.source.id);
    let (text, size) = state.array_texts.entry(backing).or_insert_with(|| render(items));
    (Cow::Borrowed(text), *size)
}

/// Stop before joining an oversized replacement. Returns the text and its length in code points.
fn render(items: &[NodeRef<'_>]) -> (String, usize) {
    #[cfg(test)]
    tests::RENDERS.set(tests::RENDERS.get() + 1);
    let mut text = String::new();
    let mut size = 0;
    for (i, element) in items.iter().enumerate() {
        let part = scalar_text(element);
        size += code_point_count(&part) + if i > 0 { 2 } else { 0 };
        if size > STRING_LENGTH {
            return (String::new(), size);
        }
        if i > 0 {
            text.push_str(", ");
        }
        text.push_str(&part);
    }
    (text, size)
}

/// An interpolated string while it is put together. §9.4 step 1 checks the length before the string grows: every
/// part is counted, and a part is appended only while the whole is within the string bound. Past the bound the
/// string is still measured, as step 2 selects its error by what it would hold, and no longer built.
#[derive(Default)]
struct Draft {
    text: String,
    /// The code points of the literal text and of the replacements.
    size: usize,
    /// The code points of the unresolved spellings that recovery keeps.
    retained: usize,
}

impl Draft {
    fn is_over(&self) -> bool {
        self.size + self.retained > STRING_LENGTH
    }

    /// Append a part that has been counted.
    fn append(&mut self, part: &str) {
        if !self.is_over() {
            self.text.push_str(part);
        }
    }

    fn literal(&mut self, part: &str) {
        self.size += code_point_count(part);
        self.append(part);
    }

    fn replacement(&mut self, part: &str, size: usize) {
        self.size += size;
        self.append(part);
    }

    fn unresolved(&mut self, spelling: &str) {
        self.retained += code_point_count(spelling);
        self.append(spelling);
    }
}

fn substitute<'a>(
    state: &mut Evaluation<'a, '_>,
    source: &Node<'a>,
    value: &str,
    tokens: &[Token<'a>],
    budget: usize,
) -> Completion<'a> {
    let own_site = budget == EDGES;
    let is_pure = pure(source).is_some();
    let mut draft = Draft::default();
    let mut missing = Vec::new();
    let mut end = 0;
    let mut success = None;
    let mut hard = None;
    for token in tokens {
        draft.literal(&value[end..token.start]);
        end = token.end;
        if !token.is_reference() {
            // An escape is one dollar. A malformed opener stays as its two characters.
            draft.literal(if token.kind == TokenKind::Escape { "$" } else { token.site.token });
            continue;
        }
        let target = select(state, token, budget);
        if let Some(target) = target.as_ref().filter(|_| !is_pure) {
            let selection = Selection { value: target.value.clone(), ..*target };
            if invalid_shape(state, selection) {
                hard = earlier(hard, Some(Failure { kind: FailureKind::Interpolation, site: token.site }));
                continue;
            }
        }
        let result = target.as_ref().map(|target| complete(state, &target.value, target.budget));
        match (result.filter(|result| result.resolved), target) {
            (Some(result), Some(target)) if is_pure => {
                let copy = state.nodes.node(result.value.kind.clone());
                let prior = state.insertions.get(&result.value.id);
                let participant = earliest_site(Some(token.site), target.via);
                let participant = earliest_site(participant, prior.map(|prior| prior.participant));
                if copy.is_collection() {
                    let source = prior.map_or_else(|| result.value.clone(), |prior| prior.source.clone());
                    let participant = participant.unwrap_or(token.site);
                    state.insertions.insert(copy.id, Insertion { source, site: token.site, participant });
                }
                return Completion { value: copy, resolved: true };
            }
            (Some(result), _) => {
                let (replacement, size) = as_text(state, &result.value);
                success.get_or_insert(token.site);
                draft.replacement(&replacement, size);
            }
            (None, target) => {
                missing.push(Missing { site: token.site, target: target.map(|target| target.value.id) });
                if own_site && !state.strict {
                    draft.unresolved(token.site.token);
                }
            }
        }
    }
    draft.literal(&value[end..]);
    // Without a successful substitution the string is no longer than its source, which is within the bound.
    if let Some(site) = success.filter(|_| draft.size > STRING_LENGTH) {
        hard = earlier(hard, Some(Failure { kind: FailureKind::Length, site }));
    }
    let resolved = hard.is_none() && missing.is_empty();
    if own_site && !resolved {
        let requires = missing.iter().filter_map(|missing| missing.target).collect();
        state.demands.set(source.id, Demand { requires, missing, hard, size: draft.size, success });
    }
    if hard.is_some() || draft.is_over() {
        return Completion { value: state.nodes.nil(), resolved: false };
    }
    let value = if resolved {
        Text::Built(state.texts.entry(source.id).or_insert_with(|| draft.text.into()).clone())
    } else {
        draft.text.into()
    };
    Completion { value: state.nodes.node(Kind::String { value, tokens: Vec::new(), quoted: false }), resolved }
}

fn complete_child<'a>(
    state: &mut Evaluation<'a, '_>,
    child: &NodeRef<'a>,
    budget: usize,
    requires: &mut Vec<u32>,
) -> NodeRef<'a> {
    let result = complete(state, child, budget);
    if !result.resolved {
        requires.push(child.id);
    }
    result.value
}

/// §9.2 steps 3–4. A trial supplies a copy only when every required branch completes with its remaining budget.
/// Diagnostics belong to full-budget sites.
fn complete<'a>(state: &mut Evaluation<'a, '_>, source: &NodeRef<'a>, budget: usize) -> Completion<'a> {
    if let Some(known) = state.completed[budget].get(&source.id) {
        return known.clone();
    }
    if !state.unfinished_values.insert(source.id) {
        return Completion { value: source.clone(), resolved: false };
    }
    let result = match &source.kind {
        Kind::Array(items) => {
            let id = state.nodes.next_id();
            let mut requires = Vec::new();
            let mut completed = Vec::with_capacity(items.len());
            for item in items.iter() {
                completed.push(complete_child(state, item, budget, &mut requires));
            }
            collection(state, source, Node::array(id, completed), requires, budget)
        }
        Kind::Mapping(entries) => {
            let id = state.nodes.next_id();
            let mut requires = Vec::new();
            let mut completed = Entries::default();
            for (name, child) in entries.iter() {
                completed.insert(name.clone(), complete_child(state, child, budget, &mut requires));
            }
            collection(state, source, Node::mapping(id, completed), requires, budget)
        }
        Kind::String { value, tokens, .. } if !tokens.is_empty() => substitute(state, source, value, tokens, budget),
        _ => Completion { value: source.clone(), resolved: true },
    };
    state.unfinished_values.remove(&source.id);
    state.completed[budget].insert(source.id, result.clone());
    result
}

/// The completion of a collection whose children are complete or listed in `requires`.
fn collection<'a>(
    state: &mut Evaluation<'a, '_>,
    source: &Node<'a>,
    value: NodeRef<'a>,
    requires: Vec<u32>,
    budget: usize,
) -> Completion<'a> {
    let resolved = requires.is_empty();
    if budget == EDGES && !resolved {
        state.demands.set(source.id, Demand { requires, missing: Vec::new(), hard: None, size: 0, success: None });
    }
    Completion { value, resolved }
}

/// Visit strongly connected components in dependency-first order (Kosaraju). A chain of blocked callers can be
/// much longer than the trial edge budget.
fn dependency_groups(demands: &Demands<'_>) -> Vec<Vec<u32>> {
    let mut callers: HashMap<u32, Vec<u32>> = demands.order.iter().map(|&id| (id, Vec::new())).collect();
    for (id, demand) in demands.iter() {
        for target in &demand.requires {
            if let Some(callers) = callers.get_mut(target) {
                callers.push(id);
            }
        }
    }

    let mut finished = Vec::new();
    let mut seen = HashSet::new();
    for &root in &demands.order {
        let mut stack = vec![(root, false)];
        while let Some((id, done)) = stack.pop() {
            if done {
                finished.push(id);
            } else if seen.insert(id) {
                stack.push((id, true));
                stack.extend(callers.get(&id).into_iter().flatten().map(|&caller| (caller, false)));
            }
        }
    }
    seen.clear();
    let mut groups = Vec::new();
    for &root in finished.iter().rev() {
        if seen.contains(&root) {
            continue;
        }
        let mut group = Vec::new();
        let mut stack = vec![root];
        while let Some(id) = stack.pop() {
            if !seen.insert(id) {
                continue;
            }
            group.push(id);
            let requires = demands.get(id).into_iter().flat_map(|demand| &demand.requires);
            stack.extend(requires.copied().filter(|&target| demands.get(target).is_some()));
        }
        groups.push(group);
    }
    groups
}

/// §9.2 step 5 and §9.4 step 2. External blockers are already known when a group is visited. A cause on any member
/// blocks the whole group.
fn diagnose<'a>(state: &Evaluation<'a, '_>) -> Option<Failure<'a>> {
    let mut blocked = HashSet::new();
    let mut failure = None;
    for group in dependency_groups(&state.demands) {
        let members: HashSet<u32> = group.iter().copied().collect();
        let mut hard = None;
        let mut cyclic_overflow = None;
        let mut cyclic_miss = None;
        let mut blocked_by_child = false;
        for demand in group.iter().filter_map(|&id| state.demands.get(id)) {
            hard = earlier(hard, demand.hard);
            if demand.requires.iter().any(|target| blocked.contains(target)) {
                blocked_by_child = true;
            }
            let mut size = demand.size;
            let mut cyclic_size = 0;
            for Missing { site, target } in &demand.missing {
                if target.is_some_and(|target| blocked.contains(&target)) {
                    continue;
                }
                let cyclic = target.is_some_and(|target| members.contains(&target));
                if state.strict {
                    let miss = Some(Failure { kind: FailureKind::Unresolved, site: *site });
                    if cyclic {
                        cyclic_miss = earlier(cyclic_miss, miss);
                    } else {
                        failure = earlier(failure, miss);
                    }
                } else if cyclic {
                    cyclic_size += code_point_count(site.token);
                } else {
                    size += code_point_count(site.token);
                }
            }
            if let Some(site) = demand.success.filter(|_| size + cyclic_size > STRING_LENGTH) {
                let overflow = Some(Failure { kind: FailureKind::Length, site });
                if size > STRING_LENGTH {
                    hard = earlier(hard, overflow);
                } else {
                    cyclic_overflow = earlier(cyclic_overflow, overflow);
                }
            }
        }
        // With no independent cause, recover the cyclic spellings at their own sites. A resulting overflow keeps
        // its originating position.
        if !blocked_by_child && hard.is_none() {
            hard = cyclic_overflow;
        }
        if blocked_by_child || hard.is_some() {
            blocked.extend(group);
        } else {
            failure = earlier(failure, cyclic_miss);
        }
        failure = earlier(failure, hard);
    }
    failure
}

pub(crate) fn evaluate<'a>(
    document: &Document<'a>,
    partials: Entries<'a>,
    ctx: &mut Reader<'_>,
) -> Result<NodeRef<'a>, LimaError> {
    let mut state = Evaluation {
        document: document.root.clone(),
        partials,
        nodes: &mut ctx.nodes,
        strict: ctx.strict,
        insertions: HashMap::new(),
        unfinished_kinds: HashSet::new(),
        unfinished_values: HashSet::new(),
        completed: (0..=EDGES).map(|_| HashMap::new()).collect(),
        shapes: HashMap::new(),
        array_texts: HashMap::new(),
        texts: HashMap::new(),
        demands: Demands::default(),
    };
    let result = complete(&mut state, &document.root, EDGES);
    let initial = if result.resolved { None } else { diagnose(&state) };
    check_result(&result.value, &state.insertions, initial, &document.lines)?;
    // §9.4 step 6. The returned value keeps the spelling of each unresolved token. Each such recovery warns.
    let demands = state.demands;
    if ctx.on_warning.is_some() {
        let mut kept: Vec<Site<'_>> =
            demands.iter().flat_map(|(_, demand)| demand.missing.iter().map(|missing| missing.site)).collect();
        kept.sort_by(compare_sites);
        for located in with_columns(&document.lines, &kept) {
            ctx.warn(diagnostic_of(FailureKind::Unresolved, located));
        }
    }
    Ok(result.value)
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::fmt::Write as _;

    use crate::{parse, ParseMode, ParseOptions, Value};

    thread_local! {
        pub(super) static SHAPE_SCANS: Cell<usize> = const { Cell::new(0) };
        pub(super) static RENDERS: Cell<usize> = const { Cell::new(0) };
    }

    #[test]
    fn repeated_interpolation_caches_shape_and_text() {
        let mut input = "tags: [red, blue]\nalias: ${tags}\nother: ${tags}\n".to_owned();
        for i in 0..32 {
            writeln!(input, "label{i}: Tags ${{tags}} / ${{alias}} / ${{other}}").unwrap();
        }
        SHAPE_SCANS.set(0);
        RENDERS.set(0);
        let options = ParseOptions { mode: ParseMode::References { partials: None }, ..Default::default() };
        let result = parse(&input, options).unwrap();
        assert_eq!(result.get("label31").and_then(Value::as_str), Some("Tags red, blue / red, blue / red, blue"));
        // A direct use and a use through an alias have different budgets. Both aliases share their completed items.
        assert_eq!((SHAPE_SCANS.get(), RENDERS.get()), (2, 2));
    }
}
