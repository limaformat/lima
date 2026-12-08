//! Documents put together from the characters the readers dispatch on, with characters of every UTF-8 length
//! between them. The readers keep byte offsets into the text, and an offset inside a character would be a panic:
//! no document may cause one. The differential run of the gate compares values with the reference; this test only
//! holds what must be true of every call.

use lima::{parse, parse_core, CoreOptions, Diagnostic, LimaError, Mapping, ParseMode, ParseOptions, Value};

// A table, kept in rows.
#[rustfmt::skip]
const FRAGMENTS: &[&str] = &[
    "a", "b", "é", "語", "𐀀", "e\u{301}", " ", "  ", "    ", "\t", "\u{a0}", "\u{3000}", "\u{feff}", "\u{2028}", "\u{85}",
    ":", ": ", ":\t", "：", "- ", "-", "#", " #", "\"", "'", "''", "\\", "\\\"", "\\n", "\\u00e9", "\\ud800", "\\U0001F600",
    "\\x", "[", "]", "{", "}", ",", ", ", "|", "|-", "|+", ">", "^^", "$", "$$", "${", "$(", ")", "${a}", "${a.b}", "$(p)",
    "$(q/r.k)", ".", "/", "0", "1", "-1", "1.5", "1e400", "0x1F", "2024-01-01", "2024-02-30", "T10:00:00Z", " 10:00:00",
    "+01:00", "true", "True", "null", "~", "&", "*", "!", "?", "? ", "%", "<<", "---", "...", "\r", "\r\n", "\n", "\n", "\n",
    "\n  ", "\n    ", "\n- ", "\n  - ", "\na: ", "\nb:\n", "\0", "\u{202e}",
    // Whole lines, so that references meet values they cannot take in either setting.
    "\na:\n  b: [1, é]\n", "\nc: =${a}\n", "\nd: [${a.b}]\n", "\ne: ${a.b}\n", "\nf: $(q/r)\n", "\ng: =$(q/r)\n",
];

/// A fixed sequence of numbers, the same on every system (xorshift64).
struct Sequence(u64);

impl Sequence {
    fn next(&mut self, bound: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % bound as u64) as usize
    }

    fn document(&mut self) -> String {
        let count = 1 + self.next(16);
        (0..count).map(|_| FRAGMENTS[self.next(FRAGMENTS.len())]).collect()
    }
}

struct Outcome {
    result: Result<Value, LimaError>,
    warnings: Vec<Diagnostic>,
}

fn call(document: &[u8], mode: ParseMode, partials: &Mapping, strict: bool) -> Outcome {
    let mut warnings = Vec::new();
    let on_warning: Option<lima::WarningCallback<'_>> = Some(Box::new(|warning| warnings.push(warning)));
    let result = match mode {
        ParseMode::Core => parse_core(document, CoreOptions { strict, on_warning }),
        ParseMode::References => parse(document, ParseOptions { mode, partials: Some(partials), strict, on_warning }),
    };
    Outcome { result, warnings }
}

/// §10: a diagnostic of the document names its line, and its message holds no character that could hide or
/// reorder the text around it.
#[track_caller]
fn check_diagnostic(diagnostic: &Diagnostic, document: &str) {
    let line = diagnostic.line.unwrap_or_else(|| panic!("no line in {diagnostic:?} for {document:?}"));
    assert!(diagnostic.message.contains(&format!(" at line {line}")), "{diagnostic:?} for {document:?}");
    assert!(line >= 1 && line <= document.len() + 1, "{diagnostic:?} for {document:?}");
    let hidden = |c: char| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{202a}'..='\u{202e}');
    assert!(!diagnostic.message.chars().any(hidden), "{diagnostic:?} for {document:?}");
    assert_eq!(diagnostic.column.is_some(), diagnostic.token.is_some(), "{diagnostic:?} for {document:?}");
    assert_eq!((&diagnostic.partial, &diagnostic.path), (&None, &None), "{diagnostic:?} for {document:?}");
}

#[test]
fn every_generated_document_is_read_or_refused_without_a_panic() {
    let list = Value::Sequence(vec![Value::Integer(1), Value::String("é".to_owned())]);
    let partials = Mapping::from([
        ("p".to_owned(), Value::Float(1.5)),
        ("q/r".to_owned(), Value::Mapping(Mapping::from([("k".to_owned(), list)]))),
    ]);
    let mut sequence = Sequence(0x9E37_79B9_7F4A_7C15);
    let (mut accepted, mut refused, mut recovered) = (0, 0, 0);
    for _ in 0..20_000 {
        let document = sequence.document();
        for mode in [ParseMode::Core, ParseMode::References] {
            let strict = call(document.as_bytes(), mode, &partials, true);
            let lenient = call(document.as_bytes(), mode, &partials, false);
            // A strict call warns of nothing, and a diagnostic is well formed.
            assert_eq!(strict.warnings, [], "{document:?}");
            for diagnostic in lenient.warnings.iter().chain(strict.result.as_ref().err().map(LimaError::diagnostic)) {
                check_diagnostic(diagnostic, &document);
            }
            // §2: a value that strict mode refuses is returned only after a warning, and a value that strict mode
            // returns is returned without one.
            match (&strict.result, &lenient.result) {
                (Ok(value), Ok(same)) => {
                    assert_eq!((value, lenient.warnings.len()), (same, 0), "{document:?}");
                    accepted += 1;
                }
                (Err(_), Ok(_)) => {
                    assert!(!lenient.warnings.is_empty(), "{document:?}");
                    recovered += 1;
                }
                (Err(_), Err(error)) => {
                    check_diagnostic(error, &document);
                    refused += 1;
                }
                (Ok(_), Err(error)) => panic!("only the non-strict call refuses {document:?}: {error:?}"),
            }
            // In strict mode the first warning of the non-strict call is the error, unless a check of the whole
            // document or of the result precedes it.
            if let (Err(error), Some(first)) = (&strict.result, lenient.warnings.first()) {
                if error.line == first.line && error.code == first.code {
                    assert_eq!(error.diagnostic(), first, "{document:?}");
                }
            }
        }
    }
    // The documents reach each of the three outcomes often.
    assert!(accepted > 1000 && refused > 100 && recovered > 10_000, "{accepted} {refused} {recovered}");
}
