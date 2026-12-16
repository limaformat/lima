use std::collections::{BTreeMap, HashSet};

use lima::{parse_core, stringify_core, CoreMapping, CoreOptions, CorePathPart, CoreValue, CoreWriteError, Value};
use serde_json::{json, Map, Value as Json};

use super::{guarded, host_options, host_string, host_value, tagged, tagged_int, tagged_string, text_of};

type Host = Result<fn() -> CoreValue<'static>, &'static str>;

const HOSTS: &[(&str, Host)] = &[
    ("writer-native-map-order", Ok(native_map_order)),
    ("writer-repeated-pair", Ok(repeated_pair)),
    ("writer-integer-unsafe", Ok(|| scalar(Value::Integer(1 << 53)))),
    ("writer-float-nonfinite", Ok(|| scalar(Value::Float(f64::INFINITY)))),
    ("writer-number-negative-zero", Ok(|| scalar(Value::Float(-0.0)))),
    ("writer-float32", Err("a Rust Value holds only a binary64 float")),
    ("writer-root-cycle", Err("Rust writer inputs cannot contain themselves")),
    ("writer-depth-cycle", Err("Rust writer inputs cannot contain themselves")),
    ("writer-root-count-before-keys", Err("Rust mappings have only string keys")),
    ("writer-cross-realm", Err("Rust types do not belong to realms")),
    ("writer-cross-realm-date", Err("Rust types do not belong to realms")),
    ("writer-cross-realm-map", Err("Rust types do not belong to realms")),
    ("writer-detached-date-map", Err("Rust values have no prototypes")),
    ("writer-non-string-map-key", Err("Rust mappings have only string keys")),
    ("writer-non-string-key-at-depth", Err("Rust mappings have only string keys")),
    ("writer-depth-before-key", Err("Rust mappings have only string keys")),
    ("writer-host-exception", Err("reading a Rust mapping calls no host code")),
    ("writer-number-subclass", Err("Rust numbers have no CoreNumber wrapper or subclasses")),
    ("writer-integer-fraction", Err("a Rust integer cannot hold a fraction")),
    ("writer-number-string", Err("Rust numbers have no CoreNumber wrapper")),
    ("writer-number-boolean", Err("Rust numbers have no CoreNumber wrapper")),
    ("writer-number-kind", Err("Rust numbers have no CoreNumber wrapper")),
    ("writer-float-inexact-integer", Err("this fixture uses Python's conversion of arbitrary integers")),
    ("writer-dict-subclass", Err("exact dict representation is specific to Python")),
    ("writer-list-subclass", Err("exact list representation is specific to Python")),
    ("writer-datetime-subclass", Err("exact datetime representation is specific to Python")),
];

pub(super) fn capabilities() -> impl Iterator<Item = (String, Option<&'static str>)> {
    HOSTS.iter().map(|(name, host)| (format!("writer-host:{name}"), host.err()))
}

fn scalar(value: Value) -> CoreValue<'static> {
    BTreeMap::from([("v".into(), value)]).into()
}

fn native_map_order() -> CoreValue<'static> {
    let mut root = BTreeMap::new();
    for key in ["z", "a", "a10", "a2"] {
        root.insert(key.into(), Value::Boolean(true));
    }
    let child = Value::Mapping(root.clone());
    root.insert("a".into(), child);
    root.into()
}

fn repeated_pair() -> CoreValue<'static> {
    let pairs = vec![("a".into(), Value::Boolean(true).into()), ("a".into(), Value::Boolean(false).into())];
    let items = CoreValue::Sequence(vec![CoreValue::OrderedMapping(pairs)]);
    CoreValue::Mapping(BTreeMap::from([("rows".into(), items)]))
}

fn writer_value(value: &Json) -> Result<CoreValue<'static>, String> {
    let (kind, content) = tagged(value, "a writer value")?;
    Ok(match kind {
        "mapping" => {
            let mut seen = HashSet::new();
            let pairs = content.as_array().ok_or("a mapping must be an array of pairs")?;
            let mut entries = Vec::new();
            for pair in pairs {
                let [key, member] = pair.as_array().map(Vec::as_slice).unwrap_or_default() else {
                    return Err("a mapping member must be a pair".into());
                };
                let key = host_string(key, "a key")?;
                if !seen.insert(key.clone()) {
                    return Err("a mapping names a key twice".into());
                }
                entries.push((key, writer_value(member)?));
            }
            CoreValue::OrderedMapping(entries)
        }
        "sequence" => {
            let items = content.as_array().ok_or("a sequence must be an array")?;
            CoreValue::Sequence(items.iter().map(writer_value).collect::<Result<_, _>>()?)
        }
        _ => host_value(value)?.into(),
    })
}

pub(super) fn respond(request: &Map<String, Json>) -> Result<Map<String, Json>, String> {
    let (root, reading) = match (request.get("args"), request.get("host"), request.get("reading")) {
        (Some(args), None, None) if request.len() == 3 => {
            let args = args.as_array().ok_or("writer arguments must be an array")?;
            let [root] = args.as_slice() else {
                return Ok(text_response("callError", "stringify_core requires one mapping argument"));
            };
            (writer_value(root)?, Some(root))
        }
        (None, Some(host), reading) if request.len() == 3 + usize::from(reading.is_some()) => {
            let name = text_of(host, "a writer host fixture")?;
            let root = if let Some((_, Ok(fixture))) = HOSTS.iter().find(|(host, _)| *host == name) {
                fixture()
            } else if let Some(Ok(supplied)) = host_options(name) {
                supplied.partials.ok_or("the fixture must supply partials")?.into()
            } else {
                return Err(format!("unavailable writer host fixture {name:?}"));
            };
            (root, reading)
        }
        _ => return Err("a writer request supplies args or a named host fixture".into()),
    };
    let mapping = match &root {
        CoreValue::Native(value) => value.as_mapping().map(CoreMapping::Native),
        CoreValue::Mapping(mapping) => Some(CoreMapping::Sorted(mapping)),
        CoreValue::OrderedMapping(mapping) => Some(CoreMapping::Ordered(mapping)),
        CoreValue::Sequence(_) => None,
    };
    let Some(mapping) = mapping else {
        return Ok(text_response("callError", "stringify_core requires one mapping argument"));
    };
    let text = match guarded(|| stringify_core(mapping))? {
        Ok(text) => text,
        Err(error) => return Ok(write_failure(error)),
    };
    let expected = host_value(reading.ok_or("writer success has no input to check")?)?;
    let mut warnings = Vec::new();
    let options =
        CoreOptions { on_warning: Some(Box::new(|warning| warnings.push(warning))), ..CoreOptions::default() };
    let actual = guarded(|| parse_core(&text, options))?
        .map_err(|error| format!("strict Core refused the written text: {error}"))?;
    if !warnings.is_empty() || actual != expected {
        return Err("the strict Core reading differs from the typed writer input".into());
    }
    Ok(text_response("text", &text))
}

fn text_response(name: &str, text: &str) -> Map<String, Json> {
    Map::from_iter([(name.into(), tagged_string(text))])
}

fn write_failure(error: CoreWriteError) -> Map<String, Json> {
    let path: Vec<_> = error
        .path
        .iter()
        .map(|part| match part {
            CorePathPart::Key(key) => tagged_string(key),
            CorePathPart::Index(index) => tagged_int(index),
        })
        .collect();
    Map::from_iter([(
        "writeError".into(),
        json!({
            "code": tagged_string(error.code.as_str()), "message": tagged_string(&error.message), "path": path
        }),
    )])
}
