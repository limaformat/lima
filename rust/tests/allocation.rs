//! What a call asks the allocator for. Two bounds of §7 hold before memory is taken, which no value or diagnostic
//! shows: a supplied sequence is copied element by element as each passes (§8.1), and an interpolated string is
//! measured past its bound but not built past it (§9.4 step 1). A supplied string is measured without a copy.
//!
//! The recorder replaces the allocator of this test program and sees the requests of every thread, so the program
//! has one test, which runs alone. Implementing an allocator is the one use of `unsafe` in the crate's tests; the
//! library has none.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};

use lima::{parse, LimaDiagnosticCode, LimaError, Mapping, ParseMode, ParseOptions, Value};

/// The system's allocator, recording the largest number of bytes one request asks for.
struct Recorder;

static LARGEST_REQUEST: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Recorder {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        LARGEST_REQUEST.fetch_max(layout.size(), Ordering::Relaxed);
        System.alloc(layout)
    }

    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        System.dealloc(pointer, layout)
    }

    unsafe fn realloc(&self, pointer: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        LARGEST_REQUEST.fetch_max(size, Ordering::Relaxed);
        System.realloc(pointer, layout, size)
    }
}

#[global_allocator]
static RECORDER: Recorder = Recorder;

/// The outcome of a call and the largest request it made.
fn largest_request<T>(call: impl FnOnce() -> T) -> (T, usize) {
    LARGEST_REQUEST.store(0, Ordering::Relaxed);
    let outcome = call();
    (outcome, LARGEST_REQUEST.load(Ordering::Relaxed))
}

fn read(document: &str, partials: &Mapping, strict: bool) -> Result<Value, LimaError> {
    let mode = ParseMode::References { partials: Some(partials) };
    parse(document, ParseOptions { mode, strict, ..Default::default() })
}

fn one(name: &str, value: Value) -> Mapping {
    Mapping::from([(name.to_owned(), value)])
}

/// §8.1 step 2 stops at the first failure, and a call admits 4,096 partial nodes in all. A sequence far longer than
/// that, refused at its first element, is given no room for its elements.
fn a_refused_sequence_is_given_no_room_for_its_length() {
    const LENGTH: usize = 65_536;
    let mut items = vec![Value::Null; LENGTH];
    items[0] = Value::Float(f64::NAN);
    let partials = one("p", Value::Sequence(items));
    let (outcome, largest) = largest_request(|| read("", &partials, true));
    let error = outcome.unwrap_err();
    assert_eq!(error.code, LimaDiagnosticCode::InvalidPartial);
    assert_eq!((error.partial.as_deref(), error.path.as_deref()), (Some("p"), Some("p[0]")));
    // Room for the elements would be several bytes for each.
    assert!(largest < LENGTH, "a request of {largest} bytes for a sequence of {LENGTH} elements");

    // A sequence within the budget is refused at its first invalid element as before, wherever that is.
    let mut items = vec![Value::Null; 4_000];
    items[3_999] = Value::Float(f64::NAN);
    let error = read("", &one("p", Value::Sequence(items)), true).unwrap_err();
    assert_eq!((error.partial.as_deref(), error.path.as_deref()), (Some("p"), Some("p[3999]")));
}

/// A string at its bound of 16,384 characters is built, here from one replacement of that length. A string that
/// continues past it is refused at the same token in every case, and asks for no larger buffer than the string at
/// the bound did, whatever comes next: a literal, an escaped dollar, the two characters of a malformed opener, a
/// spelling that recovery keeps, or another replacement.
fn an_interpolated_string_is_not_built_past_its_bound() {
    let partials =
        Mapping::from([("p".to_owned(), Value::from("z".repeat(16_384))), ("e".to_owned(), Value::from(""))]);
    let (outcome, at_the_bound) = largest_request(|| read("x: $(p)$(e)", &partials, true));
    assert_eq!(outcome.unwrap().get("x").and_then(Value::as_str).map(str::len), Some(16_384));

    let longer = [
        ("x: $(p)a$(p)", true),
        ("x: $(p)a$(p)", false),
        ("x: $(p)$$", true),
        ("x: $(p)$$$$$$$$a$(e)b", false),
        ("x: $(p)$(", false),
        ("x: $(p)${missing}", false),
        ("x: $(p)$(p)", true),
        ("x: $(p)a", true),
    ];
    for (document, strict) in longer {
        let (outcome, largest) = largest_request(|| read(document, &partials, strict));
        let error = outcome.unwrap_err();
        assert_eq!(error.code, LimaDiagnosticCode::ResourceLimit, "{document}");
        assert_eq!((error.line, error.column, error.token.as_deref()), (Some(1), Some(4), Some("$(p)")), "{document}");
        assert!(largest <= at_the_bound, "{document}: a request of {largest} bytes, {at_the_bound} at the bound");
    }
}

/// A supplied string at the bound, after one more character, takes the string past it. The call is refused, and the
/// supplied string, which exists already, is measured where it lies and never copied.
fn a_scalar_that_would_overflow_is_not_copied() {
    const LENGTH: usize = 16_384;
    let partials = one("p", Value::from("z".repeat(LENGTH)));
    let (outcome, largest) = largest_request(|| read("x: a$(p)", &partials, true));
    let error = outcome.unwrap_err();
    assert_eq!(error.code, LimaDiagnosticCode::ResourceLimit);
    assert!(largest < LENGTH, "a request of {largest} bytes for a scalar of {LENGTH} characters");
}

#[test]
fn a_call_takes_no_memory_for_what_it_refuses() {
    a_refused_sequence_is_given_no_room_for_its_length();
    an_interpolated_string_is_not_built_past_its_bound();
    a_scalar_that_would_overflow_is_not_copied();
}
