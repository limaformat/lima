//! §10: a message names its subject, and §10.1: it carries the hint of its form. The conformance runner compares
//! the structured fields of a diagnostic and never its text, so the crate checks its own messages here.

use lima::{parse, Diagnostic, LimaDiagnosticCode, LimaError, Mapping, ParseMode, ParseOptions, Value};

fn strict_error(document: impl AsRef<[u8]>) -> LimaError {
    parse(document, ParseOptions::default()).unwrap_err()
}

fn warnings(document: &str) -> (Value, Vec<Diagnostic>) {
    let mut warnings = Vec::new();
    let options =
        ParseOptions { strict: false, on_warning: Some(Box::new(|w| warnings.push(w))), ..Default::default() };
    let value = parse(document, options).unwrap();
    (value, warnings)
}

/// Whether a character could hide or reorder the text around it: a control, a line or paragraph separator or a
/// bidirectional control.
fn is_unsafe_in_a_message(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{2028}' | '\u{2029}' | '\u{61c}' | '\u{200e}' | '\u{200f}')
        || ('\u{202a}'..='\u{202e}').contains(&c)
        || ('\u{2066}'..='\u{2069}').contains(&c)
}

#[track_caller]
fn assert_message(diagnostic: &Diagnostic, code: &str, parts: &[&str]) {
    assert_eq!(diagnostic.code.as_str(), code, "{}", diagnostic.message);
    for part in parts {
        assert!(diagnostic.message.contains(part), "{:?} lacks {part:?}", diagnostic.message);
    }
    assert!(!diagnostic.message.chars().any(is_unsafe_in_a_message), "{:?}", diagnostic.message);
}

fn repeated(text: &str, count: usize) -> String {
    text.repeat(count)
}

fn nested(levels: usize) -> String {
    (0..levels).map(|level| format!("{}k:\n", "  ".repeat(level))).collect()
}

#[test]
fn a_document_message_names_its_line_and_its_subject() {
    let x16385 = repeated("x", 16385);
    let long_token = format!("${{{}}}", repeated("x", 150));
    let long_number = repeated("9", 121);
    let cases: Vec<(String, &str, Vec<String>)> = vec![
        // A bad escape names its spelling, a date or number its value, a duplicate its decoded key.
        ("a: \"\\0\"".into(), "INVALID_ESCAPE", vec!["invalid escape: \"\\\\0\" at line 1".into()]),
        ("a: \"ok\\n \\a\"".into(), "INVALID_ESCAPE", vec!["\"\\\\a\" at line 1".into()]),
        ("a: 2024-02-30".into(), "INVALID_DATE", vec!["invalid date: \"2024-02-30\" at line 1".into()]),
        ("a: 1\nd: 2024-00-01".into(), "INVALID_DATE", vec!["\"2024-00-01\" at line 2".into()]),
        ("d: 2024-01-01 10:00\nx: 1".into(), "INVALID_DATE", vec!["\"2024-01-01 10:00\" at line 1".into()]),
        ("a: 1e500".into(), "INVALID_NUMBER", vec!["\"1e500\" at line 1".into()]),
        ("n: [1, -2e-324]".into(), "INVALID_NUMBER", vec!["\"-2e-324\" at line 1".into()]),
        ("n: 18446744073709551616".into(), "INVALID_NUMBER", vec!["\"18446744073709551616\" at line 1".into()]),
        ("\"a\\u0062\\n\": 1\n\"ab\\n\": 2".into(), "DUPLICATE_KEY", vec!["\"ab\\n\" at line 2".into()]),
        ("a: 1\n\na: 2".into(), "DUPLICATE_KEY", vec!["duplicate key: \"a\" at line 3".into()]),
        // The other Core rows name the line, item or value they refuse.
        ("a: \"half".into(), "INVALID_QUOTE", vec!["unclosed quoted value: \"\\\"half\" at line 1".into()]),
        (
            "a: \"closed\" trailing".into(),
            "INVALID_QUOTE",
            vec!["text after closing quote: \"\\\"closed\\\" trailing\" at line 1".into()],
        ),
        ("a: 1\n  half  ".into(), "INVALID_INDENTATION", vec!["\"half\" at line 2".into()]),
        ("list:\n  - - item".into(), "INVALID_INDENTATION", vec!["\"- - item\" at line 2".into()]),
        ("a:\n  - x\n  k: 1".into(), "INVALID_INDENTATION", vec!["\"k: 1\" at line 3".into()]),
        ("a: 1\nhalf  ".into(), "UNRECOGNIZED_LINE", vec!["unrecognised line: \"half\" at line 2".into()]),
        ("\"unclosed key: value".into(), "UNRECOGNIZED_LINE", vec!["\"\\\"unclosed key: value\" at line 1".into()]),
        ("a: [1, 2".into(), "INVALID_FLOW_SYNTAX", vec!["\"[1, 2\" at line 1".into()]),
        ("a: [[1] extra]".into(), "INVALID_FLOW_SYNTAX", vec!["\"[1] extra\" at line 1".into()]),
        ("a: {k: [1]}".into(), "INVALID_FLOW_SYNTAX", vec!["\"[1]\" at line 1".into()]),
        ("a: [1,,2]".into(), "INVALID_FLOW_SYNTAX", vec!["empty flow item in \"[1,,2]\" at line 1".into()]),
        ("a: [1,]".into(), "INVALID_FLOW_SYNTAX", vec!["trailing comma in \"[1,]\" at line 1".into()]),
        ("a: {no colon, k: 1}".into(), "INVALID_FLOW_SYNTAX", vec!["\"no colon\" at line 1".into()]),
        ("a: {@bad key: 1}".into(), "INVALID_FLOW_SYNTAX", vec!["\"@bad key\" at line 1".into()]),
        ("a:\n  - [1, 2]".into(), "INVALID_FLOW_SYNTAX", vec!["\"[1, 2]\" at line 2".into()]),
        ("a: &anchor\ttext".into(), "UNSUPPORTED_YAML", vec!["\"&anchor\\ttext\" at line 1".into()]),
        ("x: True".into(), "UNSUPPORTED_YAML", vec!["\"True\" at line 1".into()]),
        ("a: >-".into(), "UNSUPPORTED_YAML", vec!["\">-\" at line 1".into()]),
        ("01: first".into(), "UNSUPPORTED_YAML", vec!["\"01\" at line 1".into()]),
        ("x: a\u{a0}".into(), "UNSUPPORTED_YAML", vec!["U+00A0".into(), "at line 1".into()]),
        ("\u{a0}a: 1".into(), "UNSUPPORTED_YAML", vec!["U+00A0 in structural whitespace at line 1".into()]),
        ("a:\n  - |".into(), "UNSUPPORTED_YAML", vec!["\"- |\" at line 2".into()]),
        // A token message holds the spelling of its token, however long.
        ("a: 1\nb: see ${missing}".into(), "UNRESOLVED_REFERENCE", vec!["\"${missing}\" at line 2".into()]),
        (format!("a: {long_token}"), "UNRESOLVED_REFERENCE", vec![format!("\"{long_token}\" at line 1")]),
        ("a: ${ bad}".into(), "INVALID_REFERENCE_SYNTAX", vec!["${ at line 1".into()]),
        ("a: $(".into(), "INVALID_REFERENCE_SYNTAX", vec!["$( at line 1".into()]),
        ("a: [1]\nb: [${a}]".into(), "INVALID_REFERENCE_SHAPE", vec!["\"${a}\" at line 2".into()]),
        ("a: {}\nb: text ${a}".into(), "INVALID_INTERPOLATION", vec!["\"${a}\" at line 2".into()]),
        // A limit names its quantity and its maximum, and the spelling that holds it.
        (
            format!("a: |\n  {x16385}"),
            "RESOURCE_LIMIT",
            vec!["block scalar length exceeds 16384: \"a: |\" at line 1".into()],
        ),
        (
            format!("k: 1\nv: {x16385}"),
            "RESOURCE_LIMIT",
            vec![format!("string length exceeds 16384: \"{}…\" at line 2", repeated("x", 120))],
        ),
        (
            format!("{}: 1", repeated("k", 129)),
            "RESOURCE_LIMIT",
            vec![format!("key length exceeds 128: \"{}…\" at line 1", repeated("k", 120))],
        ),
        (
            format!("{}{}k: 1", nested(17), "  ".repeat(17)),
            "RESOURCE_LIMIT",
            vec!["container depth exceeds 16 at line 1".into()],
        ),
        (format!("#{}", repeated("x", 65536)), "RESOURCE_LIMIT", vec!["document bytes exceeds 65536 at line 1".into()]),
        (
            (0..129).map(|i| format!("k{i}: 0\n")).collect(),
            "RESOURCE_LIMIT",
            vec!["top-level entries exceeds 128 at line 1".into()],
        ),
        (
            format!("p: {}\nx: ${{p}}${{p}}", repeated("y", 9000)),
            "RESOURCE_LIMIT",
            vec!["16384".into(), "\"${p}\" at line 2".into()],
        ),
        (
            format!("{}x:\n  y: ${{k}}", nested(17)),
            "RESOURCE_LIMIT",
            vec!["result depth exceeds 16".into(), "\"${k}\" at line 19".into()],
        ),
        // A spelling longer than 120 code points is shown by its first 120 and an ellipsis.
        (format!("n: {long_number}"), "INVALID_NUMBER", vec![format!("\"{}…\" at line 1", repeated("9", 120))]),
    ];
    for (document, code, parts) in cases {
        let parts: Vec<&str> = parts.iter().map(String::as_str).collect();
        assert_message(&strict_error(&document), code, &parts);
    }
}

#[test]
fn ill_formed_bytes_are_named_with_their_line() {
    assert_message(&strict_error(b"a: ok\r\nb: \xff"), "INVALID_DOCUMENT", &["UTF-8", "0xFF", "at line 2"]);
}

#[test]
fn a_node_limit_names_the_quantity_and_the_token() {
    let copies: String = (0..66).map(|i| format!("r{i}: ${{a}}\n")).collect();
    let document = format!("a: [{}]\n{copies}", vec!["0"; 1000].join(", "));
    assert_message(&strict_error(document), "RESOURCE_LIMIT", &["result node count exceeds 65536", "\"${a}\""]);
}

#[test]
fn a_partial_message_names_the_partial_the_path_or_the_quantity() {
    let fails = |partials: Mapping| {
        let mode = ParseMode::References { partials: Some(&partials) };
        parse("", ParseOptions { mode, ..Default::default() }).unwrap_err()
    };
    let one = |name: &str, value: Value| Mapping::from([(name.to_owned(), value)]);

    let error = fails(one("p", Value::Sequence(vec![Value::Float(0.0); 4096])));
    assert_message(&error, "INVALID_PARTIAL", &["partial nodes exceed 4096"]);
    let error = fails((0..129).map(|i| (format!("p{i}"), Value::Null)).collect());
    assert_message(&error, "INVALID_PARTIAL", &["partial count exceeds 128"]);
    let error = fails(one("bad.name", Value::Integer(1)));
    assert_message(&error, "INVALID_PARTIAL", &["\"bad.name\""]);
    let error = fails(one("settings", Value::Mapping(one("bad\nkey", Value::Float(f64::NAN)))));
    assert_message(&error, "INVALID_PARTIAL", &["\"settings.bad\\nkey\"", "not finite"]);
    let error = fails(one("p", Value::Sequence(vec![Value::Integer(1 << 53)])));
    assert_message(&error, "INVALID_PARTIAL", &["\"p[0]\"", "9007199254740992", "safe range"]);
    let error = fails(one("p", Value::from("x".repeat(16385))));
    assert_message(&error, "INVALID_PARTIAL", &["\"p\"", "16384"]);
    // No partial message has a line: a partial is not in the document.
    assert_eq!((error.line, error.column), (None, None));
}

#[test]
fn a_message_carries_the_hint_of_its_form() {
    let cases = [
        // Indentation tab, or another whitespace character before a key.
        ("a:\n\tb: 1", "INVALID_INDENTATION", "U+0009 in indentation: \"b: 1\" at line 2. Indent with spaces"),
        ("\u{3000}junk", "UNRECOGNIZED_LINE", "at line 1. U+3000 before key. Use spaces for indentation"),
        // A fullwidth colon in place of the separator.
        ("a：one", "UNRECOGNIZED_LINE", "\"a：one\" at line 1. Use U+003A followed by a space, tab or line end"),
        ("p:\n  a：one", "INVALID_INDENTATION", "at line 2. Use U+003A"),
        // Spaced key, dotted key, merge key, where the candidate is malformed.
        ("@bad key: value", "UNRECOGNIZED_LINE", "at line 1. Quote a key containing whitespace"),
        ("1_0.5: 1", "UNRECOGNIZED_LINE", "\"1_0.5: 1\" at line 1. Write \"1_0:\" with \"5:\" indented below it"),
        ("<<: *base", "UNRECOGNIZED_LINE", "\"<<: *base\" at line 1. YAML merge keys are unsupported"),
        ("l:\n  - @bad key: x", "UNRECOGNIZED_LINE", "\"- @bad key: x\" at line 2. Quote a key containing whitespace"),
        // Plain key candidate: in a mapping, dotted, and first in a sequence item.
        ("bad key: value", "UNSUPPORTED_YAML", "plain YAML key: \"bad key\" at line 1. Quote the key to keep its spelling"),
        ("a.b: 1", "UNSUPPORTED_YAML", "at line 1. Quote the key to keep its spelling, or write \"a:\" with \"b:\" indented below it"),
        ("l:\n  - bad key: x", "UNSUPPORTED_YAML", "plain YAML key in sequence item: \"bad key\" at line 2. Quote the key for a mapping, or quote the whole item for a string"),
        // A key starting with a combining mark, which the message keeps as it is.
        ("\u{301}a: 1", "UNSUPPORTED_YAML", "plain YAML key: \"\u{301}a\" at line 1. Quote the key to keep its spelling"),
        // Directive or document marker.
        ("%YAML 1.2", "UNRECOGNIZED_LINE", "\"%YAML 1.2\" at line 1. Remove the YAML directive and strip"),
        ("---\t", "UNRECOGNIZED_LINE", "\"---\" at line 1. YAML document marker. Strip surrounding front matter"),
        ("a: 1\n...", "UNRECOGNIZED_LINE", "\"...\" at line 2. YAML document marker"),
        ("p:\n  ---", "INVALID_INDENTATION", "YAML document marker"),
        ("p:\n  %YAML 1.2", "INVALID_INDENTATION", "Remove the YAML directive"),
        // An unowned deeper text line, or an unterminated quoted value.
        ("a: text\n  more", "INVALID_INDENTATION", "\"more\" at line 2. Use a mapping key with | or |- for multiline text"),
        ("a: \"half", "INVALID_QUOTE", "at line 1. Close quoted values on the same line. Use a mapping key with | or |-"),
        // Text after a matched collection, and an unclosed one.
        ("a: [1] x", "INVALID_FLOW_SYNTAX", "\"[1] x\" at line 1. Quote the entire value to keep the trailing text"),
        ("a: [1, 2", "INVALID_FLOW_SYNTAX", "at line 1. Close the collection on the same line. For multiple lines, use dash items or indented mapping entries"),
        // Anchor, alias or tag.
        ("a: &anchor text", "UNSUPPORTED_YAML", "at line 1. Quote the value to keep its text"),
        ("a: *alias", "UNSUPPORTED_YAML", "at line 1. Quote the value to keep its text"),
        ("a: !tag text", "UNSUPPORTED_YAML", "at line 1. Quote the value to keep its text"),
        // Folded header, keep indicator, explicit indentation, or a comment after a keyed header.
        ("a: >\n  text", "UNSUPPORTED_YAML", "\">\" at line 1. Use a mapping key with | or |- for multiline text and ^^ to join lines"),
        ("a: |+", "UNSUPPORTED_YAML", "\"|+\" at line 1. Use a mapping key with | or |- for multiline text and ^^"),
        ("a: |2", "UNSUPPORTED_YAML", "\"|2\" at line 1. Use a mapping key with | or |- for multiline text and ^^"),
        ("a: | # comment", "UNSUPPORTED_YAML", "at line 1. Use a mapping key with | or |- for multiline text and ^^"),
        ("a: |- # comment", "UNSUPPORTED_YAML", "at line 1. Use a mapping key with | or |- for multiline text and ^^"),
        // A bare block scalar item, or a header after a dash or in flow position.
        ("a:\n  - |", "UNSUPPORTED_YAML", "at line 2. Put multiline text under a mapping key with | or |-, or quote a one-line string"),
        ("a:\n  - >-", "UNSUPPORTED_YAML", "at line 2. Use a mapping key with | or |- for multiline text"),
        ("a: [|]", "UNSUPPORTED_YAML", "at line 1. Use a mapping key with | or |- for multiline text"),
        // Escapes.
        ("v: \"\\ud83d\\ude00\"", "INVALID_ESCAPE", "\"\\\\ud83d\" at line 1. Write the scalar literally or with one eight-digit \\U escape"),
        ("v: \"\\udfff\"", "INVALID_ESCAPE", "one eight-digit \\U escape"),
        ("v: \"\\0\"", "INVALID_ESCAPE", "at line 1. Write \\u0000 for U+0000"),
        // Date-times.
        ("a: 2030-07-12T06:42Z", "INVALID_DATE", "at line 1. Use T and a zone such as Z or +01:00. Add seconds (:00) if omitted, or quote the value"),
        // Implicit mapping, typed key, malformed opener.
        ("a: [chapter: one]", "INVALID_FLOW_SYNTAX", "at line 1. Quote the item or write {key: value}"),
        ("01: first", "UNSUPPORTED_YAML", "at line 1. Quote the key to keep its spelling"),
        ("a: ${", "INVALID_REFERENCE_SYNTAX", "at line 1. Use $$ for a literal dollar"),
        // Further forms with a hint of their own.
        ("a: False", "UNSUPPORTED_YAML", "at line 1. Quote the value or use Lima's spelling"),
        ("a: -9007199254740992", "INVALID_NUMBER", "at line 1. Quote the value to keep its text"),
        ("? a", "UNSUPPORTED_YAML", "explicit YAML key at line 1. Use an ordinary mapping entry, or quote the text"),
        ("a: b\u{a0}# c", "UNSUPPORTED_YAML", "at line 1. Use a space or tab for padding, or quote the text"),
        ("k: |\n  x\n\t\n  y", "INVALID_INDENTATION", "at line 3. Use only spaces on empty lines"),
        ("k: |\n    \n  x", "INVALID_INDENTATION", "at line 2. Use an empty line or align it with the first text line"),
    ];
    for (document, code, hint) in cases {
        assert_message(&strict_error(document), code, &[hint]);
    }
}

#[test]
fn an_eight_digit_escape_hint_is_only_for_surrogate_values() {
    // The eight-digit escape hint is for surrogate values alone.
    for document in ["v: \"\\U000D800\"", "v: \"\\q\"", "v: \"\\uD7FF\\x\""] {
        let error = strict_error(document);
        assert_message(&error, "INVALID_ESCAPE", &["invalid escape: "]);
        assert!(error.message.ends_with(" at line 1"), "{}", error.message);
    }
}

/// A malformed key: none that §3 step 4 reads as a plain key candidate. It starts as a number does, with an
/// indicator of YAML or with a document marker, it holds a tab or a character that YAML does not print, or it is
/// the merge key.
#[test]
fn a_malformed_key_gets_the_applicable_hint() {
    // The preview writes a character that YAML does not print as an escape of its own.
    let unprintable = strict_error("a🌱\u{85}in: x");
    assert_eq!(unprintable.message, "unrecognised line: \"a🌱\\u0085in: x\" at line 1. Quote a key containing \"🌱\"");
    let cases = [
        ("+1_000: x", "Quote a key containing \"+\""),
        ("2 words: x", "Quote a key containing whitespace"),
        ("1,000: x", "Quote a key containing \",\""),
        (".v2: x", "Quote a key containing \".\""),
        ("-.v2: x", "Quote a key containing \".\""),
        ("-01:30: x", "Quote a key starting with \"-\""),
        ("+-5: x", "Quote a key containing \"+\""),
        ("---x: x", "Quote a key starting with \"-\""),
        ("1.b: x", "Write \"1:\" with \"b:\" indented below it"),
        ("...: x", "YAML document marker. Strip surrounding front matter delimiters"),
        ("---: x", "YAML document marker. Strip surrounding front matter delimiters"),
        ("*a+b: 1", "Quote a key containing \"+\""),
        ("-1: 1", "Quote a key starting with \"-\""),
        ("*a: 1", "Quote a key starting with \"*\""),
        ("@bad /key: value", "Quote a key containing whitespace"),
        ("bad\tkey: value", "Quote a key containing whitespace"),
        ("--- a: x", "Quote a key containing whitespace"),
        ("1_0.5: x", "Write \"1_0:\" with \"5:\" indented below it"),
        ("a.b\t: x", "Write \"a:\" with \"b:\" indented below it"),
        ("a.01\t: x", "Quote a key containing \".\""),
        ("a.bad\tkey: x", "Quote a key containing whitespace"),
        ("<<: x", "YAML merge keys are unsupported"),
        ("%a/b: x", "Remove the YAML directive and strip surrounding front matter delimiters"),
        ("a：b\tc: x", "Use U+003A followed by a space, tab or line end"),
        ("Autor/in", ""),
        ("\"a/b\"junk: x", ""),
        ("{a: 1}", ""),
        ("{a/b: 1}", ""),
        ("[a: 1]", ""),
        ("{a b: 1}", "Quote a key containing whitespace"),
    ];
    for (document, hint) in cases {
        let error = strict_error(document);
        assert_eq!(error.code, LimaDiagnosticCode::UnrecognizedLine, "{document}");
        assert_eq!((error.line, error.column, &error.token), (Some(1), None, &None), "{document}");
        let mut message = format!("unrecognised line: {document:?} at line 1");
        if !hint.is_empty() {
            message.push_str(". ");
            message.push_str(hint);
        }
        assert_eq!(error.message, message);
        let (_, warnings) = warnings(document);
        assert_eq!(warnings.as_slice(), std::slice::from_ref(&*error));
    }
}

/// §10.1. A part of 129 characters is no key of the nested form, whose line would be a RESOURCE_LIMIT (§7).
#[test]
fn a_dotted_key_gets_the_nested_form_only_where_each_part_fits_the_key_length() {
    fn hint_of(document: &str) -> String {
        let message = strict_error(document).message.clone();
        message.split_once(" at line 1. ").map(|(_, hint)| hint.to_owned()).unwrap_or_default()
    }
    let fits = "a".repeat(128);
    let nested = hint_of(&format!("{fits}.b\t: x"));
    assert!(nested.starts_with("Write \"aaa") && nested.ends_with("…\" with \"b:\" indented below it"), "{nested}");
    assert_eq!(hint_of(&format!("{fits}a.b\t: x")), "Quote a key containing \".\"");
    assert_eq!(hint_of(&format!("b.{fits}a\t: x")), "Quote a key containing \".\"");
    let plain = hint_of(&format!("{fits}.b: x"));
    assert!(plain.starts_with("Quote the key to keep its spelling, or write \"aaa"), "{plain}");
    assert_eq!(hint_of(&format!("{fits}a.b: x")), "Quote the key to keep its spelling");
}

/// Whether a mapping anywhere in the value has a member of this key.
fn holds_key(value: &Value, key: &str) -> bool {
    match value {
        Value::Mapping(members) => members.iter().any(|(name, member)| name == key || holds_key(member, key)),
        Value::Sequence(items) => items.iter().any(|item| holds_key(item, key)),
        _ => false,
    }
}

/// §3 step 4 and §10.1. A plain key candidate is the key of its spelling with a warning, and strict mode refuses it
/// with the same diagnostic. The hint is to quote the key, for a dotted key with the nested form beside it, and for
/// the first key of a sequence item with the other reading of the line.
#[test]
fn a_plain_key_is_read_with_its_hint() {
    let quote_key = "Quote the key to keep its spelling";
    let nested = "Quote the key to keep its spelling, or write \"a:\" with \"b:\" indented below it";
    let cases = [
        ("Autor+in: x", "Autor+in", quote_key),
        ("Autor🌱/in: x", "Autor🌱/in", quote_key),
        ("long name: x", "long name", quote_key),
        ("/docs/a/: x", "/docs/a/", quote_key),
        ("-a: 1", "-a", quote_key),
        (":a: 1", ":a", quote_key),
        ("a?: /", "a?", quote_key),
        ("a：b: x", "a：b", quote_key),
        ("a.b: x", "a.b", nested),
        ("a.bad key: x", "a.bad key", quote_key),
        // Strict mode refuses the nested form of a component that it reads as a typed scalar, so the hint leaves
        // it out.
        ("a.01: x", "a.01", quote_key),
        ("a.1e3: x", "a.1e3", quote_key),
        ("-a1: 1", "-a1", quote_key),
        ("+version2: 1", "+version2", quote_key),
        ("m: {a.b: 1}", "a.b", nested),
        ("l:\n  - k: 1\n    bad key: x", "bad key", quote_key),
    ];
    for (document, key, hint) in cases {
        let line = document.lines().count();
        let error = strict_error(document);
        assert_eq!(error.code, LimaDiagnosticCode::UnsupportedYaml, "{document}");
        assert_eq!((error.line, error.column, &error.token), (Some(line), None, &None), "{document}");
        assert_eq!(error.message, format!("plain YAML key: {key:?} at line {line}. {hint}"));
        let (value, warnings) = warnings(document);
        assert!(holds_key(&value, key), "{document}: {value:?}");
        assert_eq!(warnings.as_slice(), std::slice::from_ref(&*error));
    }

    let document = "steps:\n  - Step one: mix";
    let error = strict_error(document);
    let message = "plain YAML key in sequence item: \"Step one\" at line 2. \
        Quote the key for a mapping, or quote the whole item for a string";
    assert_eq!((error.code, error.message.as_str()), (LimaDiagnosticCode::UnsupportedYaml, message));
    let (value, warnings) = warnings(document);
    assert_eq!(value.get("steps").and_then(|steps| steps.as_sequence()?[0].get("Step one")), Some(&Value::from("mix")));
    assert_eq!(warnings.as_slice(), std::slice::from_ref(&*error));
}

#[test]
fn a_long_line_is_shortened_at_a_code_point_and_its_controls_and_quotes_are_escaped() {
    let start = "a".repeat(111);
    let line = format!("{start}\t\0\u{85}\u{2028}\u{2029}\u{202e}\"\\🌱");
    let expected = format!("{start}\\t\\u0000\\u0085\\u2028\\u2029\\u202e\\\"\\\\🌱");
    let error = strict_error(format!("{line} omitted suffix\t "));
    assert_eq!(error.message, format!("unrecognised line: \"{expected}…\" at line 1"));
    assert_eq!(strict_error(&line).message, format!("unrecognised line: \"{expected}\" at line 1"));
}

#[test]
fn a_warning_has_the_offending_source_and_its_hint_after_the_line_number() {
    let document = " \tname: text\nlist:\n  - @bad key: x\n  - |\nmap: {@bad key: 1}\nday: 2024-02-29 12:00";
    let (_, warnings) = warnings(document);
    assert_eq!(warnings.len(), 5);
    assert_message(&warnings[0], "INVALID_INDENTATION", &["U+0009", "\"name: text\" at line 1. Indent with spaces"]);
    assert_message(
        &warnings[1],
        "UNRECOGNIZED_LINE",
        &["\"- @bad key: x\" at line 3. Quote a key containing whitespace"],
    );
    assert_message(
        &warnings[2],
        "UNSUPPORTED_YAML",
        &["\"- |\" at line 4. Put multiline text under a mapping key with |"],
    );
    assert_message(&warnings[3], "INVALID_FLOW_SYNTAX", &["\"@bad key\" at line 5. Quote a key containing whitespace"]);
    assert_message(
        &warnings[4],
        "INVALID_DATE",
        &["\"2024-02-29 12:00\" at line 6. Use T and a zone", "Add seconds (:00) if omitted, or quote the value"],
    );
}

// §5.5 and §10.1. Only non-strict mode reads a quoted value over several lines, so its warning is not the error of
// strict mode, which reads the opening line alone. Both have the code and the line, and each names its cure.
#[test]
fn a_quoted_value_over_several_lines_warns_in_its_own_words_and_strict_mode_keeps_its_error() {
    let document = "a: \"half\n  more\"";
    let (value, warnings) = warnings(document);
    assert_eq!(value.get("a"), Some(&Value::from("half more")));
    assert_eq!(warnings.len(), 1);
    let hint = "Use a literal block where the value fits, or write one line with \\n for line breaks in double quotes";
    assert_message(&warnings[0], "INVALID_QUOTE", &[]);
    assert_eq!(warnings[0].message, format!("quoted value over several lines: \"\\\"half\" at line 1. {hint}"));
    let error = strict_error(document);
    assert_message(&error, "INVALID_QUOTE", &["unclosed quoted value: \"\\\"half\" at line 1. Close quoted values"]);
    assert_eq!((error.line, warnings[0].line), (Some(1), Some(1)));
}

// §6 step 5 and §10.1. A loose date-time names Lima's spelling of the same instant, in both modes, and says when
// its fraction is dropped. Another timestamp shape, or a loose one with an invalid component, has no such spelling.
#[test]
fn a_loose_date_time_is_reported_with_its_date_spelling() {
    let read = |value: &str| {
        let (result, warnings) = warnings(&format!("d: {value}"));
        let error = strict_error(format!("d: {value}"));
        assert_eq!(error.code, LimaDiagnosticCode::InvalidDate);
        assert_eq!(warnings.len(), 1);
        assert_eq!(&warnings[0], error.diagnostic());
        (matches!(result.get("d"), Some(Value::Instant(_))), error.message.clone())
    };
    let spelling = "Lima's spelling is 2024-01-01T10:00:00+01:00";
    for value in ["2024-01-01 10:00:00 +0100", "2024-01-01T10:00:00 +01:00", "2024-01-01 10:00:00+01:00"] {
        let (instant, message) = read(value);
        assert!(instant && message.ends_with(&format!(": \"{value}\" at line 1. {spelling}")), "{message}");
    }
    for value in ["2024-01-01 10:00:00.75 +0100", "2024-01-01T10:00:00.+01:00"] {
        let (instant, message) = read(value);
        let hint = format!(". {spelling}, in whole seconds: the fraction is dropped");
        assert!(instant && message.ends_with(&hint), "{message}");
    }
    // A loose date-time with a component out of range lacks nothing that the general hint asks for.
    for value in [
        "2024-02-30 10:00:00 +0100",
        "2024-01-01 10:00:00 +1500",
        "2024-02-30 10:00:00.2 +0100",
        "0001-01-01 00:00:00 +00:01",
    ] {
        let (instant, message) = read(value);
        let hint = format!(
            ": \"{value}\" at line 1. A component of the date, time or offset is out of range. Correct it, or quote \
             the value"
        );
        assert!(!instant && message.ends_with(&hint), "{message}");
    }
    for value in ["2024-01-01 10:00:00", "2024-01-01t10:00:00Z", "2024-01-01 10:00 +01:00"] {
        let (instant, message) = read(value);
        let hint = ". Use T and a zone such as Z or +01:00. Add seconds (:00) if omitted, or quote the value";
        assert!(!instant && message.ends_with(hint), "{message}");
    }
}
