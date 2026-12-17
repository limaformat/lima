//! What the bench targets share: the timing of a call over independent samples, its row in the JSON output of the
//! cross-language runners, and the six documents of the YAML comparisons, which the Go and TypeScript benchmarks
//! read from the same file.

use std::fs;
use std::path::Path;
use std::time::Instant;

use serde_json::Value as Json;

const SAMPLES: usize = 7;

/// The time of one call in microseconds over the samples of a scenario.
pub struct Measurement {
    pub name: String,
    pub iterations: usize,
    pub median: f64,
    pub p95: f64,
    pub min: f64,
    pub max: f64,
}

impl Measurement {
    /// The row of the cross-language runners' JSON output.
    pub fn json(&self, implementation: &str) -> String {
        let Self { name, iterations, median, p95, min, max } = self;
        format!(
            "{{\"name\":{name:?},\"implementation\":{implementation:?},\"iterations\":{iterations},\
             \"samples\":{SAMPLES},\"medianUs\":{median},\"p95Us\":{p95},\"minUs\":{min},\"maxUs\":{max},\
             \"opsPerSec\":{}}}",
            1e6 / median
        )
    }
}

pub fn bench(name: &str, iterations: usize, mut run: impl FnMut()) -> Measurement {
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

/// A document of the YAML comparisons, with the calls of one sample.
pub struct YamlDocument {
    pub name: String,
    pub text: String,
    pub iterations: usize,
}

/// The six documents of `go/bench/yaml-documents.json`. Run from a repository checkout.
pub fn yaml_documents() -> Vec<YamlDocument> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../go/bench/yaml-documents.json");
    let source = fs::read_to_string(path).expect("read the shared YAML benchmark documents");
    let documents: Vec<Json> = serde_json::from_str(&source).expect("decode the YAML benchmark documents");
    documents
        .iter()
        .map(|document| {
            let mut text = String::new();
            for line in document["lines"].as_array().expect("benchmark document lines") {
                text.push_str(line.as_str().expect("benchmark document line"));
                text.push('\n');
            }
            YamlDocument {
                name: document["name"].as_str().expect("benchmark document name").to_owned(),
                text,
                iterations: document["iterations"].as_u64().expect("benchmark iterations") as usize,
            }
        })
        .collect()
}
