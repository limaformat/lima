//! §7: each bound is inclusive and is measured as the specification measures it. A Rust string counts bytes, so
//! the cases at a bound use characters of two and four bytes where the bound is in code points. The byte limit of
//! the document is with the bytes input in `api.rs`, the limits on partials are in `partials.rs`.

use lima::{
    parse, parse_core, CoreOptions, Diagnostic, LimaDiagnosticCode, LimaError, ParseOptions, Value,
};

fn read(document: &str, strict: bool) -> Result<Value, LimaError> {
    parse(
        document,
        ParseOptions {
            strict,
            ..Default::default()
        },
    )
}

/// The value of a document that both settings accept without a warning.
#[track_caller]
fn accepted(document: &str) -> Value {
    let mut warnings = Vec::new();
    let options = ParseOptions {
        strict: false,
        on_warning: Some(Box::new(|w| warnings.push(w))),
        ..Default::default()
    };
    let value = parse(document, options).unwrap();
    assert_eq!(warnings, []);
    assert_eq!(read(document, true).unwrap(), value);
    value
}

/// The limit error that both settings and both modes give for a document.
#[track_caller]
fn limited(document: &str) -> Diagnostic {
    let error = read(document, true).unwrap_err();
    assert_eq!(
        error.code,
        LimaDiagnosticCode::ResourceLimit,
        "{}",
        error.message
    );
    assert_eq!(read(document, false).unwrap_err(), error);
    error.into_diagnostic()
}

/// The limit error of a document whose limit is one of Core, in both modes.
#[track_caller]
fn limited_at(document: &str) -> Option<usize> {
    let error = limited(document);
    for strict in [true, false] {
        let core = parse_core(
            document,
            CoreOptions {
                strict,
                on_warning: None,
            },
        )
        .unwrap_err();
        assert_eq!(core.diagnostic(), &error);
    }
    assert_eq!((error.column, &error.token), (None, &None));
    error.line
}

fn length_of(value: &Value, key: &str) -> usize {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap()
        .chars()
        .count()
}

fn entries(count: usize) -> String {
    (0..count).map(|i| format!("k{i}: {i}\n")).collect()
}

/// A top-level value of `depth` nested mappings that ends in `leaf`.
fn nested(depth: usize, leaf: &str) -> String {
    let mappings: String = (0..depth)
        .map(|level| format!("{}k:\n", "  ".repeat(level)))
        .collect();
    format!("{mappings}{}{leaf}", "  ".repeat(depth))
}

#[test]
fn a_document_has_at_most_128_top_level_entries() {
    assert_eq!(
        accepted(&entries(128)).as_mapping().map(|m| m.len()),
        Some(128)
    );
    assert_eq!(limited_at(&entries(129)), Some(1));
    // Members below the top level, comments and empty lines are no top-level entries.
    let members: String = (0..500).map(|i| format!("  m{i}: {i}\n")).collect();
    let document = format!("# first\n\n{}top:\n{members}", entries(127));
    assert_eq!(
        accepted(&document)
            .get("top")
            .and_then(Value::as_mapping)
            .map(|m| m.len()),
        Some(500)
    );
}

// §2 step 4: the count precedes every error of a single line, and it counts source occurrences.
#[test]
fn the_entries_are_counted_before_any_line_is_read() {
    assert_eq!(
        limited_at(&format!("bad: \"\\q\"\n{}", entries(128))),
        Some(1)
    );
    assert_eq!(limited_at(&"same: 1\n".repeat(129)), Some(1));
    assert_eq!(
        limited_at(&format!("{}\"quoted\\q\":", entries(128))),
        Some(1)
    );
    // A line that is no entry is not counted: with 128 entries it is read, and refused as itself.
    let error = read(&format!("{}not an entry", entries(128)), true).unwrap_err();
    assert_eq!(
        (error.code, error.line),
        (LimaDiagnosticCode::UnrecognizedLine, Some(129))
    );
}

#[test]
fn a_key_has_at_most_128_code_points_after_decoding() {
    for character in ["k", "é", "語", "𐀀"] {
        let key = character.repeat(128);
        for document in [
            format!("{key}: 1"),
            format!("\"{key}\": 1"),
            format!("a: {{'{key}': 1}}"),
        ] {
            let value = accepted(&document);
            let holder = value.get("a").unwrap_or(&value);
            assert_eq!(holder.get(&key), Some(&Value::Integer(1)));
        }
        let longer = format!("{key}{character}");
        assert_eq!(limited_at(&format!("a: 1\n{longer}: 1")), Some(2));
        assert_eq!(
            limited_at(&format!("a: 1\nb:\n  - \"{longer}\": 1")),
            Some(3)
        );
        assert_eq!(limited_at(&format!("a: {{{longer}: 1}}")), Some(1));
    }
    // The decoded key is measured, not its spelling.
    let escaped = format!("\"{}\": 1", "\\u00e9".repeat(128));
    assert_eq!(
        accepted(&escaped).get(&"é".repeat(128)),
        Some(&Value::Integer(1))
    );
    assert_eq!(
        limited_at(&format!("\"{}\": 1", "\\u00e9".repeat(129))),
        Some(1)
    );
}

#[test]
fn a_string_has_at_most_16384_code_points() {
    // A string of 16,384 characters of four bytes each would be a document over the byte limit.
    for character in ["x", "é", "語"] {
        let text = character.repeat(16384);
        // Two lines of a block scalar and the line break between them. The header `|` adds one at the end.
        let lines =
            |first: usize| format!("{}\n  {}", character.repeat(first), character.repeat(8192));
        for document in [
            format!("a: {text}"),
            format!("a: \"{text}\""),
            format!("a: '{text}'"),
            format!("a: [{text}]"),
            format!("a: |\n  {}", lines(8190)),
            format!("a: |-\n  {}", lines(8191)),
        ] {
            let value = accepted(&document);
            let item = value.get("a").unwrap();
            let string = item.as_sequence().map_or(item, |items| &items[0]);
            assert_eq!(string.as_str().map(|s| s.chars().count()), Some(16384));
        }
        assert_eq!(limited_at(&format!("k: 1\na: {text}{character}")), Some(2));
        assert_eq!(
            limited_at(&format!("k: 1\na: \"{text}{character}\"")),
            Some(2)
        );
        assert_eq!(
            limited_at(&format!("k: 1\na: [1, {text}{character}]")),
            Some(2)
        );
        assert_eq!(
            limited_at(&format!("k: 1\na:\n  - {text}{character}")),
            Some(3)
        );
        // A block scalar is refused at its header, whichever line makes it too long.
        assert_eq!(
            limited_at(&format!("k: 1\na: |\n  {}", lines(8191))),
            Some(2)
        );
        assert_eq!(
            limited_at(&format!("k: 1\na: |-\n  {}", lines(8192))),
            Some(2)
        );
    }
    // The decoded string is measured: 16,384 escapes of six characters each fit the document and the bound.
    let escaped = format!("a: \"{}\"", "\\t".repeat(16384));
    assert_eq!(length_of(&accepted(&escaped), "a"), 16384);
    assert_eq!(
        limited_at(&format!("a: \"{}\"", "\\t".repeat(16385))),
        Some(1)
    );
}

#[test]
fn a_number_is_under_the_string_bound_only_as_a_string() {
    // A float of 16,387 characters is a float.
    let long_float = format!("a: 1.{}", "0".repeat(16385));
    assert_eq!(accepted(&long_float).get("a"), Some(&Value::Float(1.0)));
    // An integer outside the safe range is kept as text in non-strict mode, and that text is too long.
    let long_integer = format!("a: {}", "9".repeat(16385));
    let strict = read(&long_integer, true).unwrap_err();
    assert_eq!(
        (strict.code, strict.line),
        (LimaDiagnosticCode::InvalidNumber, Some(1))
    );
    let lenient = read(&long_integer, false).unwrap_err();
    assert_eq!(
        (lenient.code, lenient.line),
        (LimaDiagnosticCode::ResourceLimit, Some(1))
    );
}

#[test]
fn a_top_level_value_is_at_most_16_containers_deep() {
    let deepest = accepted(&nested(16, "leaf: 1"));
    let mut value = &deepest;
    for _ in 0..16 {
        value = value.get("k").unwrap();
    }
    assert_eq!(value.get("leaf"), Some(&Value::Integer(1)));
    assert_eq!(limited_at(&nested(17, "leaf: 1")), Some(1));
    // Flow collections, sequences and object items are containers like any other, and an empty one counts.
    accepted(&nested(15, "leaf: [1]"));
    assert_eq!(limited_at(&nested(15, "leaf: [{}]")), Some(1));
    assert_eq!(limited_at(&nested(16, "leaf: []")), Some(1));
    let items = |depth: usize, item: &str| {
        format!("{}\n{}{item}", nested(depth, "leaf:"), "  ".repeat(depth))
    };
    accepted(&items(15, "- 1"));
    accepted(&items(14, "- a: 1"));
    assert_eq!(limited_at(&items(16, "- 1")), Some(1));
    assert_eq!(limited_at(&items(15, "- a: 1")), Some(1));
    assert_eq!(
        limited_at(&format!("a: 1\n{}", items(14, "- a: {}"))),
        Some(1)
    );
}

// §2 step 5: the depth is checked when the whole document is read, so an error of one line precedes it.
#[test]
fn the_depth_is_checked_after_every_line() {
    let document = format!("{}\nlast: \"\\q\"", nested(17, "leaf: 1"));
    let error = read(&document, true).unwrap_err();
    assert_eq!(
        (error.code, error.line),
        (LimaDiagnosticCode::InvalidEscape, Some(19))
    );
    let mut warnings = Vec::new();
    let options = ParseOptions {
        strict: false,
        on_warning: Some(Box::new(|w| warnings.push(w))),
        ..Default::default()
    };
    let error = parse(&document, options).unwrap_err();
    assert_eq!(
        (error.code, error.line),
        (LimaDiagnosticCode::ResourceLimit, Some(1))
    );
    assert_eq!(
        warnings
            .iter()
            .map(|w| (w.code, w.line))
            .collect::<Vec<_>>(),
        [(LimaDiagnosticCode::InvalidEscape, Some(19))]
    );
}

#[test]
fn a_resolved_value_is_at_most_16_containers_deep() {
    // `x` is one container around a copy of `k`.
    let copied = |depth: usize| format!("{}\nx:\n  y: ${{k}}", nested(depth, "leaf: 1"));
    let value = accepted(&copied(15));
    assert_eq!(value.get("x").and_then(|x| x.get("y")), value.get("k"));
    let error = limited(&copied(16));
    assert_eq!(
        (error.line, error.column, error.token.as_deref()),
        (Some(19), Some(6), Some("${k}"))
    );
    // Core reads the same document: the reference is text there.
    assert!(parse_core(copied(16), CoreOptions::default()).is_ok());
}

#[test]
fn a_result_has_at_most_65536_nodes_with_its_root() {
    // The root, a sequence of 1,001 nodes with 64 copies of it, and a sequence that fills the rest.
    let document = |filler: usize| {
        let copies: String = (0..64).map(|i| format!("r{i}: ${{a}}\n")).collect();
        format!(
            "a: [{}]\n{copies}fill: [{}]",
            vec!["0"; 1000].join(", "),
            vec!["0"; filler].join(", ")
        )
    };
    let nodes = |filler: usize| 1 + 65 * 1001 + 1 + filler;
    assert_eq!((nodes(469), nodes(470)), (65536, 65537));
    let value = accepted(&document(469));
    assert_eq!(value.get("r63"), value.get("a"));
    let error = limited(&document(470));
    assert_eq!(
        (error.line, error.column, error.token.as_deref()),
        (Some(2), Some(5), Some("${a}"))
    );
    // Core copies nothing and has no such bound.
    assert!(parse_core(document(470), CoreOptions::default()).is_ok());
}

#[test]
fn an_interpolated_string_has_at_most_16384_code_points() {
    for character in ["y", "é", "𐀀"] {
        let half = character.repeat(8192);
        let value = accepted(&format!("p: {half}\nx: ${{p}}${{p}}"));
        assert_eq!(length_of(&value, "x"), 16384);
        let error = limited(&format!("p: {half}\nx: ${{p}}${{p}}!"));
        assert_eq!(
            (error.line, error.column, error.token.as_deref()),
            (Some(2), Some(4), Some("${p}"))
        );
        // An escaped dollar is one code point of the result.
        let escaped = |filler: usize| format!("p: {half}\nx: $$${{p}}{}", "a".repeat(filler));
        assert_eq!(length_of(&accepted(&escaped(8191)), "x"), 16384);
        let error = limited(&escaped(8192));
        assert_eq!(
            (error.line, error.column, error.token.as_deref()),
            (Some(2), Some(6), Some("${p}"))
        );
    }
}

#[test]
fn a_chain_of_references_has_at_most_8_edges() {
    let chain = |edges: usize| {
        let links: String = (0..edges)
            .map(|i| format!("k{i}: ${{k{}}}\n", i + 1))
            .collect();
        format!("{links}k{edges}: end")
    };
    let end = Value::String("end".to_owned());
    assert_eq!(accepted(&chain(8)).get("k0"), Some(&end));
    // The ninth edge is not followed: the first reference is unresolved, and the others still resolve.
    let error = read(&chain(9), true).unwrap_err();
    assert_eq!(error.code, LimaDiagnosticCode::UnresolvedReference);
    assert_eq!(
        (error.line, error.column, error.token.as_deref()),
        (Some(1), Some(5), Some("${k1}"))
    );
    let value = read(&chain(9), false).unwrap();
    assert_eq!(value.get("k0"), Some(&Value::String("${k1}".to_owned())));
    assert_eq!(value.get("k1"), Some(&end));
}
