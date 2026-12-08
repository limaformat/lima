//! What a call asks the allocator for. A bound of §7 holds before memory is taken, which no value or diagnostic
//! shows: a supplied sequence is copied element by element as each passes (§8.1).
//!
//! The recorder replaces the allocator of this test program and sees the requests of every thread, so the program
//! has one test, which runs alone. Implementing an allocator is the one use of `unsafe` in the crate's tests; the
//! library has none.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};

use lima::{parse, LimaDiagnosticCode, LimaError, Mapping, ParseOptions, Value};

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
    parse(document, ParseOptions { partials: Some(partials), strict, ..Default::default() })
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

#[test]
fn a_call_takes_no_memory_for_what_it_refuses() {
    a_refused_sequence_is_given_no_room_for_its_length();
}
