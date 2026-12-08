//! §5. Block ownership: the lines of a document as mappings, sequences and their members.

use crate::block_scalar::{folded_scalar, literal_scalar, Cursor};
use crate::chars::{look_ahead, next_code_point, padding, skip_padding, skip_space, trim, white};
use crate::document::{document_lines, Line};
use crate::errors::{
    check_padding, line_message, quote_preview, recover, Diagnostic, Extra, LimaDiagnosticCode,
    LimaError,
};
use crate::flow::{read_inline, scan_inline};
use crate::keys::{block_key, check_key, explicit_key, key_hint, member_name, quote, Key};
use crate::limits::{code_point_count, limit, DEPTH};
use crate::reader::{plain, Reader};
use crate::result::{compare_sites, with_columns};
use crate::scalars::BLOCK_SCALAR_HINT;
use crate::tokens::{Site, TokenKind};
use crate::value::{Entries, Kind, Node, NodeRef, Nodes, Text};

/// §1. An item dash is followed by padding or the line end. Other whitespace after it is text.
fn dash(text: &str, i: usize) -> bool {
    look_ahead(text, i) == Some(b'-') && (i + 1 == text.len() || padding(text, i + 1))
}

/// §1. Where an item could begin, other whitespace after a dash is reported. It stays text, so no item begins.
fn check_dash_gap(
    text: &str,
    i: usize,
    ctx: &mut Reader<'_>,
    line: usize,
) -> Result<(), LimaError> {
    if look_ahead(text, i) == Some(b'-') && white(text, i + 1) && !padding(text, i + 1) {
        check_padding(&text[i + 1..next_code_point(text, i + 1)], ctx, line)?;
    }
    Ok(())
}

/// The Core tree of a document, whether any of its strings holds a token, and its lines for the columns of
/// diagnostics.
pub(crate) struct Document<'a> {
    pub root: NodeRef<'a>,
    pub has_tokens: bool,
    pub lines: Vec<Line<'a>>,
}

pub(crate) fn read_document<'a>(
    input: &'a str,
    ctx: &mut Reader<'_>,
) -> Result<Document<'a>, LimaError> {
    let lines = document_lines(input)?;
    let root = ctx.nodes.next_id();
    let mut state = BlockReader {
        cursor: Cursor {
            lines: &lines,
            line_index: 0,
        },
        ctx,
    };
    let root = read_structures(&mut state, root)?;
    let mut invalid = Vec::new();
    let has_tokens = check_depth(&root, 0, &mut invalid)?;
    // Only surviving strings participate. Report them in source order.
    if !invalid.is_empty() && (ctx.strict || ctx.on_warning.is_some()) {
        invalid.sort_by(compare_sites);
        for (site, column) in with_columns(&lines, &invalid) {
            let detail = format!("invalid reference opener: {}", site.token);
            let message = line_message(site.line, &detail, Some("Use $$ for a literal dollar"));
            let mut diagnostic = Diagnostic::at_line(
                LimaDiagnosticCode::InvalidReferenceSyntax,
                site.line,
                message,
            );
            diagnostic.column = Some(column);
            diagnostic.token = Some(site.token.to_owned());
            if ctx.strict {
                return Err(diagnostic.into());
            }
            ctx.warn(diagnostic);
        }
    }
    Ok(Document {
        root,
        has_tokens,
        lines,
    })
}

struct BlockReader<'a, 'r, 'w> {
    cursor: Cursor<'a, 'r>,
    ctx: &'r mut Reader<'w>,
}

fn is_literal_header(text: &str) -> bool {
    text == "|" || text == "|-"
}

fn is_folded_header(text: &str) -> bool {
    text == ">" || text == ">-"
}

/// §5.1 step 1. Consume trivia without changing the owner of the next line.
fn peek<'a, 'r>(state: &mut BlockReader<'a, 'r, '_>) -> Result<Option<&'r Line<'a>>, LimaError> {
    let lines = state.cursor.lines;
    while let Some(line) = lines.get(state.cursor.line_index) {
        let first = line.content_start;
        if first < line.text.len() && look_ahead(line.text, first) != Some(b'#') {
            if look_ahead(line.text, line.indent) != Some(b'\t') {
                return Ok(Some(line));
            }
            let detail = format!("U+0009 in indentation: {}", quote_preview(trim(line.text)));
            let hint = Extra::hint("Indent with spaces");
            recover(
                state.ctx,
                LimaDiagnosticCode::InvalidIndentation,
                line.number,
                &detail,
                hint,
            )?;
        }
        state.cursor.line_index += 1;
    }
    Ok(None)
}

/// A collection while its block is read: its node number and the members so far.
enum Collection<'a> {
    Mapping(u32, Entries<'a>),
    Sequence(u32, Vec<NodeRef<'a>>),
}

/// §5.1 steps 4–5: a block at base `base`. Unless a parent is given, its first member fixes its kind. `name` is
/// the key that takes the block as its value. The root has none.
struct Block<'a> {
    base: usize,
    parent: Option<Collection<'a>>,
    compact: bool,
    name: Option<Text<'a>>,
}

/// §5.1 step 3. The first key's physical offset owns object-item siblings, including after that first key takes a
/// child or compact sequence. `indent` is the offset of the item's dash.
struct ObjectItem<'a> {
    indent: usize,
    column: usize,
    id: u32,
    parent: Entries<'a>,
}

/// An open structure. The reference reads a nested structure by calling itself. The document byte limit (§7)
/// allows a few hundred levels, and §2 checks the depth only after the whole document is read, so here the open
/// structures form a stack of their own, innermost last, whose depth follows the document and not the thread's
/// stack.
enum Frame<'a> {
    Block(Block<'a>),
    ObjectItem(ObjectItem<'a>),
}

impl<'a> Block<'a> {
    /// The block's sequence, which an undecided block becomes. None for a mapping.
    fn sequence(&mut self, nodes: &mut Nodes) -> Option<&mut Vec<NodeRef<'a>>> {
        match self
            .parent
            .get_or_insert_with(|| Collection::Sequence(nodes.next_id(), Vec::new()))
        {
            Collection::Sequence(_, items) => Some(items),
            Collection::Mapping(..) => None,
        }
    }

    /// The block's mapping, which an undecided block becomes. None for a sequence.
    fn mapping(&mut self, nodes: &mut Nodes) -> Option<&mut Entries<'a>> {
        match self
            .parent
            .get_or_insert_with(|| Collection::Mapping(nodes.next_id(), Entries::default()))
        {
            Collection::Mapping(_, entries) => Some(entries),
            Collection::Sequence(..) => None,
        }
    }

    /// Read the next line if the block owns it. A line it does not own is left for the enclosing structure.
    fn read(
        &mut self,
        state: &mut BlockReader<'a, '_, '_>,
        opened: &mut Vec<Frame<'a>>,
    ) -> Result<bool, LimaError> {
        let base = self.base;
        let Some(line) = peek(state)? else {
            return Ok(false);
        };
        let is_item = dash(line.text, line.indent);
        if line.indent < base || self.compact && line.indent == base && !is_item {
            return Ok(false);
        }
        state.cursor.line_index += 1;
        if line.indent > base {
            skipped(state.ctx, line, false, None)?;
        } else if is_item {
            match self.sequence(&mut state.ctx.nodes) {
                Some(items) => items.extend(item(state, line, opened)?),
                None => skipped(state.ctx, line, base == 0, None)?,
            }
        } else {
            check_dash_gap(line.text, line.indent, state.ctx, line.number)?;
            if matches!(self.parent, Some(Collection::Sequence(..))) {
                skipped(state.ctx, line, false, None)?;
            } else if let Some(key) = mapping_member(state, line)? {
                if let Some(entries) = self.mapping(&mut state.ctx.nodes) {
                    opened
                        .extend(entry(state, entries, &key, line, line.indent)?.map(Frame::Block));
                }
            }
        }
        Ok(true)
    }
}

impl<'a> ObjectItem<'a> {
    fn read(
        &mut self,
        state: &mut BlockReader<'a, '_, '_>,
        opened: &mut Vec<Frame<'a>>,
    ) -> Result<bool, LimaError> {
        let Some(next) = peek(state)?.filter(|next| next.indent > self.indent) else {
            return Ok(false);
        };
        state.cursor.line_index += 1;
        if next.indent == self.column && !dash(next.text, next.indent) {
            if let Some(key) = mapping_member(state, next)? {
                opened.extend(
                    entry(state, &mut self.parent, &key, next, next.indent)?.map(Frame::Block),
                );
            }
            return Ok(true);
        }
        skipped(state.ctx, next, false, None)?;
        Ok(next.indent >= self.column)
    }
}

impl<'a> Frame<'a> {
    fn read(
        &mut self,
        state: &mut BlockReader<'a, '_, '_>,
        opened: &mut Vec<Frame<'a>>,
    ) -> Result<bool, LimaError> {
        match self {
            Self::Block(block) => block.read(state, opened),
            Self::ObjectItem(item) => item.read(state, opened),
        }
    }

    /// The value of the closed structure, and for the value of a member its key.
    fn close(self, nodes: &mut Nodes) -> (Option<Text<'a>>, NodeRef<'a>) {
        match self {
            Self::Block(Block {
                parent: Some(Collection::Mapping(id, entries)),
                name,
                ..
            }) => (name, Node::mapping(id, entries)),
            Self::Block(Block {
                parent: Some(Collection::Sequence(id, items)),
                name,
                ..
            }) => (name, Node::array(id, items)),
            Self::Block(Block {
                parent: None, name, ..
            }) => (name, nodes.nil()),
            Self::ObjectItem(ObjectItem { id, parent, .. }) => (None, Node::mapping(id, parent)),
        }
    }

    /// Take the value of the structure that closed above this one: the member this one's entry opened, or the
    /// object item of its sequence.
    fn accept(&mut self, name: Option<Text<'a>>, value: NodeRef<'a>) {
        match (self, name) {
            (
                Self::Block(Block {
                    parent: Some(Collection::Mapping(_, entries)),
                    ..
                }),
                Some(name),
            )
            | (
                Self::ObjectItem(ObjectItem {
                    parent: entries, ..
                }),
                Some(name),
            ) => entries.insert(name, value),
            (
                Self::Block(Block {
                    parent: Some(Collection::Sequence(_, items)),
                    ..
                }),
                None,
            ) => items.push(value),
            _ => unreachable!("a structure closes into the member or the item that opened it"),
        }
    }
}

/// §5.1. Each turn the innermost structure reads the next line it owns, opening a frame for a nested structure.
/// When a line closes it, it hands its value to its owner, which then retries that line.
fn read_structures<'a>(
    state: &mut BlockReader<'a, '_, '_>,
    root: u32,
) -> Result<NodeRef<'a>, LimaError> {
    let root = Collection::Mapping(root, Entries::default());
    let mut stack = vec![Frame::Block(Block {
        base: 0,
        parent: Some(root),
        compact: false,
        name: None,
    })];
    let mut opened = Vec::new();
    loop {
        let reading = match stack.last_mut() {
            Some(frame) => frame.read(state, &mut opened)?,
            None => false,
        };
        if reading {
            stack.append(&mut opened);
            continue;
        }
        let Some(closed) = stack.pop() else {
            unreachable!("the root closes last")
        };
        let (name, value) = closed.close(&mut state.ctx.nodes);
        match stack.last_mut() {
            Some(owner) => owner.accept(name, value),
            None => return Ok(value),
        }
    }
}

/// Read the value of an entry and add the member to `parent`, or return the block that reads its value.
fn entry<'a>(
    state: &mut BlockReader<'a, '_, '_>,
    parent: &mut Entries<'a>,
    key: &Key<'a>,
    line: &Line<'a>,
    column: usize,
) -> Result<Option<Block<'a>>, LimaError> {
    let ctx = &mut *state.ctx;
    let text = line.text;
    let name = member_name(text, key, parent, ctx, line.number)?;
    let start = skip_padding(text, key.colon + 1, text.len());
    let scan = scan_inline(line, start, ctx, start)?;
    let spelling = &text[start..scan.end];
    let value = if is_literal_header(spelling) {
        if scan.has_comment {
            let detail = "comment after block scalar header";
            recover(
                ctx,
                LimaDiagnosticCode::UnsupportedYaml,
                line.number,
                detail,
                Extra::hint(BLOCK_SCALAR_HINT),
            )?;
            plain(ctx, line, start, scan.end)?
        } else {
            literal_scalar(&mut state.cursor, column, line, ctx, spelling)?
        }
    } else if is_folded_header(spelling) && !scan.has_comment {
        // §4.1 step 1. YAML defines the folded body. Where YAML rejects it, the header is the scalar of §6 step 1.
        match folded_scalar(&mut state.cursor, column, line, ctx, spelling)? {
            Some(value) => value,
            None => read_inline(ctx, line, &scan)?,
        }
    } else if scan.start < scan.end {
        read_inline(ctx, line, &scan)?
    } else {
        let next = peek(state)?;
        let nodes = &mut state.ctx.nodes;
        match next {
            Some(next) if next.indent > column => {
                return Ok(Some(Block {
                    base: next.indent,
                    parent: None,
                    compact: false,
                    name: Some(name),
                }));
            }
            Some(next) if next.indent == column && dash(next.text, column) => {
                let parent = Some(Collection::Sequence(nodes.next_id(), Vec::new()));
                return Ok(Some(Block {
                    base: column,
                    parent,
                    compact: true,
                    name: Some(name),
                }));
            }
            _ => nodes.nil(),
        }
    };
    parent.insert(name, value);
    Ok(None)
}

fn skipped(
    ctx: &mut Reader<'_>,
    line: &Line<'_>,
    unrecognised: bool,
    key: Option<&Key<'_>>,
) -> Result<(), LimaError> {
    let spelling = quote_preview(trim(line.text));
    let candidate = &line.text[line.indent..];
    if unrecognised {
        let hint = key_hint(key.map_or(candidate, |key| key.spelling), key.is_some());
        let detail = format!("unrecognised line: {spelling}");
        let extra = Extra {
            key: None,
            hint: hint.as_deref(),
        };
        recover(
            ctx,
            LimaDiagnosticCode::UnrecognizedLine,
            line.number,
            &detail,
            extra,
        )
    } else {
        let hint = key_hint(candidate, false);
        let hint = hint
            .as_deref()
            .unwrap_or("Use a mapping key with | or |- for multiline text");
        let detail = format!("unexpected indentation: {spelling}");
        recover(
            ctx,
            LimaDiagnosticCode::InvalidIndentation,
            line.number,
            &detail,
            Extra::hint(hint),
        )
    }
}

/// At an accepted mapping offset an invalid candidate and an ordinary non-member have distinct diagnostics. Neither
/// fixes an undecided kind: this returns the key of a member, and its caller then reads the entry into the mapping.
fn mapping_member<'a>(
    state: &mut BlockReader<'a, '_, '_>,
    line: &Line<'a>,
) -> Result<Option<Key<'a>>, LimaError> {
    let ctx = &mut *state.ctx;
    let text = line.text;
    if explicit_key(text, line.indent, text.len(), ctx, line.number)? {
        return Ok(None);
    }
    let key_start = skip_space(text, line.indent, text.len());
    let key = if line.indent == 0 {
        line.top_key.clone()
    } else {
        block_key(text, key_start, line.indent)
    };
    let valid = match &key {
        Some(key) => {
            check_padding(&text[line.indent..key_start], ctx, line.number)?;
            check_key(text, key, ctx, line.number)?
        }
        None => false,
    };
    if !valid {
        let unrecognised =
            line.indent == 0 || key.is_some() || quote(look_ahead(text, line.indent));
        skipped(ctx, line, unrecognised, key.as_ref())?;
        return Ok(None);
    }
    Ok(key)
}

/// §5.1 step 3. Open the object item whose first key stands on the dash's line. Its siblings follow at that key's
/// offset.
fn object_item<'a>(
    state: &mut BlockReader<'a, '_, '_>,
    line: &Line<'a>,
    first_key: &Key<'a>,
    opened: &mut Vec<Frame<'a>>,
) -> Result<(), LimaError> {
    let id = state.ctx.nodes.next_id();
    let mut parent = Entries::default();
    let column = code_point_count(&line.text[..first_key.start]);
    let child = entry(state, &mut parent, first_key, line, column)?;
    opened.push(Frame::ObjectItem(ObjectItem {
        indent: line.indent,
        column,
        id,
        parent,
    }));
    opened.extend(child.map(Frame::Block));
    Ok(())
}

/// §5.2. A second dash owns its skipped body. A single bare dash owns none. Returns the item's value, or none for
/// an object item, whose frame adds its mapping to the sequence when it closes.
fn item<'a>(
    state: &mut BlockReader<'a, '_, '_>,
    line: &Line<'a>,
    opened: &mut Vec<Frame<'a>>,
) -> Result<Option<NodeRef<'a>>, LimaError> {
    let ctx = &mut *state.ctx;
    let text = line.text;
    let start = skip_padding(text, line.indent + 1, text.len());
    if start == text.len() {
        return Ok(Some(ctx.nodes.nil()));
    }
    let opener = look_ahead(text, start);
    if matches!(opener, Some(b'[' | b'{')) {
        let scan = scan_inline(line, start, ctx, start)?;
        if opener != Some(b'[') || !scan.closes_at_end(start) {
            return read_inline(ctx, line, &scan).map(Some);
        }
        let detail = format!(
            "sequence inside block sequence: {}",
            quote_preview(&text[scan.start..scan.end])
        );
        recover(
            ctx,
            LimaDiagnosticCode::InvalidFlowSyntax,
            line.number,
            &detail,
            Extra::default(),
        )?;
        return Ok(Some(ctx.nodes.nil()));
    }
    check_dash_gap(text, start, ctx, line.number)?;
    if dash(text, start) {
        let detail = format!("nested block sequence: {}", quote_preview(trim(text)));
        recover(
            ctx,
            LimaDiagnosticCode::InvalidIndentation,
            line.number,
            &detail,
            Extra::default(),
        )?;
        while peek(state)?.is_some_and(|next| next.indent > line.indent) {
            state.cursor.line_index += 1;
        }
        return Ok(Some(state.ctx.nodes.nil()));
    }
    let key_start = skip_space(text, start, text.len());
    if let Some(key) = block_key(text, key_start, start) {
        check_padding(&text[start..key_start], ctx, line.number)?;
        if !explicit_key(text, start, text.len(), ctx, line.number)? {
            if check_key(text, &key, ctx, line.number)? {
                object_item(state, line, &key, opened)?;
                return Ok(None);
            }
            let detail = format!(
                "invalid key in sequence item: {}",
                quote_preview(trim(text))
            );
            let hint = key_hint(key.spelling, true);
            let extra = Extra {
                key: None,
                hint: hint.as_deref(),
            };
            recover(
                ctx,
                LimaDiagnosticCode::UnrecognizedLine,
                line.number,
                &detail,
                extra,
            )?;
        }
        let scan = scan_inline(line, start, ctx, key_start)?;
        return plain(ctx, line, scan.start, scan.end).map(Some);
    }
    let scan = scan_inline(line, start, ctx, start)?;
    if is_literal_header(&text[start..scan.end]) {
        let detail = format!(
            "bare block scalar in sequence item: {}",
            quote_preview(&text[line.indent..scan.end])
        );
        let hint = Extra::hint(
            "Put multiline text under a mapping key with | or |-, or quote a one-line string",
        );
        recover(
            ctx,
            LimaDiagnosticCode::UnsupportedYaml,
            line.number,
            &detail,
            hint,
        )?;
    }
    read_inline(ctx, line, &scan).map(Some)
}

/// §2 steps 5–6. Check depth and look for tokens on surviving members.
fn check_depth<'a>(
    value: &Node<'a>,
    level: usize,
    invalid: &mut Vec<Site<'a>>,
) -> Result<bool, LimaError> {
    if !value.is_collection() {
        let Kind::String { tokens, .. } = &value.kind else {
            return Ok(false);
        };
        invalid.extend(
            tokens
                .iter()
                .filter(|token| token.kind == TokenKind::Invalid)
                .map(|token| token.site),
        );
        return Ok(!tokens.is_empty());
    }
    if level > DEPTH {
        return Err(limit("container depth", DEPTH, 1, None));
    }
    let mut has_tokens = false;
    for child in value.children() {
        if check_depth(child, level + 1, invalid)? {
            has_tokens = true;
        }
    }
    Ok(has_tokens)
}
