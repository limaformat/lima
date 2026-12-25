//! The API of §2 as Rust has it: the entry points, the options and their defaults, the values, the error, the
//! warnings, and a document given as text or as bytes. The conformance corpus covers the language through the probe.

use std::error::Error;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Arc;
use std::thread;

use lima::{
    parse, parse_core, CoreOptions, Diagnostic, Instant, LimaDiagnosticCode, LimaError, Mapping, ParseMode,
    ParseOptions, Value,
};

fn read(document: &str) -> Value {
    parse(document, ParseOptions::default()).unwrap()
}

fn text(text: &str) -> Value {
    Value::from(text)
}

fn mapping<const N: usize>(members: [(&str, Value); N]) -> Value {
    Value::Mapping(members.into_iter().map(|(key, value)| (key.to_owned(), value)).collect())
}

/// The value and the warnings of a non-strict call.
fn lenient(document: &str) -> (Value, Vec<Diagnostic>) {
    let mut warnings = Vec::new();
    let on_warning: Option<lima::WarningCallback<'_>> = Some(Box::new(|warning| warnings.push(warning)));
    let value = parse(document, ParseOptions { strict: false, on_warning, ..Default::default() }).unwrap();
    (value, warnings)
}

/// The options of a call in the references mode with these partials.
fn with(partials: Option<&Mapping>) -> ParseOptions<'_> {
    ParseOptions { mode: ParseMode::References { partials }, ..Default::default() }
}

/// Run a call on a thread with a stack of this many bytes.
fn on_a_stack_of<T: Send + 'static>(bytes: usize, call: impl FnOnce() -> T + Send + 'static) -> T {
    thread::Builder::new().stack_size(bytes).spawn(call).unwrap().join().unwrap()
}

#[test]
fn default_options_are_the_defaults_of_the_specification() {
    let options = ParseOptions::default();
    assert_eq!(options.mode, ParseMode::References { partials: None });
    assert!(options.strict);
    assert!(options.on_warning.is_none());
    let options = CoreOptions::default();
    assert!(options.strict);
    assert!(options.on_warning.is_none());
    assert_eq!(ParseMode::default(), ParseMode::References { partials: None });
}

#[test]
fn a_document_is_a_mapping_of_the_eight_kinds() {
    let document =
        "s: text\ni: -12\nf: 1.50\nb: true\nn: null\nd: 2024-03-01T09:00:00+01:00\nl: [1, 2.0]\nm:\n  k: v\n";
    let expected = mapping([
        ("s", text("text")),
        ("i", Value::Integer(-12)),
        ("f", Value::Float(1.5)),
        ("b", Value::Boolean(true)),
        ("n", Value::Null),
        ("d", Value::Instant(Instant { epoch_seconds: 1_709_280_000 })),
        ("l", Value::Sequence(vec![Value::Integer(1), Value::Float(2.0)])),
        ("m", mapping([("k", text("v"))])),
    ]);
    assert_eq!(read(document), expected);
    assert_eq!(parse_core(document, CoreOptions::default()).unwrap(), expected);
}

#[test]
fn integers_and_floats_stay_apart_and_zero_has_no_sign() {
    let value = read("a: 1\nb: 1.0\nc: 1e0\nd: -0\ne: -0.0");
    assert_eq!(value.get("a"), Some(&Value::Integer(1)));
    assert_eq!(value.get("b"), Some(&Value::Float(1.0)));
    assert_eq!(value.get("c"), Some(&Value::Float(1.0)));
    assert_eq!(value.get("d"), Some(&Value::Integer(0)));
    let Some(Value::Float(zero)) = value.get("e") else { panic!("e is a float") };
    assert!(*zero == 0.0 && zero.is_sign_positive());
}

#[test]
fn the_accessors_read_a_value_by_its_kind() {
    let value = read("name: Ada\ntags: [a, b]");
    assert_eq!(value.get("name").and_then(Value::as_str), Some("Ada"));
    assert_eq!(value.get("tags").and_then(Value::as_sequence), Some(&[text("a"), text("b")][..]));
    assert_eq!(value.as_mapping().map(Mapping::len), Some(2));
    assert_eq!(value.get("missing"), None);
    assert_eq!(text("x").get("name"), None);
    assert_eq!(text("x").as_mapping(), None);
    assert_eq!(value.as_str(), None);
    assert_eq!(value.as_sequence(), None);
}

#[test]
fn a_string_is_built_from_text_and_shared_by_its_clones() {
    assert_eq!(Value::from("x"), Value::String(Arc::from("x")));
    assert_eq!(Value::from(String::from("x")), Value::from("x"));
    let value = Value::from("x".repeat(64));
    assert!(same_text(&value, &value.clone()));
}

#[test]
fn a_string_built_from_an_arc_shares_the_callers_text() {
    let text: Arc<str> = Arc::from("shared text");
    let caller = Value::String(text.clone());
    assert!(same_text(&Value::from(text), &caller));
}

/// Whether two strings are one allocation.
fn same_text(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::String(a), Value::String(b)) => Arc::ptr_eq(a, b),
        _ => panic!("{a:?} and {b:?} are not two strings"),
    }
}

// §9.3: a lone token copies its value. The copies of a string are one text in memory, however many there are and
// however the string was read: as a slice of the document, built from a quoted or a block scalar or by an
// interpolation, inside a copied collection, or supplied in a partial.
#[test]
fn the_copies_of_a_string_share_its_text() {
    let document = "plain: Notes\nquoted: \"a\\tb\"\nblock: |\n  line\nbuilt: ${plain} and ${quoted}\ntags:\n  - x\n\
        one:\n  plain: ${plain}\n  quoted: ${quoted}\n  block: ${block}\n  built: ${built}\n  tags: ${tags}\n\
        two: ${one}\nsupplied: $(p)\nagain: $(p)\nthird: ${again}";
    let partials = Mapping::from([("p".to_owned(), Value::from("from a partial"))]);
    let value = parse(document, with(Some(&partials))).unwrap();
    let at = |path: &[&str]| path.iter().fold(&value, |value, key| value.get(key).unwrap());
    for key in ["plain", "quoted", "block", "built"] {
        assert_eq!(at(&[key]), at(&["one", key]), "{key}");
        for copy in ["one", "two"] {
            assert!(same_text(at(&[key]), at(&[copy, key])), "{key} and its copy in {copy}");
        }
    }
    let first = |path: &[&str]| &at(path).as_sequence().unwrap()[0];
    assert!(same_text(first(&["tags"]), first(&["one", "tags"])));
    assert!(same_text(first(&["tags"]), first(&["two", "tags"])));
    assert_eq!(at(&["supplied"]), &text("from a partial"));
    assert!(same_text(at(&["supplied"]), at(&["again"])));
    assert!(same_text(at(&["supplied"]), at(&["third"])));
}

#[test]
fn a_partial_string_shares_the_callers_text() {
    let supplied = Value::String(Arc::from("from a partial"));
    let partials = Mapping::from([("p".to_owned(), supplied.clone())]);
    let result = parse("a: $(p)", with(Some(&partials))).unwrap();
    assert!(same_text(result.get("a").unwrap(), &supplied));
}

#[test]
fn core_keeps_a_reference_as_text() {
    let document = "a: 1\nb: ${a}\nc: $$";
    let core = mapping([("a", Value::Integer(1)), ("b", text("${a}")), ("c", text("$$"))]);
    assert_eq!(parse_core(document, CoreOptions::default()).unwrap(), core);
    assert_eq!(parse(document, ParseOptions { mode: ParseMode::Core, ..Default::default() }).unwrap(), core);
    assert_eq!(read(document), mapping([("a", Value::Integer(1)), ("b", Value::Integer(1)), ("c", text("$"))]));
}

// §2 step 1 leaves a call nothing to fail. The partials are part of the references mode, so Core mode has none: the
// example at `ParseMode` checks that a call with both does not compile. No partials and an empty set read alike.
#[test]
fn the_references_mode_holds_the_partials() {
    let partials = Mapping::from([("p".to_owned(), Value::Integer(7))]);
    assert_eq!(parse("a: $(p)", with(Some(&partials))).unwrap(), mapping([("a", Value::Integer(7))]));
    let core = ParseOptions { mode: ParseMode::Core, ..Default::default() };
    assert_eq!(parse("a: $(p)", core).unwrap(), mapping([("a", text("$(p)"))]));
    let empty = Mapping::new();
    for document in ["a: 1\nb: ${a}", "a: $(p)", "junk"] {
        assert_eq!(parse(document, with(Some(&empty))), parse(document, with(None)), "{document}");
        assert_eq!(parse(document, with(None)), parse(document, ParseOptions::default()), "{document}");
    }
}

#[test]
#[allow(deprecated)]
fn parse_references_is_parse() {
    let partials = Mapping::from([("p".to_owned(), Value::Integer(7))]);
    for document in ["a: $(p)\nb: [${a}, x]", "a: ${missing}", "junk"] {
        assert_eq!(lima::parse_references(document, with(Some(&partials))), parse(document, with(Some(&partials))));
    }
}

#[test]
fn an_error_is_a_standard_error_with_the_diagnostic_fields() {
    let error = parse("a: 1\na: 2", ParseOptions::default()).unwrap_err();
    assert_eq!(error.code, LimaDiagnosticCode::DuplicateKey);
    assert_eq!(error.code.as_str(), "DUPLICATE_KEY");
    assert_eq!(error.code.to_string(), "DUPLICATE_KEY");
    assert_eq!((error.line, error.key.as_deref()), (Some(2), Some("a")));
    assert_eq!((error.column, &error.token, &error.partial, &error.path), (None, &None, &None, &None));
    assert_eq!(error.to_string(), error.message);
    assert_eq!(error.diagnostic().to_string(), error.message);

    let error = parse("a: 1\nb: é ${missing}", ParseOptions::default()).unwrap_err();
    assert_eq!(error.code, LimaDiagnosticCode::UnresolvedReference);
    assert_eq!((error.line, error.column, error.token.as_deref()), (Some(2), Some(6), Some("${missing}")));

    // It crosses threads and converts into the boxed errors of `?`.
    fn fails() -> Result<Value, Box<dyn Error + Send + Sync>> {
        Ok(parse("junk", ParseOptions::default())?)
    }
    let boxed = fails().unwrap_err();
    let error = boxed.downcast_ref::<LimaError>().unwrap();
    assert_eq!(error.code, LimaDiagnosticCode::UnrecognizedLine);
    assert_eq!(error.clone().into_diagnostic(), *error.diagnostic());
}

#[test]
fn warnings_reach_the_callback_in_order_with_their_fields() {
    let (value, warnings) = lenient("a: \"\\q\"\njunk\nb: ${missing}\nb: 1 ${a.b}");
    assert_eq!(value, mapping([("a", text("\\q")), ("b", text("1 ${a.b}"))]));
    let fields: Vec<_> = warnings.iter().map(|w| (w.code.as_str(), w.line, w.column, w.token.as_deref())).collect();
    assert_eq!(
        fields,
        [
            ("INVALID_ESCAPE", Some(1), None, None),
            ("UNRECOGNIZED_LINE", Some(2), None, None),
            ("DUPLICATE_KEY", Some(4), None, None),
            ("UNRESOLVED_REFERENCE", Some(4), Some(6), Some("${a.b}")),
        ]
    );
    assert_eq!(warnings[2].key.as_deref(), Some("b"));
}

#[test]
fn a_warning_is_the_diagnostic_its_strict_error_would_be() {
    for document in
        ["d: 2024-00-01", "n: 18446744073709551616", "a: \"\\a\"", "a: 1\na: 2", "junk", "x: True", "a: ${b}"]
    {
        let (_, warnings) = lenient(document);
        let error = parse(document, ParseOptions::default()).unwrap_err();
        assert_eq!(&warnings[0], error.diagnostic(), "{document}");
    }
}

#[test]
fn a_strict_call_reports_no_warning_and_a_callback_changes_no_value() {
    let document = "a: 1\nb: [x, ${a}]";
    let mut warnings = Vec::new();
    let options = ParseOptions { on_warning: Some(Box::new(|warning| warnings.push(warning))), ..Default::default() };
    let value = parse(document, options).unwrap();
    assert!(warnings.is_empty());
    assert_eq!(value, read(document));

    let silent = parse("a: 1\na: 2", ParseOptions { strict: false, ..Default::default() }).unwrap();
    assert_eq!(silent, lenient("a: 1\na: 2").0);
}

#[test]
fn a_panic_in_the_callback_propagates() {
    let options = CoreOptions { strict: false, on_warning: Some(Box::new(|_| panic!("the callback's own panic"))) };
    let panic = catch_unwind(AssertUnwindSafe(|| parse_core("a: 1\na: 2", options))).unwrap_err();
    assert_eq!(panic.downcast_ref::<&str>(), Some(&"the callback's own panic"));
}

#[test]
fn text_and_bytes_read_alike() {
    let document = "größe: 'Zoë'\nlist: [1, \"\\u00e9\"]\n";
    let expected = mapping([("größe", text("Zoë")), ("list", Value::Sequence(vec![Value::Integer(1), text("é")]))]);
    let options = ParseOptions::default;
    assert_eq!(parse(document, options()).unwrap(), expected);
    assert_eq!(parse(document.as_bytes(), options()).unwrap(), expected);
    // Owned text and owned bytes, borrowed and by value.
    let (string, bytes): (String, Vec<u8>) = (document.into(), document.into());
    assert_eq!(parse(&string, options()).unwrap(), expected);
    assert_eq!(parse(&bytes, options()).unwrap(), expected);
    assert_eq!(parse(string, options()).unwrap(), expected);
    assert_eq!(parse(bytes, options()).unwrap(), expected);
    assert_eq!(parse(b"a: 1", options()).unwrap(), mapping([("a", Value::Integer(1))]));
    assert_eq!(parse_core(document.as_bytes(), CoreOptions::default()).unwrap(), expected);
    // A byte order mark is a character of the document (§2 step 3), also when the document is bytes.
    let marked = parse(b"\xef\xbb\xbfa: 1", ParseOptions { strict: false, ..Default::default() }).unwrap();
    assert_eq!(marked, mapping([("\u{feff}a", Value::Integer(1))]));
}

#[test]
fn ill_formed_bytes_are_reported_at_their_physical_line() {
    let cases: [(&[u8], usize); 9] = [
        (b"\xff", 1),
        (b"a: 1\nb: \xff", 2),
        (b"a: 1\r\nb: 2\r\n\xc3\x28", 3),
        // A surrogate, an overlong form, a truncated character and a code point beyond U+10FFFF.
        (b"a\rb\rc\xed\xa0\x80", 3),
        (b"x: \xc0\x80", 1),
        (b"k: 1\n\n\nk: \xe2\x82", 4),
        (b"\r\n\r\xf4\x90\x80\x80", 3),
        // CR before the bytes and LF after them are two breaks around the line.
        (b"a\r\xff\nb", 2),
        (b"a: 1\n# \x80 in a comment\n", 2),
    ];
    for (document, line) in cases {
        for strict in [true, false] {
            let error = parse(document, ParseOptions { strict, ..Default::default() }).unwrap_err();
            assert_eq!((error.code, error.line), (LimaDiagnosticCode::InvalidDocument, Some(line)), "{document:?}");
            let error = parse_core(document, CoreOptions { strict, on_warning: None }).unwrap_err();
            assert_eq!((error.code, error.line), (LimaDiagnosticCode::InvalidDocument, Some(line)), "{document:?}");
        }
    }
}

#[test]
fn the_document_is_validated_to_its_end_before_the_byte_limit() {
    let mut document = vec![b'#'; 70_000];
    document.extend_from_slice(b"\n\xff");
    let error = parse(&document, ParseOptions::default()).unwrap_err();
    assert_eq!((error.code, error.line), (LimaDiagnosticCode::InvalidDocument, Some(2)));
}

#[test]
fn partials_are_validated_before_the_document() {
    let partials = Mapping::from([("bad.name".to_owned(), Value::Null)]);
    let error = parse(b"\xff", with(Some(&partials))).unwrap_err();
    assert_eq!(error.code, LimaDiagnosticCode::InvalidPartial);
}

#[test]
fn the_byte_limit_counts_the_bytes_of_utf8() {
    let empty = Value::Mapping(Mapping::new());
    let ascii = format!("#{}", "x".repeat(65_535));
    let accented = format!("#x{}", "é".repeat(32_767));
    for document in [ascii, accented] {
        assert_eq!(document.len(), 65_536);
        assert_eq!(parse(&document, ParseOptions::default()).unwrap(), empty);
        assert_eq!(parse(document.as_bytes(), ParseOptions::default()).unwrap(), empty);
        for over in [format!("{document}x"), format!("{document}\n")] {
            let error = parse_core(&over, CoreOptions { strict: false, on_warning: None }).unwrap_err();
            assert_eq!((error.code, error.line), (LimaDiagnosticCode::ResourceLimit, Some(1)));
            assert_eq!(parse(over.as_bytes(), ParseOptions::default()).unwrap_err(), error);
        }
    }
}

#[test]
fn an_instant_displays_as_its_utc_spelling() {
    for (epoch_seconds, spelling) in [
        (0, "1970-01-01T00:00:00Z"),
        (-1, "1969-12-31T23:59:59Z"),
        (951_782_400, "2000-02-29T00:00:00Z"),
        (-62_135_596_800, "0001-01-01T00:00:00Z"),
        (253_402_300_799, "9999-12-31T23:59:59Z"),
    ] {
        assert_eq!(Instant { epoch_seconds }.to_string(), spelling);
        assert_eq!(read(&format!("d: {spelling}")).get("d"), Some(&Value::Instant(Instant { epoch_seconds })));
    }
    // Every spelling of the grammar reads to the instant that displays as it.
    for spelling in ["1900-02-28T23:59:59Z", "1900-03-01T00:00:00Z", "2024-02-29T12:34:56Z", "2023-12-31T23:59:59Z"] {
        let Some(Value::Instant(instant)) = read(&format!("d: {spelling}")).get("d").cloned() else {
            panic!("{spelling} is an instant")
        };
        assert_eq!(instant.to_string(), spelling);
    }
    // A count outside the years of a document still displays, with the sign ISO 8601 gives a longer year.
    assert_eq!(Instant { epoch_seconds: 253_402_300_800 }.to_string(), "+010000-01-01T00:00:00Z");
    assert_eq!(Instant { epoch_seconds: -62_167_219_200 }.to_string(), "0000-01-01T00:00:00Z");
    assert_eq!(Instant { epoch_seconds: -62_167_219_201 }.to_string(), "-000001-12-31T23:59:59Z");
    assert!(Instant { epoch_seconds: i64::MAX }.to_string().ends_with('Z'));
    assert!(Instant { epoch_seconds: i64::MIN }.to_string().starts_with('-'));
}

/// The document of the most nested mappings the byte limit holds, one space deeper each line.
fn deepest_mappings(lines: usize) -> String {
    (0..lines).map(|level| format!("{}k:\n", " ".repeat(level))).collect()
}

/// The document of the most nested object items the byte limit holds.
fn deepest_items(lines: usize) -> String {
    (0..lines).map(|level| format!("{}- k:\n", " ".repeat(2 * level))).fold("k:\n".to_owned(), |all, line| all + &line)
}

// §2 checks the depth only after the whole document is read, and a document within the byte limit nests a few
// hundred levels deep. Reading and releasing it does not use the thread's stack once per level.
#[test]
fn the_deepest_documents_read_to_their_depth_error_on_a_small_stack() {
    for document in [deepest_mappings(359), deepest_items(254)] {
        assert!(document.len() <= 65_536 && document.len() > 64_000, "{}", document.len());
        for strict in [true, false] {
            let document = document.clone();
            let error = on_a_stack_of(64 * 1024, move || {
                parse(&document, ParseOptions { strict, ..Default::default() }).unwrap_err()
            });
            assert_eq!((error.code, error.line), (LimaDiagnosticCode::ResourceLimit, Some(1)));
            assert!(error.message.contains("depth"), "{}", error.message);
        }
    }
}

#[test]
fn a_deep_value_that_a_duplicate_key_replaces_is_released_on_a_small_stack() {
    let document = format!("{}k: 1\n", deepest_mappings(300));
    let value = on_a_stack_of(64 * 1024, move || {
        parse_core(&document, CoreOptions { strict: false, on_warning: None }).unwrap()
    });
    assert_eq!(value, mapping([("k", Value::Integer(1))]));
}

// References recurse within the limits of §7: eight edges, each through sixteen levels. The deepest such document
// is read within the smallest stack a main thread starts with on the three systems, one mebibyte. An unoptimised
// build has used about a third of it where this was measured, so another system's larger frames still fit.
#[test]
fn the_deepest_references_resolve_within_a_bounded_stack() {
    let mut document = String::new();
    for hop in 0..9 {
        document += &format!("h{hop}:\n");
        for level in 1..15 {
            document += &format!("{}k:\n", "  ".repeat(level));
        }
        let leaf = if hop < 8 { format!("${{h{}}}", hop + 1) } else { "1".to_owned() };
        document += &format!("{}v: [{leaf}]\n", "  ".repeat(15));
    }
    for strict in [true, false] {
        let document = document.clone();
        let error = on_a_stack_of(1024 * 1024, move || {
            parse(&document, ParseOptions { strict, ..Default::default() }).unwrap_err()
        });
        assert_eq!(error.code, LimaDiagnosticCode::ResourceLimit);
        assert_eq!((error.line, error.column, error.token.as_deref()), (Some(16), Some(35), Some("${h1}")));
    }
}
