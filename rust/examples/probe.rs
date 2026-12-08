//! The crate behind the probe protocol of the corpus runner (corpus/lima-2/protocol.md).
//!
//! Reads one JSON request per line on standard input and writes one JSON response per line on standard output.

use std::collections::BTreeMap;
use std::io::{self, BufRead, Write};
use std::panic::{self, AssertUnwindSafe};
use std::sync::Mutex;

use lima::{
    parse, parse_core, CoreOptions, Diagnostic, Instant, LimaError, Mapping, ParseMode,
    ParseOptions, Value,
};
use serde_json::{json, Map, Number, Value as Json};

const NO_ACCESSORS: &str =
    "a field of a Rust struct is a value, without accessors or property attributes";
const DENSE_SEQUENCES: &str = "a Vec has no holes, accessors or extra properties";
const STRING_KEYS: &str = "the keys of a Rust mapping are strings";
const TYPED: &str = "the Rust compiler rejects a value of another type";

/// The options of a call as the request gives them. A field the request leaves out keeps its default.
#[derive(Default)]
struct Supplied {
    mode: Option<ParseMode>,
    partials: Option<Mapping>,
    strict: Option<bool>,
}

fn partials(members: impl IntoIterator<Item = (&'static str, Value)>) -> Supplied {
    let partials = members
        .into_iter()
        .map(|(name, value)| (name.to_owned(), value))
        .collect();
    Supplied {
        partials: Some(partials),
        ..Supplied::default()
    }
}

fn mapping(members: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Mapping(
        members
            .into_iter()
            .map(|(name, value)| (name.to_owned(), value))
            .collect(),
    )
}

/// The corpus's named JavaScript fixtures (corpus/lima-2/README.md) as Rust calls, or the reason Rust cannot
/// express the call. A JavaScript number is a float, an omitted or undefined option keeps its default, and a
/// shared host value is its value at each occurrence, as a Rust value owns its members.
fn host_options(expression: &str) -> Option<Result<Supplied, &'static str>> {
    Some(match expression {
        "null" | "undefined" => Ok(Supplied::default()),
        "{mode: \"core\", partials: undefined}" => Ok(Supplied {
            mode: Some(ParseMode::Core),
            ..Supplied::default()
        }),
        "{mode: \"references\", partials: undefined}" => Ok(Supplied {
            mode: Some(ParseMode::References),
            ..Supplied::default()
        }),
        "shared-partial" => {
            let shared = mapping([("text", Value::String("${x}".to_owned()))]);
            Ok(partials([(
                "p",
                Value::Sequence(vec![shared.clone(), shared]),
            )]))
        }
        "partial-shared-node-budget" => {
            let child = Value::Sequence(vec![Value::Float(0.0); 2047]);
            Ok(partials([(
                "p",
                mapping([("a", child.clone()), ("b", child)]),
            )]))
        }
        "partial-nested-beyond-wire-depth" => Ok(partials([(
            "p",
            (0..43).fold(Value::Float(0.0), |inner, _| mapping([("k", inner)])),
        )])),
        "[]" | "new (class Options {})()" => {
            Err("the options of a Rust call are a struct of the options type")
        }
        "{partials: {p: new Date(-100)}}" => {
            Err("an Instant holds whole seconds, so it has no fraction to round down")
        }
        "{partials: {[Symbol()]: 0}}" | "{partials: {p: {[Symbol()]: 0}}}" => Err(STRING_KEYS),
        "partial-cycle" => Err("a Rust value owns its members, so none contains itself"),
        "{get strict() { return false }}"
        | "{get partials() { return {} }}"
        | "Object.defineProperty({}, \"strict\", {value: false})" => Err(NO_ACCESSORS),
        "partial-root-accessor" => Err("a Rust mapping has no accessors"),
        "partial-structural-mapping" => {
            Err("a Rust mapping has no inherited or non-enumerable members")
        }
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
        "year-underflow" => Instant {
            epoch_seconds: seconds_of(0, 1, 1, 0),
        },
        "year-overflow" => Instant {
            epoch_seconds: seconds_of(10000, 1, 1, 0),
        },
        _ => return None,
    })
}

/// What this binding can express, by the protocol's feature names: true, or the reason it cannot.
fn capabilities() -> Json {
    let mut features = Map::new();
    let mut declare = |feature: String, reason: Option<&str>| {
        features.insert(
            feature,
            reason.map_or(Json::Bool(true), |reason| Json::String(reason.to_owned())),
        );
    };
    declare("bytes".to_owned(), None);
    declare("parseReferences".to_owned(), None);
    declare(
        "lone-surrogate".to_owned(),
        Some("a Rust string holds Unicode scalar values only"),
    );
    declare(
        "null-text".to_owned(),
        Some("a Rust document is text or bytes, never null"),
    );
    declare(
        "unknown-option".to_owned(),
        Some("a Rust options struct has only its declared fields"),
    );
    declare(
        "inherited-option".to_owned(),
        Some("a Rust struct has no inherited members"),
    );
    declare(
        "invalid-mode".to_owned(),
        Some("ParseMode has only the two modes"),
    );
    declare("null:strict".to_owned(), Some("a bool has no null"));
    declare("null:mode".to_owned(), Some("ParseMode has no null"));
    declare(
        "null:partials".to_owned(),
        Some("None is the omitted partials in Rust"),
    );
    declare(
        "null:onWarning".to_owned(),
        Some("None is the omitted on_warning in Rust"),
    );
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
    declare(
        "host-date:invalid".to_owned(),
        Some("an Instant is a count of seconds, and every count is a time"),
    );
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
    let years: i64 = if year >= 1970 {
        (1970..year).map(days_in_year).sum()
    } else {
        -(year..1970).map(days_in_year).sum::<i64>()
    };
    let months: i64 = (1..month).map(|month| days_in_month(year, month)).sum();
    (years + months + day - 1) * 86400 + second_of_day
}

fn instant_seconds(text: &str) -> Result<i64, String> {
    let shape = "0000-00-00T00:00:00Z";
    let shaped = text.len() == shape.len()
        && text.bytes().zip(shape.bytes()).all(|(c, s)| {
            if s == b'0' {
                c.is_ascii_digit()
            } else {
                c == s
            }
        });
    if !shaped {
        return Err(format!("malformed instant {text:?}"));
    }
    let field = |start: usize, end: usize| {
        text[start..end]
            .parse::<i64>()
            .map_err(|error| error.to_string())
    };
    let second_of_day = field(11, 13)? * 3600 + field(14, 16)? * 60 + field(17, 19)?;
    Ok(seconds_of(
        field(0, 4)?,
        field(5, 7)?,
        field(8, 10)?,
        second_of_day,
    ))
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
    Ok(format!(
        "{year:04}-{month:02}-{:02}T{hour:02}:{minute:02}:{second:02}Z",
        days + 1
    ))
}

/// The members of a JSON object, or an error that names what was expected.
fn object<'j>(value: &'j Json, what: &str) -> Result<&'j Map<String, Json>, String> {
    value
        .as_object()
        .ok_or_else(|| format!("{what} must be an object"))
}

fn text_of<'j>(value: &'j Json, what: &str) -> Result<&'j str, String> {
    value
        .as_str()
        .ok_or_else(|| format!("{what} must be a string"))
}

/// A tagged value of a request: its type and, for all but null, its value.
fn tagged<'j>(value: &'j Json, what: &str) -> Result<(&'j str, &'j Json), String> {
    let members = object(value, what)?;
    let kind = text_of(
        members
            .get("type")
            .ok_or_else(|| format!("{what} has no type"))?,
        "a type",
    )?;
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
        "string" => Value::String(text_of(content, "a string")?.to_owned()),
        "int" => {
            let digits = text_of(content, "an int")?;
            Value::Integer(
                digits
                    .parse()
                    .map_err(|_| format!("malformed int {digits:?}"))?,
            )
        }
        "float" => Value::Float(content.as_f64().ok_or("a float must be a number")?),
        "instant" => Value::Instant(Instant {
            epoch_seconds: instant_seconds(text_of(content, "an instant")?)?,
        }),
        "bool" => Value::Boolean(content.as_bool().ok_or("a bool must be true or false")?),
        "null" => Value::Null,
        "host-number" => {
            let name = text_of(content, "a host number")?;
            Value::Float(host_number(name).ok_or_else(|| format!("unknown host number {name}"))?)
        }
        "host-date" => {
            let name = text_of(content, "a host date")?;
            Value::Instant(
                host_date(name).ok_or_else(|| format!("host date {name} is not declared"))?,
            )
        }
        _ => return Err(format!("type {kind} is not declared")),
    })
}

/// The pairs of a tagged mapping as a Rust mapping.
fn host_mapping(pairs: &Json) -> Result<Mapping, String> {
    let mut members = BTreeMap::new();
    for pair in pairs
        .as_array()
        .ok_or("a mapping must be an array of pairs")?
    {
        let [key, member] = pair.as_array().map(Vec::as_slice).unwrap_or_default() else {
            return Err("a mapping member must be a pair".to_owned());
        };
        if members
            .insert(host_string(key, "a key")?, host_value(member)?)
            .is_some()
        {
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
    for pair in pairs
        .as_array()
        .ok_or("options must be an array of pairs")?
    {
        let [key, value] = pair.as_array().map(Vec::as_slice).unwrap_or_default() else {
            return Err("an option must be a pair".to_owned());
        };
        let name = host_string(key, "an option name")?;
        match (name.as_str(), tagged(value, "an option")?) {
            ("strict", ("bool", value)) => supplied.strict = value.as_bool(),
            ("mode", ("string", Json::String(mode))) if mode == "core" => {
                supplied.mode = Some(ParseMode::Core)
            }
            ("mode", ("string", Json::String(mode))) if mode == "references" => {
                supplied.mode = Some(ParseMode::References);
            }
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
    for (name, value) in [
        ("token", &d.token),
        ("key", &d.key),
        ("partial", &d.partial),
        ("path", &d.path),
    ] {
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
            let number =
                Number::from_f64(*value).ok_or_else(|| format!("the float {value} in a result"))?;
            json!({"type": "float", "value": number})
        }
        Value::Instant(instant) => json!({"type": "instant", "value": instant_text(*instant)?}),
        Value::Sequence(items) => {
            json!({"type": "sequence", "value": items.iter().map(typed).collect::<Result<Vec<_>, _>>()?})
        }
        Value::Mapping(members) => {
            let pairs = members
                .iter()
                .map(|(key, member)| Ok(json!([tagged_string(key), typed(member)?])));
            json!({"type": "mapping", "value": pairs.collect::<Result<Vec<_>, String>>()?})
        }
    })
}

/// Where the last panic happened, for the report of one the probe does not expect.
static PANIC_LOCATION: Mutex<Option<String>> = Mutex::new(None);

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
        if supplied.mode.is_some() || supplied.partials.is_some() {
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
    let mut options = ParseOptions::default();
    if let Some(mode) = supplied.mode {
        options.mode = mode;
    }
    options.partials = supplied.partials.as_ref();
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

/// The response to a call. Only the public call's own outcome is a result, a Lima error or a call error. A
/// failure of the probe itself is an `Err`, which becomes an exception.
fn respond(request: &Map<String, Json>) -> Result<Map<String, Json>, String> {
    let entry = text_of(
        request.get("entry").ok_or("a request names its entry")?,
        "entry",
    )?;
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
    let outcome = panic::catch_unwind(AssertUnwindSafe(|| {
        call(entry, &document, &supplied, strict, &mut warnings)
    }));
    let mut response = Map::new();
    match outcome {
        Ok(called) => match called? {
            Ok(Value::Mapping(members)) => {
                response.insert("result".to_owned(), typed(&Value::Mapping(members))?)
            }
            Ok(other) => return Err(format!("the call returned {other:?}, not a mapping")),
            Err(error) => response.insert("error".to_owned(), diagnostic(&error)),
        },
        Err(payload) => {
            let message = match (
                payload.downcast_ref::<String>(),
                payload.downcast_ref::<&str>(),
            ) {
                (Some(message), _) => message.clone(),
                (_, Some(message)) => (*message).to_owned(),
                _ => "a panic without a message".to_owned(),
            };
            // §2. A call error is the panic the API documents, which its first words identify.
            if !message.starts_with("Lima call error") {
                let location = PANIC_LOCATION
                    .lock()
                    .ok()
                    .and_then(|mut location| location.take());
                return Err(format!(
                    "panic at {}: {message}",
                    location.as_deref().unwrap_or("an unknown place")
                ));
            }
            response.insert("callError".to_owned(), tagged_string(&message))
        }
    };
    response.insert(
        "warnings".to_owned(),
        warnings.iter().map(diagnostic).collect(),
    );
    Ok(response)
}

/// The response to one request line.
fn answer(line: &str) -> Json {
    let request: Json = match serde_json::from_str(line) {
        Ok(request) => request,
        Err(error) => {
            return json!({"id": Json::Null, "exception": format!("malformed request: {error}")})
        }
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
