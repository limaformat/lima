//! The crate behind the probe protocol of the corpus runner (corpus/lima-2/protocol.md).
//!
//! Reads one JSON request per line on standard input and writes one JSON response per line on standard output.

use std::collections::{BTreeMap, HashSet};
use std::io::{self, BufRead, Write};
use std::panic::{self, AssertUnwindSafe};
use std::sync::Mutex;

use lima::{
    parse, parse_core, split_front_matter, CoreOptions, Diagnostic, FrontMatterSplit, Instant, LimaError, Mapping,
    ParseMode, ParseOptions, Value,
};
use serde_json::{json, Map, Number, Value as Json};

#[path = "probe/writer.rs"]
mod writer;

const NO_ACCESSORS: &str = "a field of a Rust struct is a value, without accessors or property attributes";
const DENSE_SEQUENCES: &str = "a Vec has no holes, accessors or extra properties";
const STRING_KEYS: &str = "the keys of a Rust mapping are strings";
const TYPED: &str = "the Rust compiler rejects a value of another type";

/// The options of a call as the request gives them. A field the request leaves out keeps its default.
#[derive(Default)]
struct Supplied {
    /// Whether the mode the request names is Core.
    core: Option<bool>,
    partials: Option<Mapping>,
    strict: Option<bool>,
}

fn partials(members: impl IntoIterator<Item = (&'static str, Value)>) -> Supplied {
    let partials = members.into_iter().map(|(name, value)| (name.to_owned(), value)).collect();
    Supplied { partials: Some(partials), ..Supplied::default() }
}

fn mapping(members: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Mapping(members.into_iter().map(|(name, value)| (name.to_owned(), value)).collect())
}

/// The corpus's named JavaScript fixtures (corpus/lima-2/README.md) as Rust calls, or the reason Rust cannot
/// express the call. A JavaScript number is a float, an omitted or undefined option keeps its default, and a
/// shared host value is its value at each occurrence, as a Rust value owns its members.
fn host_options(expression: &str) -> Option<Result<Supplied, &'static str>> {
    Some(match expression {
        "null" | "undefined" => Ok(Supplied::default()),
        "{mode: \"core\", partials: undefined}" => Ok(Supplied { core: Some(true), ..Supplied::default() }),
        "{mode: \"references\", partials: undefined}" => Ok(Supplied { core: Some(false), ..Supplied::default() }),
        "shared-partial" => {
            let shared = mapping([("text", Value::from("${x}"))]);
            Ok(partials([("p", Value::Sequence(vec![shared.clone(), shared]))]))
        }
        "partial-shared-node-budget" => {
            let child = Value::Sequence(vec![Value::Float(0.0); 2047]);
            Ok(partials([("p", mapping([("a", child.clone()), ("b", child)]))]))
        }
        "partial-nested-beyond-wire-depth" => {
            Ok(partials([("p", (0..43).fold(Value::Float(0.0), |inner, _| mapping([("k", inner)])))]))
        }
        "[]" | "new (class Options {})()" => Err("the options of a Rust call are a struct of the options type"),
        "{partials: {p: new Date(-100)}}" => Err("an Instant holds whole seconds, so it has no fraction to round down"),
        "{partials: {[Symbol()]: 0}}" | "{partials: {p: {[Symbol()]: 0}}}" => Err(STRING_KEYS),
        "partial-cycle" => Err("a Rust value owns its members, so none contains itself"),
        "{get strict() { return false }}"
        | "{get partials() { return {} }}"
        | "Object.defineProperty({}, \"strict\", {value: false})" => Err(NO_ACCESSORS),
        "partial-root-accessor" => Err("a Rust mapping has no accessors"),
        "partial-structural-mapping" => Err("a Rust mapping has no inherited or non-enumerable members"),
        "partial-undefined" => Err("Rust has no undefined value"),
        "{partials: {p: Array(1)}}"
        | "partial-hole-at-node-limit"
        | "partial-array-symbol-and-hole"
        | "partial-array-accessor"
        | "partial-array-properties" => Err(DENSE_SEQUENCES),
        _ => return None,
    })
}

const HOST_EXPRESSIONS: [&str; 24] = [
    "null",
    "undefined",
    "[]",
    "new (class Options {})()",
    "{mode: \"core\", partials: undefined}",
    "{mode: \"references\", partials: undefined}",
    "{partials: {p: new Date(-100)}}",
    "{partials: {[Symbol()]: 0}}",
    "{partials: {p: {[Symbol()]: 0}}}",
    "partial-cycle",
    "shared-partial",
    "partial-shared-node-budget",
    "partial-nested-beyond-wire-depth",
    "{get strict() { return false }}",
    "{get partials() { return {} }}",
    "Object.defineProperty({}, \"strict\", {value: false})",
    "partial-root-accessor",
    "partial-structural-mapping",
    "partial-undefined",
    "{partials: {p: Array(1)}}",
    "partial-hole-at-node-limit",
    "partial-array-symbol-and-hole",
    "partial-array-accessor",
    "partial-array-properties",
];

/// JavaScript's exceptional numbers as floats.
fn host_number(name: &str) -> Option<f64> {
    Some(match name {
        "nan" => f64::NAN,
        "infinity" => f64::INFINITY,
        "-infinity" => f64::NEG_INFINITY,
        "-0" => -0.0,
        _ => return None,
    })
}

/// JavaScript's exceptional dates as instants: the first second of the year 0 and of the year 10000. An invalid
/// date has no Rust form, since every count of seconds is a time.
fn host_date(name: &str) -> Option<Instant> {
    Some(match name {
        "year-underflow" => Instant { epoch_seconds: seconds_of(0, 1, 1, 0) },
        "year-overflow" => Instant { epoch_seconds: seconds_of(10000, 1, 1, 0) },
        _ => return None,
    })
}

/// What this binding can express, by the protocol's feature names: true, or the reason it cannot.
fn capabilities() -> Json {
    let mut features = Map::new();
    let mut declare = |feature: String, reason: Option<&str>| {
        features.insert(feature, reason.map_or(Json::Bool(true), |reason| Json::String(reason.to_owned())));
    };
    declare("bytes".to_owned(), None);
    declare("parseReferences".to_owned(), None);
    declare("lone-surrogate".to_owned(), Some("a Rust string holds Unicode scalar values only"));
    declare("null-text".to_owned(), Some("a Rust document is text or bytes, never null"));
    declare("splitFrontMatter".to_owned(), None);
    declare("stringifyCore".to_owned(), None);
    for (feature, reason) in writer::capabilities() {
        declare(feature, reason);
    }
    declare("unknown-option".to_owned(), Some("a Rust options struct has only its declared fields"));
    declare("inherited-option".to_owned(), Some("a Rust struct has no inherited members"));
    declare("invalid-mode".to_owned(), Some("ParseMode has only the two modes"));
    declare("core-partials".to_owned(), Some("ParseMode::Core holds no partials, only ParseMode::References does"));
    declare("null:strict".to_owned(), Some("a bool has no null"));
    declare("null:mode".to_owned(), Some("ParseMode has no null"));
    declare("null:partials".to_owned(), Some("None is the omitted partials in Rust"));
    declare("null:onWarning".to_owned(), Some("None is the omitted on_warning in Rust"));
    for option in ["strict", "mode", "partials", "onWarning"] {
        declare(format!("mistyped:{option}"), Some(TYPED));
    }
    for expression in HOST_EXPRESSIONS {
        let reason = host_options(expression).and_then(Result::err);
        declare(format!("host:{expression}"), reason);
    }
    for name in ["nan", "infinity", "-infinity", "-0"] {
        declare(format!("host-number:{name}"), None);
    }
    for name in ["year-underflow", "year-overflow"] {
        declare(format!("host-date:{name}"), None);
    }
    declare("host-date:invalid".to_owned(), Some("an Instant is a count of seconds, and every count is a time"));
    Json::Object(features)
}

fn is_leap(year: i64) -> bool {
    year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
}

fn days_in_year(year: i64) -> i64 {
    365 + i64::from(is_leap(year))
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        2 => 28 + i64::from(is_leap(year)),
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

// The probe converts instants on its own, by walking the calendar, so that the wire form checks the crate's
// arithmetic instead of repeating it.
fn seconds_of(year: i64, month: i64, day: i64, second_of_day: i64) -> i64 {
    let years: i64 =
        if year >= 1970 { (1970..year).map(days_in_year).sum() } else { -(year..1970).map(days_in_year).sum::<i64>() };
    let months: i64 = (1..month).map(|month| days_in_month(year, month)).sum();
    (years + months + day - 1) * 86400 + second_of_day
}

fn instant_seconds(text: &str) -> Result<i64, String> {
    let shape = "0000-00-00T00:00:00Z";
    let shaped = text.len() == shape.len()
        && text.bytes().zip(shape.bytes()).all(|(c, s)| if s == b'0' { c.is_ascii_digit() } else { c == s });
    if !shaped {
        return Err(format!("malformed instant {text:?}"));
    }
    let field = |start: usize, end: usize| text[start..end].parse::<i64>().map_err(|error| error.to_string());
    let second_of_day = field(11, 13)? * 3600 + field(14, 16)? * 60 + field(17, 19)?;
    Ok(seconds_of(field(0, 4)?, field(5, 7)?, field(8, 10)?, second_of_day))
}

fn instant_text(instant: Instant) -> Result<String, String> {
    let mut days = instant.epoch_seconds.div_euclid(86400);
    let second = instant.epoch_seconds.rem_euclid(86400);
    let mut year = 1970;
    while days < 0 {
        year -= 1;
        days += days_in_year(year);
    }
    while days >= days_in_year(year) {
        days -= days_in_year(year);
        year += 1;
    }
    let mut month = 1;
    while days >= days_in_month(year, month) {
        days -= days_in_month(year, month);
        month += 1;
    }
    if !(1..=9999).contains(&year) {
        return Err(format!("an instant of the year {year} in a result"));
    }
    let (hour, minute, second) = (second / 3600, second / 60 % 60, second % 60);
    Ok(format!("{year:04}-{month:02}-{:02}T{hour:02}:{minute:02}:{second:02}Z", days + 1))
}

/// The members of a JSON object, or an error that names what was expected.
fn object<'j>(value: &'j Json, what: &str) -> Result<&'j Map<String, Json>, String> {
    value.as_object().ok_or_else(|| format!("{what} must be an object"))
}

fn text_of<'j>(value: &'j Json, what: &str) -> Result<&'j str, String> {
    value.as_str().ok_or_else(|| format!("{what} must be a string"))
}

/// A tagged value of a request: its type and, for all but null, its value.
fn tagged<'j>(value: &'j Json, what: &str) -> Result<(&'j str, &'j Json), String> {
    let members = object(value, what)?;
    let kind = text_of(members.get("type").ok_or_else(|| format!("{what} has no type"))?, "a type")?;
    Ok((kind, members.get("value").unwrap_or(&Json::Null)))
}

/// A tagged string of a request. Text that is not well-formed has no Rust string, and the probe declares so.
fn host_string(value: &Json, what: &str) -> Result<String, String> {
    match tagged(value, what)? {
        ("string", text) => Ok(text_of(text, what)?.to_owned()),
        (kind, _) => Err(format!("{what} must be a string, found {kind}")),
    }
}

/// A tagged value of a request as a Rust value.
fn host_value(value: &Json) -> Result<Value, String> {
    let (kind, content) = tagged(value, "a value")?;
    Ok(match kind {
        "mapping" => Value::Mapping(host_mapping(content)?),
        "sequence" => {
            let items = content.as_array().ok_or("a sequence must be an array")?;
            Value::Sequence(items.iter().map(host_value).collect::<Result<_, _>>()?)
        }
        "string" => Value::from(text_of(content, "a string")?),
        "int" => {
            let digits = text_of(content, "an int")?;
            Value::Integer(digits.parse().map_err(|_| format!("malformed int {digits:?}"))?)
        }
        "float" => Value::Float(content.as_f64().ok_or("a float must be a number")?),
        "instant" => Value::Instant(Instant { epoch_seconds: instant_seconds(text_of(content, "an instant")?)? }),
        "bool" => Value::Boolean(content.as_bool().ok_or("a bool must be true or false")?),
        "null" => Value::Null,
        "host-number" => {
            let name = text_of(content, "a host number")?;
            Value::Float(host_number(name).ok_or_else(|| format!("unknown host number {name}"))?)
        }
        "host-date" => {
            let name = text_of(content, "a host date")?;
            Value::Instant(host_date(name).ok_or_else(|| format!("host date {name} is not declared"))?)
        }
        _ => return Err(format!("type {kind} is not declared")),
    })
}

/// The pairs of a tagged mapping as a Rust mapping.
fn host_mapping(pairs: &Json) -> Result<Mapping, String> {
    let mut members = BTreeMap::new();
    for pair in pairs.as_array().ok_or("a mapping must be an array of pairs")? {
        let [key, member] = pair.as_array().map(Vec::as_slice).unwrap_or_default() else {
            return Err("a mapping member must be a pair".to_owned());
        };
        if members.insert(host_string(key, "a key")?, host_value(member)?).is_some() {
            return Err("a mapping names a key twice".to_owned());
        }
    }
    Ok(members)
}

/// The options of a request, by their JavaScript names.
fn supplied_options(request: &Map<String, Json>) -> Result<Supplied, String> {
    if let Some(expression) = request.get("hostOptions") {
        let expression = text_of(expression, "hostOptions")?;
        return match host_options(expression) {
            Some(Ok(supplied)) => Ok(supplied),
            _ => Err(format!("host options {expression} are not declared")),
        };
    }
    let mut supplied = Supplied::default();
    let Some(options) = request.get("options") else {
        return Ok(supplied);
    };
    let ("mapping", pairs) = tagged(options, "options")? else {
        return Err("options must be a mapping".to_owned());
    };
    for pair in pairs.as_array().ok_or("options must be an array of pairs")? {
        let [key, value] = pair.as_array().map(Vec::as_slice).unwrap_or_default() else {
            return Err("an option must be a pair".to_owned());
        };
        let name = host_string(key, "an option name")?;
        match (name.as_str(), tagged(value, "an option")?) {
            ("strict", ("bool", value)) => supplied.strict = value.as_bool(),
            ("mode", ("string", Json::String(mode))) if mode == "core" => supplied.core = Some(true),
            ("mode", ("string", Json::String(mode))) if mode == "references" => supplied.core = Some(false),
            ("partials", ("mapping", pairs)) => supplied.partials = Some(host_mapping(pairs)?),
            _ => return Err(format!("option {name} of this type is not declared")),
        }
    }
    Ok(supplied)
}

enum Document {
    Text(String),
    Bytes(Vec<u8>),
}

fn document(request: &Map<String, Json>) -> Result<Document, String> {
    if let Some(bytes) = request.get("bytes") {
        let digits = text_of(bytes, "bytes")?.as_bytes();
        let pairs = digits.chunks(2).map(|pair| {
            let pair = std::str::from_utf8(pair).map_err(|error| error.to_string())?;
            u8::from_str_radix(pair, 16).map_err(|_| format!("malformed byte {pair:?}"))
        });
        return Ok(Document::Bytes(pairs.collect::<Result<_, _>>()?));
    }
    let text = request.get("text").ok_or("a request has text or bytes")?;
    Ok(Document::Text(host_string(text, "text")?))
}

fn tagged_string(text: &str) -> Json {
    json!({"type": "string", "value": text})
}

fn tagged_int(value: impl ToString) -> Json {
    json!({"type": "int", "value": value.to_string()})
}

/// A native diagnostic with tagged members.
fn diagnostic(d: &Diagnostic) -> Json {
    let mut members = Map::new();
    members.insert("code".to_owned(), tagged_string(d.code.as_str()));
    members.insert("message".to_owned(), tagged_string(&d.message));
    for (name, value) in [("line", d.line), ("column", d.column)] {
        if let Some(value) = value {
            members.insert(name.to_owned(), tagged_int(value));
        }
    }
    for (name, value) in [("token", &d.token), ("key", &d.key), ("partial", &d.partial), ("path", &d.path)] {
        if let Some(value) = value {
            members.insert(name.to_owned(), tagged_string(value));
        }
    }
    Json::Object(members)
}

/// A result as a tagged value.
fn typed(value: &Value) -> Result<Json, String> {
    Ok(match value {
        Value::Null => json!({"type": "null"}),
        Value::Boolean(value) => json!({"type": "bool", "value": value}),
        Value::String(text) => tagged_string(text),
        Value::Integer(value) => tagged_int(value),
        Value::Float(value) => {
            let number = Number::from_f64(*value).ok_or_else(|| format!("the float {value} in a result"))?;
            json!({"type": "float", "value": number})
        }
        Value::Instant(instant) => json!({"type": "instant", "value": instant_text(*instant)?}),
        Value::Sequence(items) => {
            json!({"type": "sequence", "value": items.iter().map(typed).collect::<Result<Vec<_>, _>>()?})
        }
        Value::Mapping(members) => {
            let pairs = members.iter().map(|(key, member)| Ok(json!([tagged_string(key), typed(member)?])));
            json!({"type": "mapping", "value": pairs.collect::<Result<Vec<_>, String>>()?})
        }
    })
}

/// Where the last panic happened, for its report.
static PANIC_LOCATION: Mutex<Option<String>> = Mutex::new(None);

/// A public call of the crate. A panic in it is the probe's exception, with the place where it happened.
fn guarded<T>(call: impl FnOnce() -> T) -> Result<T, String> {
    panic::catch_unwind(AssertUnwindSafe(call)).map_err(|payload| {
        let message = match (payload.downcast_ref::<String>(), payload.downcast_ref::<&str>()) {
            (Some(message), _) => message.clone(),
            (_, Some(message)) => (*message).to_owned(),
            _ => "a panic without a message".to_owned(),
        };
        let location = PANIC_LOCATION.lock().ok().and_then(|mut location| location.take());
        format!("panic at {}: {message}", location.as_deref().unwrap_or("an unknown place"))
    })
}

/// The public call. With `strict` it supplies that strictness and a callback that collects the warnings.
#[allow(deprecated)]
fn call(
    entry: &str,
    document: &Document,
    supplied: &Supplied,
    strict: Option<bool>,
    warnings: &mut Vec<Diagnostic>,
) -> Result<Result<Value, LimaError>, String> {
    let collect: Option<lima::WarningCallback<'_>> =
        strict.map(|_| Box::new(|warning| warnings.push(warning)) as lima::WarningCallback<'_>);
    if entry == "parseCore" {
        if supplied.core.is_some() || supplied.partials.is_some() {
            return Err("parseCore declares only strict and onWarning".to_owned());
        }
        let mut options = CoreOptions::default();
        if let Some(strict) = strict.or(supplied.strict) {
            options.strict = strict;
        }
        options.on_warning = collect;
        return Ok(match document {
            Document::Text(text) => parse_core(text, options),
            Document::Bytes(bytes) => parse_core(bytes, options),
        });
    }
    let mode = match (supplied.core, &supplied.partials) {
        (Some(true), None) => ParseMode::Core,
        (Some(true), Some(_)) => return Err("Core mode with partials is not declared".to_owned()),
        (_, partials) => ParseMode::References { partials: partials.as_ref() },
    };
    let mut options = ParseOptions { mode, ..ParseOptions::default() };
    if let Some(strict) = strict.or(supplied.strict) {
        options.strict = strict;
    }
    options.on_warning = collect;
    Ok(match (entry, document) {
        ("parse", Document::Text(text)) => parse(text, options),
        ("parse", Document::Bytes(bytes)) => parse(bytes, options),
        ("parseReferences", Document::Text(text)) => lima::parse_references(text, options),
        ("parseReferences", Document::Bytes(bytes)) => lima::parse_references(bytes, options),
        _ => return Err(format!("unknown entry {entry}")),
    })
}

/// The line and column of a boundary that the crate gives as a byte offset (§4 of the companion): the line is one
/// more than the line breaks before it, and the column one more than the code points before it on that line. An
/// offset that is none of the input, or that lies between a CR and its LF or inside a character, would convert to the
/// position of another offset, so it is refused first.
fn position_at(input: &str, offset: usize, name: &str) -> Result<(usize, usize), String> {
    if offset > input.len() {
        return Err(format!("{name} {offset} is no offset of an input of {} bytes", input.len()));
    }
    if !input.is_char_boundary(offset) {
        return Err(format!("{name} {offset} lies inside a character"));
    }
    let (before, after) = input.split_at(offset);
    if before.ends_with('\r') && after.starts_with('\n') {
        return Err(format!("{name} {offset} lies between a CR and its LF"));
    }
    let lines: Vec<&str> = before.split("\r\n").flat_map(|text| text.split(['\r', '\n'])).collect();
    let column = lines.last().map_or(0, |text| text.chars().count()) + 1;
    Ok((lines.len(), column))
}

fn tagged_position((line, column): (usize, usize)) -> Json {
    json!({"line": tagged_int(line), "column": tagged_int(column)})
}

/// The split of a file as a response writes it: the crate's result, or a faulty one in a test. The type of the result
/// holds what the protocol checks of its members: each kind has its own members and no others,
/// an offset, a line and a column are integers, and text is a `str`. What the type leaves open is checked before any
/// of it is written. Every position of a document or a body comes from the crate's offset alone, and the document
/// start line must be the line of its offset. The finding's line and column count from 1, and its hint, whose wording
/// the crate's own tests check, is not empty.
fn split_response(input: &str, split: FrontMatterSplit<'_>) -> Result<Json, String> {
    Ok(match split {
        FrontMatterSplit::None { body } => json!({"kind": tagged_string("none"), "body": tagged_string(body)}),
        FrontMatterSplit::Present { document, body, document_start_line, document_start, document_end, body_start } => {
            let start = position_at(input, document_start, "document_start")?;
            if document_start_line != start.0 {
                return Err(format!(
                    "the result names {document_start_line} as its document start line, and its document starts on \
                     line {}",
                    start.0
                ));
            }
            json!({
                "kind": tagged_string("present"),
                "document": tagged_string(document),
                "body": tagged_string(body),
                "documentStart": tagged_position(start),
                "documentEnd": tagged_position(position_at(input, document_end, "document_end")?),
                "bodyStart": tagged_position(position_at(input, body_start, "body_start")?),
            })
        }
        FrontMatterSplit::Malformed { finding } => {
            if finding.line < 1 || finding.column < 1 {
                return Err(format!("the finding lies at line {}, column {}", finding.line, finding.column));
            }
            if finding.hint.trim().is_empty() {
                return Err(format!("the finding has the hint {:?}", finding.hint));
            }
            let (id, line, column) = (tagged_string(finding.id), tagged_int(finding.line), tagged_int(finding.column));
            json!({"kind": tagged_string("malformed"), "finding": {"id": id, "line": line, "column": column}})
        }
    })
}

/// The response to a call. Only the public call's own outcome is a result or a Lima error: the types of the API
/// hold the call contract, so a Rust call makes no call error. A failure of the probe itself and a panic are an
/// `Err`, which becomes an exception.
fn respond(request: &Map<String, Json>) -> Result<Map<String, Json>, String> {
    let entry = text_of(request.get("entry").ok_or("a request names its entry")?, "entry")?;
    if entry == "stringifyCore" {
        return writer::respond(request);
    }
    if entry == "splitFrontMatter" {
        let input = host_string(request.get("text").ok_or("a split request has text")?, "text")?;
        let split = guarded(|| split_front_matter(&input))?;
        return Ok(Map::from_iter([("split".to_owned(), split_response(&input, split)?)]));
    }
    if request.contains_key("inheritedMode") {
        return Err("an inherited option is not declared".to_owned());
    }
    let strict = match request.get("strict") {
        Some(strict) => Some(strict.as_bool().ok_or("strict must be true or false")?),
        None => None,
    };
    let document = document(request)?;
    let supplied = supplied_options(request)?;
    let mut warnings = Vec::new();
    let mut response = Map::new();
    match guarded(|| call(entry, &document, &supplied, strict, &mut warnings))?? {
        Ok(Value::Mapping(members)) => response.insert("result".to_owned(), typed(&Value::Mapping(members))?),
        Ok(other) => return Err(format!("the call returned {other:?}, not a mapping")),
        Err(error) => response.insert("error".to_owned(), diagnostic(&error)),
    };
    response.insert("warnings".to_owned(), warnings.iter().map(diagnostic).collect());
    Ok(response)
}

/// Refuses a request line in which an object names a member twice, at any depth: serde_json keeps the last of the two
/// without a word. The line is JSON that serde_json has read, so only its strings and brackets need a look, and a name
/// is compared as serde_json decodes it.
fn check_unique_members(line: &str) -> Result<(), String> {
    let bytes = line.as_bytes();
    // The names so far of each open object, and None for each open array.
    let mut open: Vec<Option<HashSet<String>>> = Vec::new();
    let mut at_name = false;
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'{' => {
                open.push(Some(HashSet::new()));
                at_name = true;
            }
            b'[' => {
                open.push(None);
                at_name = false;
            }
            b'}' | b']' => {
                open.pop();
                at_name = false;
            }
            b',' => at_name = matches!(open.last(), Some(Some(_))),
            b'"' => {
                let start = i;
                i += 1;
                while bytes[i] != b'"' {
                    // An escape takes the character after the backslash, also a quote.
                    i += if bytes[i] == b'\\' { 2 } else { 1 };
                }
                if let (true, Some(Some(names))) = (at_name, open.last_mut()) {
                    let name: String = serde_json::from_str(&line[start..=i]).map_err(|error| error.to_string())?;
                    if names.contains(&name) {
                        return Err(format!("an object names the member {name:?} twice"));
                    }
                    names.insert(name);
                    at_name = false;
                }
            }
            _ => {}
        }
        i += 1;
    }
    Ok(())
}

/// A request line as JSON, each member of each object named once.
fn read_request(line: &str) -> Result<Json, String> {
    let request = serde_json::from_str(line).map_err(|error| error.to_string())?;
    check_unique_members(line)?;
    Ok(request)
}

/// The response to one request line. A line that is no request has no id that the probe could repeat.
fn answer(line: &str) -> Json {
    let request = match read_request(line) {
        Ok(request) => request,
        Err(error) => return json!({"id": Json::Null, "exception": format!("malformed request: {error}")}),
    };
    let id = request.get("id").cloned().unwrap_or(Json::Null);
    if request.get("capabilities") == Some(&Json::Bool(true)) {
        return json!({"id": id, "capabilities": capabilities()});
    }
    let mut response = match object(&request, "a request").and_then(respond) {
        Ok(response) => response,
        Err(exception) => Map::from_iter([("exception".to_owned(), Json::String(exception))]),
    };
    response.insert("id".to_owned(), id);
    Json::Object(response)
}

fn main() -> io::Result<()> {
    // A panic is reported in its response, not on standard error.
    panic::set_hook(Box::new(|info| {
        if let Ok(mut location) = PANIC_LOCATION.lock() {
            *location = info.location().map(ToString::to_string);
        }
    }));
    let mut output = io::BufWriter::new(io::stdout().lock());
    for line in io::stdin().lock().lines() {
        let line = line?;
        if !line.is_empty() {
            writeln!(output, "{}", answer(&line))?;
        }
    }
    output.flush()
}

#[cfg(test)]
mod tests {
    use lima::{split_front_matter, FrontMatterFinding, FrontMatterSplit};

    use serde_json::json;

    use super::{answer, split_response, tagged_position as position};

    /// The worked example of the companion (§4): a byte order mark, CRLF line breaks and a supplementary character.
    /// Its document starts at byte 8 and ends at byte 27, the 1 of 1.10 is byte 20, and its body starts at byte 32.
    const WORKED_EXAMPLE: &str = "\u{feff}---\r\nkey: [😀, 1.10]\r\n---\r\nbody";

    /// A result with front matter, as a faulty splitter could give it for the worked example.
    fn present(document_start_line: usize, document_end: usize, body_start: usize) -> FrontMatterSplit<'static> {
        FrontMatterSplit::Present {
            document: "",
            body: "",
            document_start_line,
            document_start: 8,
            document_end,
            body_start,
        }
    }

    fn malformed(line: usize, column: usize, hint: &'static str) -> FrontMatterSplit<'static> {
        FrontMatterSplit::Malformed { finding: FrontMatterFinding { id: "frontmatter/unclosed", line, column, hint } }
    }

    #[test]
    fn positions_count_line_breaks_and_code_points_before_a_byte_offset() {
        let response = split_response(WORKED_EXAMPLE, split_front_matter(WORKED_EXAMPLE)).unwrap();
        assert_eq!(response["documentStart"], position((2, 1)));
        assert_eq!(response["documentEnd"], position((3, 1)));
        assert_eq!(response["bodyStart"], position((4, 1)));
        // The 1 of 1.10 lies after the four bytes of the supplementary character, and the end of the input after body.
        let response = split_response(WORKED_EXAMPLE, present(2, 20, WORKED_EXAMPLE.len())).unwrap();
        assert_eq!((&response["documentEnd"], &response["bodyStart"]), (&position((2, 10)), &position((4, 5))));
    }

    #[test]
    fn an_offset_that_would_convert_to_the_position_of_another_is_refused() {
        for (split, refusal) in [
            (present(2, 27, 37), "body_start 37 is no offset of an input of 36 bytes"),
            (present(2, 26, 32), "document_end 26 lies between a CR and its LF"),
            (present(2, 16, 32), "document_end 16 lies inside a character"),
        ] {
            assert_eq!(split_response(WORKED_EXAMPLE, split), Err(refusal.to_owned()));
        }
    }

    #[test]
    fn a_result_is_refused_where_its_type_leaves_a_fault_open() {
        for (split, refusal) in [
            (present(1, 27, 32), "the result names 1 as its document start line, and its document starts on line 2"),
            (malformed(0, 1, "Close the front matter"), "the finding lies at line 0, column 1"),
            (malformed(1, 0, "Close the front matter"), "the finding lies at line 1, column 0"),
            (malformed(1, 1, " "), "the finding has the hint \" \""),
        ] {
            assert_eq!(split_response(WORKED_EXAMPLE, split), Err(refusal.to_owned()));
        }
    }

    #[test]
    fn a_request_line_that_names_a_member_twice_is_refused_at_any_depth() {
        // Well formed: two objects may name the same member.
        let request = concat!(
            r#"{"id":"a","entry":"parse","text":{"type":"string","value":"a: 1"},"#,
            r#""options":{"type":"mapping","value":[[{"type":"string","value":"strict"},"#,
            r#"{"type":"bool","value":true}]]}}"#,
        );
        assert!(answer(request).get("result").is_some(), "{}", answer(request));
        for (member, twice, name) in [
            (r#""id":"a""#, r#""id":"a","id":"b""#, "id"),
            (r#""entry":"parse""#, r#""entry":"parse","entry":"parseCore""#, "entry"),
            // The same name written with an escape, and after an object that a member holds.
            (r#""entry":"parse""#, r#""entry":"parse","\u0065ntry":"parseCore""#, "entry"),
            (r#","options""#, r#","entry":"parseCore","options""#, "entry"),
            // In the object of a member, and in an object inside two arrays.
            (r#""value":"a: 1""#, r#""value":"a: 1","value":"b: 2""#, "value"),
            (r#""value":true"#, r#""value":true,"value":false"#, "value"),
        ] {
            let line = request.replacen(member, twice, 1);
            assert_ne!(line, request);
            let refusal = format!("malformed request: an object names the member {name:?} twice");
            assert_eq!(answer(&line), json!({"id": null, "exception": refusal}), "{line}");
        }
    }
}
