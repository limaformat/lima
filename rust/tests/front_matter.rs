//! The front matter fences companion through `split_front_matter`: each decision of the split, the finding and its
//! hint, and offsets in UTF-8 bytes. Bytes are no input, which a doc test of the function shows by not compiling. The
//! fences suite runs through the probe, and the differential run compares the split with the TypeScript reference.

use std::ptr;

use lima::{parse_core, split_front_matter, CoreOptions, FrontMatterFinding, FrontMatterSplit, Value};

/// The document and the body of a file with front matter. Each is the slice of the input between its offsets, and
/// not text of the same content elsewhere. The document starts on line 2.
#[track_caller]
fn present(input: &str) -> (&str, &str) {
    let split = split_front_matter(input);
    let FrontMatterSplit::Present { document, body, document_start_line, document_start, document_end, body_start } =
        split
    else {
        panic!("{input:?} splits as {split:?}");
    };
    assert_eq!(document_start_line, 2);
    assert!(ptr::eq(document, &input[document_start..document_end]), "{input:?} splits as {split:?}");
    assert!(ptr::eq(body, &input[body_start..]), "{input:?} splits as {split:?}");
    (document, body)
}

/// The line and the column of the finding of a file whose front matter does not close.
#[track_caller]
fn unclosed_at(input: &str) -> (usize, usize) {
    match split_front_matter(input) {
        FrontMatterSplit::Malformed {
            finding: FrontMatterFinding { id: "frontmatter/unclosed", line, column, .. },
        } => (line, column),
        split => panic!("{input:?} splits as {split:?}"),
    }
}

/// A file without front matter, whose body is the input itself.
#[track_caller]
fn has_none(input: &str) {
    match split_front_matter(input) {
        FrontMatterSplit::None { body } => assert!(ptr::eq(body, input), "{input:?}"),
        split => panic!("{input:?} splits as {split:?}"),
    }
}

#[test]
fn crlf_cr_and_lf_each_end_a_line_and_crlf_is_one_line_break() {
    for (line_break, offsets) in [("\n", (4, 13, 17)), ("\r\n", (5, 15, 20)), ("\r", (4, 13, 17))] {
        let input = ["---", "title: x", "---", "body"].join(line_break);
        let (document_start, document_end, body_start) = offsets;
        let expected = FrontMatterSplit::Present {
            document: &format!("title: x{line_break}"),
            body: "body",
            document_start_line: 2,
            document_start,
            document_end,
            body_start,
        };
        assert_eq!(split_front_matter(&input), expected, "{line_break:?}");
    }
    // A lone CR ends a closer in a file whose other lines end in LF.
    assert_eq!(present("---\ntitle: x\n---\rbody\n"), ("title: x\n", "body\n"));
    // No other character ends a line, so none after the hyphens makes them an opener. The reader's line breaks are
    // the split's, and this holds them to the companion's.
    for c in (char::MIN..=char::MAX).filter(|c| !matches!(c, '\r' | '\n')) {
        has_none(&format!("---{c}title: x\n---\n"));
    }
}

#[test]
fn a_byte_order_mark_before_the_opener_is_passed_over_and_moves_the_finding_to_column_2() {
    assert_eq!(present("\u{feff}---\ntitle: x\n---\n"), ("title: x\n", ""));
    // Column 2 in code points: the byte order mark is three bytes.
    assert_eq!(unclosed_at("\u{feff}---\ntitle: x\n"), (1, 2));
    // One, on the first line only.
    has_none("\u{feff}\u{feff}---\n---\n");
    assert_eq!(unclosed_at("---\n\u{feff}---\n"), (1, 1));
}

#[test]
fn a_fence_is_three_hyphens_in_a_row_and_only_the_first_line_opens() {
    for line in ["--", "***", "+++", "- - -", "-- -", "--+", " ---", "--- #", "---lima"] {
        has_none(&format!("{line}\na\n---\n"));
        let document = format!("a\n{line}\n");
        assert_eq!(present(&format!("---\n{document}---\n")), (document.as_str(), ""), "{line:?}");
    }
    // Not a fence line after a blank line or after prose.
    has_none("\n---\na\n---\n");
    has_none("prose\n---\na\n---\n");
}

#[test]
fn dots_and_a_fourth_hyphen_do_not_close() {
    assert_eq!(present("---\na: 1\n...\n----\n---\nbody"), ("a: 1\n...\n----\n", "body"));
    assert_eq!(unclosed_at("---\n...\n"), (1, 1));
    assert_eq!(unclosed_at("---\n----\n"), (1, 1));
    has_none("----\n---\n");
}

#[test]
fn spaces_and_tabs_pad_a_fence_and_nothing_else_does() {
    assert_eq!(present("--- \t\na\n---\t \t\nbody"), ("a\n", "body"));
    assert_eq!(present("---\t\na\n---  \nbody"), ("a\n", "body"));
    // With any other character after the hyphens, a line is no opener and no closer. The reader's padding is the
    // split's, and this holds it to the companion's.
    for c in (char::MIN..=char::MAX).filter(|c| !matches!(c, ' ' | '\t' | '\r' | '\n')) {
        has_none(&format!("---{c}\na\n---\n"));
        let document = format!("a\n---{c}\n");
        assert_eq!(present(&format!("---\n{document}---\n")), (document.as_str(), ""), "{c:?}");
    }
    // An indented fence stays in a block scalar.
    assert_eq!(present("---\ntext: |\n  ---\n---\n"), ("text: |\n  ---\n", ""));
}

#[test]
fn the_document_keeps_the_line_break_before_the_closer() {
    let lenient = || CoreOptions { strict: false, ..Default::default() };
    let (document, body) = present("---\ntext: >\n  a\n---\n");
    assert_eq!((document, body), ("text: >\n  a\n", ""));
    // A folded body reads that line break, and without it would read "a".
    assert_eq!(parse_core(document, lenient()).unwrap().get("text"), Some(&Value::from("a\n")));
    assert_eq!(parse_core("text: >\n  a", lenient()).unwrap().get("text"), Some(&Value::from("a")));
    assert_eq!(present("---\r\ntext: |\r\n  a\r\n---\r\n"), ("text: |\r\n  a\r\n", ""));
}

#[test]
fn the_first_fence_line_closes_also_right_after_the_opener_and_at_the_end_of_the_input() {
    assert_eq!(present("---\n---\n---\n"), ("", "---\n"));
    // A closer at the end of the input has no line break, with padding or without, and the body starts there.
    for closer in ["---", "--- "] {
        let input = format!("---\na: 1\n{closer}");
        assert_eq!(present(&input), ("a: 1\n", ""));
        let FrontMatterSplit::Present { body_start, .. } = split_front_matter(&input) else { unreachable!() };
        assert_eq!(body_start, input.len());
    }
}

#[test]
fn the_document_and_the_body_are_slices_of_the_input_unchanged() {
    // On the heap, so that no text of the same content elsewhere in the program can stand in for a slice of it.
    assert_eq!(present(&String::from("---\nx: y\n---\nbody")), ("x: y\n", "body"));
    has_none(&String::from("body"));
    // A NUL stays, and a decomposed character stays decomposed.
    let input = String::from("---\nname: e\u{301}\0\n---\n\0body e\u{301}");
    assert_eq!(present(&input), ("name: e\u{301}\0\n", "\0body e\u{301}"));
}

#[test]
fn an_opener_without_a_closer_is_malformed_and_its_hint_asks_for_a_closing_fence() {
    for input in ["---", "---\n", "---\r\ntitle: x\r\n", "--- \t\ntitle: x\n----\n--- #\n...\n"] {
        assert_eq!(unclosed_at(input), (1, 1), "{input:?}");
    }
    let FrontMatterSplit::Malformed { finding } = split_front_matter("---\ntitle: x\n") else { unreachable!() };
    // The whole line it asks for, up to the comma after it, is a closing fence.
    let fence = finding.hint.strip_prefix("Close the front matter with a line ").and_then(|rest| rest.split_once(','));
    assert_eq!(fence.map(|(fence, _)| fence), Some("---"), "{}", finding.hint);
}

#[test]
fn offsets_count_utf8_bytes_across_a_byte_order_mark_and_a_supplementary_character() {
    // The worked example of the companion (§4), whose UTF-16 offsets are 6, 23 and 28.
    let input = "\u{feff}---\r\nkey: [😀, 1.10]\r\n---\r\nbody";
    let expected = FrontMatterSplit::Present {
        document: "key: [😀, 1.10]\r\n",
        body: "body",
        document_start_line: 2,
        document_start: 8,
        document_end: 27,
        body_start: 32,
    };
    assert_eq!(split_front_matter(input), expected);
    // The 1 of 1.10 is at line 1, column 10 of the document, and so at line 2, column 10 of the input, byte 20.
    let FrontMatterSplit::Present { document, document_start_line, document_start, .. } = expected else {
        unreachable!()
    };
    let line = document_start_line + 1 - 1;
    assert_eq!(document.lines().next().unwrap().chars().nth(10 - 1), Some('1'));
    assert_eq!(input.split("\r\n").nth(line - 1).unwrap().chars().nth(10 - 1), Some('1'));
    let offset = document_start + document.char_indices().nth(10 - 1).unwrap().0;
    assert_eq!((offset, &input[offset..offset + 4]), (20, "1.10"));
}
