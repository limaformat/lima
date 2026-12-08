//! §4. Inline values: scalars, quoted text and flow collections on one line.

use std::collections::BTreeMap;

use crate::chars::{
    comment_start, look_ahead, next_code_point, padding, skip_padding, skip_space, starts_comment,
    trim_end, trim_padding, CommentScan,
};
use crate::document::Line;
use crate::errors::{
    check_padding, line_message, quote_preview, recover, Diagnostic, Extra, LimaDiagnosticCode,
    LimaError,
};
use crate::keys::{
    check_key, decode, explicit_key, key_at, key_hint, member_name, quote, quote_end, separator,
    Key,
};
use crate::limits::{limit, too_long, STRING_LENGTH};
use crate::reader::{plain, Reader};
use crate::scalars::{convert, BLOCK_SCALAR_HINT};
use crate::value::{Entries, Kind, Node, NodeRef};

struct Item {
    start: usize,
    end: usize,
    colon: Option<usize>,
}

struct Frame {
    close: Option<usize>,
    closer: u8,
    collection: bool,
    at_start: bool,
    item_start: usize,
    colon: Option<usize>,
    items: Vec<Item>,
}

/// The collections of a matched value by the offset of their opener, and the value's comment boundary.
struct Flow {
    frames: BTreeMap<usize, Frame>,
    end: usize,
}

/// The extent of an inline value and what its scan found.
pub(crate) struct Scan {
    pub start: usize,
    pub end: usize,
    flow: Option<Flow>,
    pub has_comment: bool,
}

impl Scan {
    /// Whether the collection opened at `opener` closes at the value's last character.
    pub fn closes_at_end(&self, opener: usize) -> bool {
        let frame = self.flow.as_ref().and_then(|flow| flow.frames.get(&opener));
        frame.is_some_and(|frame| frame.close.is_some_and(|close| close + 1 == self.end))
    }
}

/// §4.1 step 4. Trimming removes padding only. Other whitespace at the edge is reported and stays text (§1).
fn value_end(
    text: &str,
    start: usize,
    end: usize,
    ctx: &mut Reader<'_>,
    line: usize,
) -> Result<usize, LimaError> {
    let last = trim_padding(text, start, end);
    check_padding(&text[trim_end(text, start, last)..last], ctx, line)?;
    Ok(last)
}

/// §4.1. Only a leading quote or flow opener can protect a hash in a value. A caller that has already diagnosed
/// leading whitespace passes the end of that run as `checked`.
pub(crate) fn scan_inline(
    line: &Line<'_>,
    start: usize,
    ctx: &mut Reader<'_>,
    checked: usize,
) -> Result<Scan, LimaError> {
    let text = line.text;
    let mut scan = CommentScan::new(start);
    check_padding(
        &text[checked..skip_space(text, checked, text.len())],
        ctx,
        line.number,
    )?;
    let opener = look_ahead(text, start);
    let (flow, end) = if matches!(opener, Some(b'[' | b'{')) {
        let flow = match_collection(text, start, &mut scan, !ctx.strict);
        let end = flow.end;
        (Some(flow), end)
    } else {
        // An unclosed quote runs to the line end, so no hash follows it.
        let from = if quote(opener) {
            quote_end(text, start, text.len()) + 1
        } else {
            start
        };
        (None, comment_start(text, &mut scan, from))
    };
    // Whitespace other than padding before a hash, in the order the scan met it.
    for offset in scan.wide {
        check_padding(
            &text[offset..next_code_point(text, offset)],
            ctx,
            line.number,
        )?;
    }
    let has_comment = end < text.len();
    Ok(Scan {
        start,
        end: value_end(text, start, end, ctx, line.number)?,
        flow,
        has_comment,
    })
}

fn open(text: &str, i: usize, collection: bool) -> (usize, Frame) {
    let closer = if look_ahead(text, i) == Some(b'[') {
        b']'
    } else {
        b'}'
    };
    let frame = Frame {
        close: None,
        closer,
        collection,
        at_start: collection,
        item_start: i + 1,
        colon: None,
        items: Vec::new(),
    };
    (i, frame)
}

/// §4.2. Match once, recording each collection's item and separator boundaries, and find the comment boundary.
/// Balancing pairs inside plain text never introduce item starts. After the outer close, a mismatched closer or the
/// line end, the rest of the line is plain text. On recovery the value of a pair in a sequence can start with a
/// quote. Every structural character is ASCII, so the match steps through bytes.
fn match_collection(text: &str, start: usize, scan: &mut CommentScan, pair_values: bool) -> Flow {
    let bytes = text.as_bytes();
    let mut frames = BTreeMap::new();
    let mut stack = vec![open(text, start, true)];
    let mut comment = None;
    let mut i = start + 1;
    while i < bytes.len() {
        let c = bytes[i];
        if padding(text, i) {
            i += 1;
            continue;
        }
        if c == b'#' && starts_comment(text, scan, i) {
            comment = Some(i);
            break;
        }
        let Some((_, top)) = stack.last_mut() else {
            break;
        };
        let at_start = top.at_start;
        top.at_start = false;
        if at_start && quote(Some(c)) {
            i = quote_end(text, i, text.len());
            if i == text.len() {
                break;
            }
        } else if c == b'[' || c == b'{' {
            // A collection starts a sequence item or follows a mapping member's separator.
            let collection = at_start && (top.closer == b']') == top.colon.is_none();
            stack.push(open(text, i, collection));
        } else if c == b']' || c == b'}' {
            if c != top.closer {
                break;
            }
            top.close = Some(i);
            if top.collection {
                top.items.push(Item {
                    start: top.item_start,
                    end: i,
                    colon: top.colon,
                });
            }
            if let Some((opener, frame)) = stack.pop().filter(|(_, frame)| frame.collection) {
                frames.insert(opener, frame);
            }
            if stack.is_empty() {
                break;
            }
        } else if top.collection && c == b',' {
            top.items.push(Item {
                start: top.item_start,
                end: i,
                colon: top.colon,
            });
            top.item_start = i + 1;
            top.colon = None;
            top.at_start = true;
        } else if top.collection && c == b':' && top.colon.is_none() {
            if separator(text, i) {
                top.colon = Some(i);
                top.at_start = top.closer == b'}' || pair_values;
            } else if top.closer == b']'
                && matches!(
                    look_ahead(text, i + 1),
                    Some(b',' | b'[' | b']' | b'{' | b'}')
                )
            {
                top.colon = Some(i);
            }
        }
        i += 1;
    }
    let end = comment.unwrap_or_else(|| comment_start(text, scan, i));
    // A collection left open has no close.
    frames.extend(stack.into_iter().filter(|(_, frame)| frame.collection));
    Flow { frames, end }
}

struct FlowReader<'a, 'r, 'w> {
    ctx: &'r mut Reader<'w>,
    line: &'r Line<'a>,
    scan: &'r Scan,
}

fn read<'a>(
    state: &mut FlowReader<'a, '_, '_>,
    start: usize,
    end: usize,
    level: usize,
    mapping_allowed: bool,
) -> Result<NodeRef<'a>, LimaError> {
    let (line, scan) = (state.line, state.scan);
    let ctx = &mut *state.ctx;
    let text = line.text;
    if start == end {
        return Ok(ctx.nodes.nil());
    }
    if quote(look_ahead(text, start)) {
        let close = quote_end(text, start, end);
        if close + 1 != end {
            let problem = if close == end {
                "unclosed quoted value"
            } else {
                "text after closing quote"
            };
            let detail = format!("{problem}: {}", quote_preview(&text[start..end]));
            let hint =
                Extra::hint("Close quoted values on the same line. Use a mapping key with | or |- for multiline text");
            recover(
                ctx,
                LimaDiagnosticCode::InvalidQuote,
                line.number,
                &detail,
                hint,
            )?;
            return plain(ctx, line, start, end);
        }
        let value = decode(text, start, close, ctx, line.number)?;
        if too_long(&value, STRING_LENGTH) {
            return Err(limit(
                "string length",
                STRING_LENGTH,
                line.number,
                Some(&text[start..end]),
            ));
        }
        return Ok(ctx.nodes.node(Kind::String {
            value: value.into(),
            tokens: Vec::new(),
        }));
    }
    let Some(frame) = scan.flow.as_ref().and_then(|flow| flow.frames.get(&start)) else {
        let spelling = &text[start..end];
        if explicit_key(text, start, end, ctx, line.number)? {
            return plain(ctx, line, start, end);
        }
        if level > 0 && (spelling == "|" || spelling == "|-") {
            let detail = "block scalar header in flow collection";
            recover(
                ctx,
                LimaDiagnosticCode::UnsupportedYaml,
                line.number,
                detail,
                Extra::hint(BLOCK_SCALAR_HINT),
            )?;
        }
        return match convert(spelling, ctx, line.number)? {
            Some(value) => Ok(value),
            None => plain(ctx, line, start, end),
        };
    };
    if frame.close != Some(end - 1) {
        let spelling = quote_preview(&text[start..end]);
        let (detail, hint) = if frame.close.is_none() {
            (
                format!("unclosed or mismatched flow collection: {spelling}"),
                "Close the collection on the same line. For multiple lines, use dash items or indented mapping entries",
            )
        } else {
            (
                format!("text after closing flow collection: {spelling}"),
                "Quote the entire value to keep the trailing text",
            )
        };
        recover(
            ctx,
            LimaDiagnosticCode::InvalidFlowSyntax,
            line.number,
            &detail,
            Extra::hint(hint),
        )?;
        return plain(ctx, line, start, end);
    }
    read_collection(state, frame, start, end, level, mapping_allowed)
}

/// §4.2 steps 5–6. Read the value after a valid key's separator and add the member. A caller that has already
/// checked the item's trailing edge passes the trimmed end.
fn read_member<'a>(
    state: &mut FlowReader<'a, '_, '_>,
    parent: &mut Entries<'a>,
    key: &Key<'a>,
    item: &Item,
    level: usize,
    checked_end: Option<usize>,
) -> Result<(), LimaError> {
    let line = state.line;
    let ctx = &mut *state.ctx;
    let text = line.text;
    let name = member_name(text, key, parent, ctx, line.number)?;
    let bound = checked_end.unwrap_or(item.end);
    let start = skip_padding(text, key.colon + 1, bound);
    let leading = skip_space(text, start, trim_padding(text, start, bound));
    check_padding(&text[start..leading], ctx, line.number)?;
    let end = match checked_end {
        Some(end) => end,
        None => value_end(text, start, bound, ctx, line.number)?,
    };
    let child = read(state, start, end, level + 1, false)?;
    parent.insert(name, child);
    Ok(())
}

/// §4.2 step 5. On recovery, a sequence item with a valid key, Lima's separator and no collection as its value is
/// the mapping YAML reads: that one pair. Its key and value are read as any member's. Any other item stays text.
fn read_pair<'a>(
    state: &mut FlowReader<'a, '_, '_>,
    item: &Item,
    colon: usize,
    first: usize,
    key_start: usize,
    end: usize,
    level: usize,
) -> Result<Option<NodeRef<'a>>, LimaError> {
    let line = state.line;
    let text = line.text;
    let key = key_at(text, key_start, colon, first);
    let opener = look_ahead(text, skip_padding(text, colon + 1, end));
    if !separator(text, colon) || !key.valid || matches!(opener, Some(b'[' | b'{')) {
        return Ok(None);
    }
    check_key(text, &key, state.ctx, line.number)?;
    let id = state.ctx.nodes.next_id();
    let mut pair = Entries::default();
    read_member(state, &mut pair, &key, item, level, Some(end))?;
    Ok(Some(Node::mapping(id, pair)))
}

/// §4.2 steps 4–6. Read members of the matched frame in source order.
fn read_collection<'a>(
    state: &mut FlowReader<'a, '_, '_>,
    frame: &Frame,
    start: usize,
    end: usize,
    level: usize,
    mapping_allowed: bool,
) -> Result<NodeRef<'a>, LimaError> {
    let line = state.line;
    let text = line.text;
    let is_map = frame.closer == b'}';
    if level > 0 && !(mapping_allowed && is_map) {
        let detail = format!(
            "forbidden nested collection: {}",
            quote_preview(&text[start..end])
        );
        let message = line_message(line.number, &detail, None);
        return Err(Diagnostic::at_line(
            LimaDiagnosticCode::InvalidFlowSyntax,
            line.number,
            message,
        )
        .into());
    }
    let id = state.ctx.nodes.next_id();
    // One of the two is filled, as the closer decides.
    let mut entries = Entries::default();
    let mut items = Vec::new();
    let mut collection_spelling = None;
    for item in &frame.items {
        let ctx = &mut *state.ctx;
        let first = skip_padding(text, item.start, item.end);
        let last = trim_padding(text, first, item.end);
        let key_start = skip_space(text, first, last);
        check_padding(&text[first..key_start], ctx, line.number)?;
        if first == last {
            if frame.items.len() > 1 {
                let trailing = frame.close == Some(item.end);
                let problem = if trailing {
                    "trailing comma"
                } else {
                    "empty flow item"
                };
                let spelling =
                    collection_spelling.get_or_insert_with(|| quote_preview(&text[start..end]));
                let detail = format!("{problem} in {spelling}");
                recover(
                    ctx,
                    LimaDiagnosticCode::InvalidFlowSyntax,
                    line.number,
                    &detail,
                    Extra::default(),
                )?;
                if !is_map && !trailing {
                    items.push(ctx.nodes.nil());
                }
            }
            continue;
        }
        if is_map {
            let explicit = explicit_key(text, first, last, ctx, line.number)?;
            let Some(colon) = item.colon else {
                // The item's trailing edge is checked before the whole mapping becomes text.
                value_end(text, first, item.end, ctx, line.number)?;
                if !explicit {
                    let detail = format!(
                        "missing flow mapping separator: {}",
                        quote_preview(&text[first..last])
                    );
                    recover(
                        ctx,
                        LimaDiagnosticCode::InvalidFlowSyntax,
                        line.number,
                        &detail,
                        Extra::default(),
                    )?;
                }
                return plain(ctx, line, start, end);
            };
            if explicit {
                continue;
            }
            let key = key_at(text, key_start, colon, first);
            if !check_key(text, &key, ctx, line.number)? {
                let detail = format!("invalid flow mapping key: {}", quote_preview(key.spelling));
                let hint = key_hint(key.spelling, true);
                let extra = Extra {
                    key: None,
                    hint: hint.as_deref(),
                };
                recover(
                    ctx,
                    LimaDiagnosticCode::InvalidFlowSyntax,
                    line.number,
                    &detail,
                    extra,
                )?;
                continue;
            }
            read_member(state, &mut entries, &key, item, level, None)?;
        } else {
            let end = value_end(text, first, item.end, ctx, line.number)?;
            let child = match item.colon {
                Some(colon) => {
                    let explicit = explicit_key(text, first, last, ctx, line.number)?;
                    if !explicit {
                        let detail = "implicit mapping in flow sequence";
                        let hint = Extra::hint("Quote the item or write {key: value}");
                        recover(
                            ctx,
                            LimaDiagnosticCode::InvalidFlowSyntax,
                            line.number,
                            detail,
                            hint,
                        )?;
                    }
                    let pair = if explicit {
                        None
                    } else {
                        read_pair(state, item, colon, first, key_start, end, level)?
                    };
                    match pair {
                        Some(pair) => pair,
                        None => plain(state.ctx, line, first, end)?,
                    }
                }
                None => read(state, first, end, level + 1, true)?,
            };
            items.push(child);
        }
    }
    Ok(if is_map {
        Node::mapping(id, entries)
    } else {
        Node::array(id, items)
    })
}

pub(crate) fn read_inline<'a>(
    ctx: &mut Reader<'_>,
    line: &Line<'a>,
    scan: &Scan,
) -> Result<NodeRef<'a>, LimaError> {
    let mut state = FlowReader { ctx, line, scan };
    read(&mut state, scan.start, scan.end, 0, false)
}
