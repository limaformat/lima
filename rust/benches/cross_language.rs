//! Cross-language Lima benchmark, the counterpart of `js/bench/cross-language.ts` and `go/bench`. It is not part
//! of the gate. `cargo bench --bench cross_language -- --json` prints machine-readable results.

use std::env;
use std::fs;
use std::hint::black_box;
use std::path::Path;
use std::time::Instant;

use lima::{parse, parse_core, stringify_core, CoreMapping, CoreOptions, Mapping, ParseMode, ParseOptions, Value};
use serde_json::Value as Json;

const SAMPLES: usize = 7;

/// The time of one call in microseconds over the samples of a scenario.
struct Measurement {
    name: String,
    iterations: usize,
    median: f64,
    p95: f64,
    min: f64,
    max: f64,
}

fn bench(name: &str, iterations: usize, mut run: impl FnMut()) -> Measurement {
    for _ in 0..iterations.min(50) {
        run();
    }
    let mut samples: Vec<f64> = (0..SAMPLES)
        .map(|_| {
            let start = Instant::now();
            for _ in 0..iterations {
                run();
            }
            start.elapsed().as_secs_f64() * 1e6 / iterations as f64
        })
        .collect();
    samples.sort_by(f64::total_cmp);
    let p95 = ((SAMPLES as f64 * 0.95).ceil() as usize - 1).min(SAMPLES - 1);
    Measurement {
        name: name.to_owned(),
        iterations,
        median: samples[SAMPLES / 2],
        p95: samples[p95],
        min: samples[0],
        max: samples[SAMPLES - 1],
    }
}

/// A document read by `parse` with these partials, or by `parse_core` without any, both non-strict.
struct Scenario {
    name: String,
    document: String,
    partials: Option<Mapping>,
    iterations: usize,
}

fn core(name: &str, document: impl Into<String>, iterations: usize) -> Scenario {
    Scenario { name: name.to_owned(), document: document.into(), partials: None, iterations }
}

fn references(name: &str, document: impl Into<String>, partials: Mapping, iterations: usize) -> Scenario {
    Scenario { name: name.to_owned(), document: document.into(), partials: Some(partials), iterations }
}

fn lines(count: usize, line: impl Fn(usize) -> String) -> String {
    (0..count).map(line).collect()
}

const TYPICAL: &str = "title: My Blog Post\nslug: my-blog-post\ndate: 2024-03-01T09:00:00Z\ndraft: false\n\
    author: Alice\ntags: [javascript, webdev, tutorial]\nexcerpt: A short excerpt about the post, nothing fancy.\n\
    readingTime: 4.5\ncategory: Engineering\n";

const BLOCKS: &str = "title: Feather Cat goes to town\ndate: 2026-10-28\nauthor:\n  name: Odile\n  \
    url: https://example.com/odile\ntags:\n  - cats\n  - town\nlinks:\n  - title: Home\n    url: /\n  \
    - title: About\n    url: /about\ndescription: |\n  A first line.\n  A second line.\ndraft: false\n";

fn scenarios() -> Vec<Scenario> {
    let none = Mapping::new;
    let one = |name: &str, value: Value| Mapping::from([(name.to_owned(), value)]);
    let text = |text: &str| Value::from(text);
    let small = "siteName: My Site\ntitle: Hello ${siteName}!\nbyline: Written by ${author}\nauthor: Alice\n\
        tagline: $(tagline)\n";
    let deep = format!("a:\n{}{}leaf: v\n", lines(15, |i| format!("{}k:\n", "  ".repeat(i + 1))), "  ".repeat(16));
    let interpolation =
        format!("{}summary: {}\n", lines(20, |i| format!("k{i}: v{i}\n")), lines(20, |i| format!("${{k{i}}} ")));
    let big = Value::Sequence((0..1999).map(Value::Integer).collect());
    let shared = format!("target:\n  x: 1\n  y: 2\ncopies:\n{}", lines(200, |i| format!("  copy{i}: ${{target}}\n")));
    let person = one("person", Value::Mapping(one("address", Value::Mapping(one("city", text("London"))))));
    let mut scenarios = vec![
        core("core typical", TYPICAL, 20000),
        core("core German keys", "größe: groß\ntítulo: spanisch\nautor*in: Alex\n", 20000),
        core("core Japanese keys", "題名: 文書\n著者: 花子\n分類: 技術\n", 20000),
        references("references no references", TYPICAL, none(), 20000),
        references("references small document", small, one("tagline", text("Welcome")), 20000),
        core("core maximum nesting depth", deep, 20000),
        core("core 128 top-level keys", lines(128, |i| format!("k{i}: value{i}\n")), 5000),
        core("core wide block array", format!("items:\n{}", lines(1000, |i| format!("  - item{i}\n"))), 2000),
        references("references interpolation-heavy", interpolation, none(), 10000),
        references("references large partial copies", lines(16, |i| format!("k{i}: $(big)\n")), one("big", big), 200),
        references("references single direct document reference", "base: 42\ncopy: ${base}\n", none(), 20000),
        references("references chain at three-edge limit", "a: ${b}\nb: ${c}\nc: ${d}\nd: 42\n", none(), 20000),
        references("references shared mapping target cache", shared, none(), 500),
        references("references partial mapping path", "city: $(person.address.city)\n", person, 20000),
        references(
            "references block continuation source spans",
            "name: Ada\ndescription: |\n  Written by\n  ^^${name} today.\n",
            none(),
            20000,
        ),
    ];
    for n in [100, 200, 400, 800, 1600] {
        let document = format!("root:\n{}", lines(n, |i| format!("  k{i}: v{i}\n")));
        scenarios.push(core(&format!("scaling keys/{n}"), document, (20000 / n).max(50)));
    }
    for n in [50, 100, 200, 400, 800, 1600, 3200] {
        let document = format!("base: 42\nrefs:\n{}", lines(n, |i| format!("  k{i}: ${{base}}\n")));
        scenarios.push(references(&format!("scaling references/{n}"), document, none(), (5000 / n).max(30)));
    }
    scenarios
}

// The six documents used for the Go and TypeScript YAML comparisons. Run from a repository checkout.
fn bench_writer() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../go/bench/yaml-documents.json");
    let source = fs::read_to_string(path).expect("read the shared YAML benchmark documents");
    let documents: Vec<Json> = serde_json::from_str(&source).expect("decode the YAML benchmark documents");
    for document in documents {
        let name = document["name"].as_str().expect("benchmark document name");
        let mut text = String::new();
        for line in document["lines"].as_array().expect("benchmark document lines") {
            text.push_str(line.as_str().expect("benchmark document line"));
            text.push('\n');
        }
        let iterations = document["iterations"].as_u64().expect("benchmark iterations") as usize;
        let input = parse_core(&text, CoreOptions::default()).expect("read benchmark input");
        let mapping = CoreMapping::Native(input.as_mapping().expect("benchmark input is a mapping"));
        let output = stringify_core(mapping).expect("write benchmark input");
        assert_eq!(parse_core(output, CoreOptions::default()).expect("read written text"), input);
        let Measurement { median, p95, .. } = bench(name, iterations, || {
            black_box(stringify_core(black_box(mapping)).unwrap());
        });
        println!("{name:<60} median {median:>9.2} us/op p95 {p95:>9.2}");
    }
}

fn main() {
    if env::args().any(|argument| argument == "--write") {
        bench_writer();
        return;
    }
    let json = env::args().any(|argument| argument == "--json");
    let mut results = Vec::new();
    for Scenario { name, document, partials, iterations } in scenarios() {
        let result = bench(&name, iterations, || {
            let value = match &partials {
                Some(partials) => {
                    let mode = ParseMode::References { partials: Some(partials) };
                    let options = ParseOptions { mode, strict: false, ..Default::default() };
                    parse(black_box(&document), options)
                }
                None => parse_core(black_box(&document), CoreOptions { strict: false, on_warning: None }),
            };
            black_box(value.unwrap());
        });
        if !json {
            let Measurement { name, median, p95, .. } = &result;
            println!("{name:<45} median {median:>9.2} us/op p95 {p95:>9.2} {:>9.0} ops/sec", 1e6 / median);
        }
        results.push(result);
    }
    // Paired tolerant and strict reads of the same documents, the same scenarios as in TypeScript and Go.
    for (name, document, strict) in [
        ("core strict typical", TYPICAL, true),
        ("core front matter with blocks", BLOCKS, false),
        ("core strict front matter with blocks", BLOCKS, true),
    ] {
        results.push(bench(name, 20000, || {
            black_box(parse_core(black_box(document), CoreOptions { strict, on_warning: None }).unwrap());
        }));
    }
    results.push(bench("references strict typical", 20000, || {
        black_box(parse(black_box(TYPICAL), ParseOptions::default()).unwrap());
    }));
    for (name, document) in [
        ("core warning callback without duplicates", TYPICAL),
        ("core warning callback with duplicate", "title: First\ntitle: Second\n"),
    ] {
        results.push(bench(name, 20000, || {
            let options = CoreOptions { strict: false, on_warning: Some(Box::new(|_| {})) };
            black_box(parse_core(black_box(document), options).unwrap());
        }));
    }
    if json {
        let rows: Vec<String> = results
            .iter()
            .map(|Measurement { name, iterations, median, p95, min, max }| {
                format!(
                    "{{\"name\":{name:?},\"implementation\":\"rust-lima\",\"iterations\":{iterations},\
                     \"samples\":{SAMPLES},\"medianUs\":{median},\"p95Us\":{p95},\"minUs\":{min},\"maxUs\":{max},\
                     \"opsPerSec\":{}}}",
                    1e6 / median
                )
            })
            .collect();
        println!("[{}]", rows.join(","));
    }
}
