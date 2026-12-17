//! Reading speed of strict Lima Core against two YAML readers that Rust front matter tools use: yaml-rust2 0.10, as
//! gray_matter 0.3 reads, and serde_yaml 0.9.34, as Zola reads. The counterpart of `js/bench/vs-yaml.ts` and
//! `go/bench`, on the same six documents. It is not part of the gate. `cargo bench --bench vs_yaml -- --json` prints
//! machine-readable results. Run it from a repository checkout.

mod common;

use std::env;
use std::hint::black_box;

use common::{bench, yaml_documents, Measurement, YamlDocument};
use lima::{parse_core, CoreOptions, Instant, Value};
use yaml_rust2::{Yaml, YamlLoader};

/// A value of yaml-rust2 as a Lima value, for the comparison before timing.
fn from_yaml_rust2(yaml: &Yaml) -> Value {
    match yaml {
        Yaml::Hash(entries) => Value::Mapping(
            entries
                .iter()
                .map(|(key, value)| match key {
                    Yaml::String(key) => (key.clone(), from_yaml_rust2(value)),
                    _ => panic!("yaml-rust2 read a key that is not text: {key:?}"),
                })
                .collect(),
        ),
        Yaml::Array(items) => Value::Sequence(items.iter().map(from_yaml_rust2).collect()),
        Yaml::String(text) => Value::from(text.as_str()),
        Yaml::Integer(number) => Value::Integer(*number),
        Yaml::Real(_) => Value::Float(yaml.as_f64().expect("yaml-rust2 reads its own float")),
        Yaml::Boolean(flag) => Value::Boolean(*flag),
        Yaml::Null => Value::Null,
        Yaml::Alias(_) | Yaml::BadValue => panic!("yaml-rust2 read a value that Lima has no counterpart for: {yaml:?}"),
    }
}

/// A value of serde_yaml as a Lima value, for the comparison before timing.
fn from_serde_yaml(yaml: &serde_yaml::Value) -> Value {
    match yaml {
        serde_yaml::Value::Mapping(entries) => Value::Mapping(
            entries
                .iter()
                .map(|(key, value)| match key {
                    serde_yaml::Value::String(key) => (key.clone(), from_serde_yaml(value)),
                    _ => panic!("serde_yaml read a key that is not text: {key:?}"),
                })
                .collect(),
        ),
        serde_yaml::Value::Sequence(items) => Value::Sequence(items.iter().map(from_serde_yaml).collect()),
        serde_yaml::Value::String(text) => Value::from(text.as_str()),
        serde_yaml::Value::Number(number) => match number.as_i64() {
            Some(integer) => Value::Integer(integer),
            None => Value::Float(number.as_f64().expect("serde_yaml reads its own number")),
        },
        serde_yaml::Value::Bool(flag) => Value::Boolean(*flag),
        serde_yaml::Value::Null => Value::Null,
        serde_yaml::Value::Tagged(_) => panic!("serde_yaml read a value that Lima has no counterpart for: {yaml:?}"),
    }
}

/// Whether the text that a YAML 1.2 reader returns for a timestamp writes the instant: as `2024-03-01T09:00:00Z`, or
/// as `2024-03-01` for its midnight in UTC.
fn writes(text: &str, instant: &Instant) -> bool {
    let written = instant.to_string();
    text == written || format!("{text}T00:00:00Z") == written
}

/// Where the value that Lima read differs from a YAML reader's, as a path into the document, or `None` where they
/// agree. A mapping's order does not count, and an instant of Lima equals the text that writes it.
fn difference(lima: &Value, yaml: &Value, path: &str) -> Option<String> {
    match (lima, yaml) {
        (Value::Mapping(lima), Value::Mapping(yaml)) if lima.len() == yaml.len() => {
            lima.iter().find_map(|(key, value)| {
                let path = format!("{path}/{key}");
                match yaml.get(key) {
                    Some(other) => difference(value, other, &path),
                    None => Some(format!("{path:?}: only Lima has it")),
                }
            })
        }
        (Value::Sequence(lima), Value::Sequence(yaml)) if lima.len() == yaml.len() => lima
            .iter()
            .zip(yaml)
            .enumerate()
            .find_map(|(index, (lima, yaml))| difference(lima, yaml, &format!("{path}/{index}"))),
        (Value::Instant(instant), Value::String(text)) if writes(text, instant) => None,
        _ if lima == yaml => None,
        _ => Some(format!("{path:?}: Lima {lima:?}, YAML {yaml:?}")),
    }
}

/// Reads a document once with each reader. A document that a reader refuses, or that a YAML reader reads otherwise
/// than Lima, stops the benchmark with its name.
fn check(name: &str, text: &str) {
    let lima = parse_core(text, CoreOptions::default())
        .unwrap_or_else(|error| panic!("{name}: Lima refuses the document: {error}"));
    let documents = YamlLoader::load_from_str(text)
        .unwrap_or_else(|error| panic!("{name}: yaml-rust2 refuses the document: {error}"));
    let first = documents.first().unwrap_or_else(|| panic!("{name}: yaml-rust2 reads no document"));
    let serde = serde_yaml::from_str::<serde_yaml::Value>(text)
        .unwrap_or_else(|error| panic!("{name}: serde_yaml refuses the document: {error}"));
    for (reader, value) in [("yaml-rust2", from_yaml_rust2(first)), ("serde_yaml", from_serde_yaml(&serde))] {
        if let Some(found) = difference(&lima, &value, "") {
            panic!("{name}: Lima and {reader} read different values at {found}");
        }
    }
}

fn main() {
    let json = env::args().any(|argument| argument == "--json");
    let documents = yaml_documents();
    // Every document before any timing.
    for YamlDocument { name, text, .. } in &documents {
        check(name, text);
    }
    let mut rows = Vec::new();
    for YamlDocument { name, text, iterations } in &documents {
        let (text, iterations) = (text.as_str(), *iterations);
        let measured = [
            (
                "Lima (parse_core)",
                "rust-lima-core",
                bench(name, iterations, || {
                    black_box(parse_core(black_box(text), CoreOptions::default()).unwrap());
                }),
            ),
            (
                "yaml-rust2 (load_from_str)",
                "rust-yaml-rust2",
                bench(name, iterations, || {
                    black_box(YamlLoader::load_from_str(black_box(text)).unwrap().into_iter().next());
                }),
            ),
            (
                "serde_yaml (from_str)",
                "rust-serde-yaml",
                bench(name, iterations, || {
                    black_box(serde_yaml::from_str::<serde_yaml::Value>(black_box(text)).unwrap());
                }),
            ),
        ];
        if !json {
            println!("{name}");
            for (label, _, Measurement { median, p95, .. }) in &measured {
                println!(
                    "  {label:<28} median {median:>9.2} us/op  p95 {p95:>9.2} us/op  {:>9.0} ops/sec",
                    1e6 / median
                );
            }
            let lima = measured[0].2.median;
            for (label, _, yaml) in &measured[1..] {
                println!("  → median: Lima is {:.2}x the speed of {label}", yaml.median / lima);
            }
            println!();
        }
        rows.extend(measured.iter().map(|(_, implementation, measurement)| measurement.json(implementation)));
    }
    if json {
        println!("[{}]", rows.join(","));
    }
}
