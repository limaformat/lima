//! §8.1 with Rust host values: numeric kinds, instants, order, budgets and paths. The corpus supplies its partials
//! over the runner protocol; these cases supply them as the caller of the crate does.

use lima::{parse, Instant, LimaDiagnosticCode, LimaError, Mapping, ParseMode, ParseOptions, Value};

fn mapping<const N: usize>(members: [(&str, Value); N]) -> Mapping {
    members.into_iter().map(|(name, value)| (name.to_owned(), value)).collect()
}

fn text(text: &str) -> Value {
    Value::String(text.to_owned())
}

fn read(document: &str, partials: &Mapping) -> Result<Value, LimaError> {
    parse(document, ParseOptions { mode: ParseMode::References { partials: Some(partials) }, ..Default::default() })
}

fn member(document: &str, partials: &Mapping, key: &str) -> Value {
    read(document, partials).unwrap().get(key).unwrap().clone()
}

/// The partial and the path of the error that refuses these partials. No such error has a place in the document.
#[track_caller]
fn refused_with(document: &str, partials: &Mapping) -> (Option<String>, Option<String>) {
    let error = read(document, partials).unwrap_err().into_diagnostic();
    assert_eq!(error.code, LimaDiagnosticCode::InvalidPartial, "{}", error.message);
    assert_eq!((error.line, error.column, error.token, error.key), (None, None, None, None));
    (error.partial, error.path)
}

#[track_caller]
fn refused(partials: &Mapping) -> (Option<String>, Option<String>) {
    refused_with("", partials)
}

fn at(partial: &str, path: &str) -> (Option<String>, Option<String>) {
    (Some(partial.to_owned()), Some(path.to_owned()))
}

fn name_only(partial: &str) -> (Option<String>, Option<String>) {
    (Some(partial.to_owned()), None)
}

/// A value of `levels` mappings, each the only member `k` of the one around it.
fn nested(levels: usize) -> Value {
    (0..levels).fold(Value::Mapping(Mapping::new()), |inner, _| Value::Mapping(mapping([("k", inner)])))
}

#[test]
fn the_kinds_survive_pure_copies() {
    let list = Value::Sequence(vec![Value::Integer(1), Value::Float(1.0)]);
    let partials = mapping([
        ("i", Value::Integer(7)),
        ("f", Value::Float(7.0)),
        ("b", Value::Boolean(true)),
        ("n", Value::Null),
        ("s", text("7")),
        ("d", Value::Instant(Instant { epoch_seconds: 86_400 })),
        ("l", list.clone()),
        ("m", Value::Mapping(mapping([("k", Value::Integer(2))]))),
    ]);
    let document = "i: $(i)\nf: $(f)\nb: $(b)\nn: $(n)\ns: $(s)\nd: $(d)\nl: $(l)\nm: $(m)\nk: ${m.k}";
    let result = read(document, &partials).unwrap();
    let expected: Mapping = partials.clone().into_iter().chain([("k".to_owned(), Value::Integer(2))]).collect();
    assert_eq!(result, Value::Mapping(expected));
    // `Value` compares an integer and a float as different kinds, so the comparison above holds the kinds too.
    assert_ne!(Value::Integer(7), Value::Float(7.0));
}

#[test]
fn a_partial_is_reached_by_its_path() {
    let person = mapping([("address", Value::Mapping(mapping([("city", text("London"))])))]);
    let partials = mapping([("person", Value::Mapping(person)), ("list", Value::Sequence(vec![text("a")]))]);
    let result = read("city: $(person.address.city)\nitems: $(list)\ntext: in $(person.address.city)", &partials);
    let expected =
        mapping([("city", text("London")), ("items", Value::Sequence(vec![text("a")])), ("text", text("in London"))]);
    assert_eq!(result.unwrap(), Value::Mapping(expected));
}

#[test]
fn integers_are_limited_to_the_safe_range() {
    const SAFE: i64 = (1 << 53) - 1;
    for value in [SAFE, -SAFE] {
        let partials = mapping([("p", Value::Integer(value))]);
        assert_eq!(member("x: $(p)", &partials, "x"), Value::Integer(value));
    }
    assert_eq!(refused(&mapping([("p", Value::Integer(SAFE + 1))])), at("p", "p"));
    assert_eq!(refused(&mapping([("p", Value::Sequence(vec![Value::Integer(-SAFE - 1)]))])), at("p", "p[0]"));
    assert_eq!(refused(&mapping([("p", Value::Integer(i64::MIN))])), at("p", "p"));
}

#[test]
fn non_finite_floats_are_refused() {
    for value in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let list = Value::Sequence(vec![Value::Float(value)]);
        assert_eq!(refused(&mapping([("p", Value::Mapping(mapping([("x", list)])))])), at("p", "p.x[0]"));
    }
}

#[test]
fn negative_zero_becomes_zero() {
    let partials = mapping([("p", Value::Float(-0.0))]);
    let result = read("x: $(p)\ny: [$(p)]\nz: <$(p)>", &partials).unwrap();
    let Some(Value::Float(x)) = result.get("x") else { panic!("{result:?}") };
    let Some(Value::Sequence(y)) = result.get("y") else { panic!("{result:?}") };
    let Value::Float(y) = y[0] else { panic!("{result:?}") };
    assert!(*x == 0.0 && x.is_sign_positive() && y == 0.0 && y.is_sign_positive());
    assert_eq!(result.get("z"), Some(&text("<0>")));
}

#[test]
fn instants_are_whole_seconds_within_the_years_0001_through_9999() {
    const FIRST: i64 = -62_135_596_800; // 0001-01-01T00:00:00Z
    const LAST: i64 = 253_402_300_799; // 9999-12-31T23:59:59Z
    for (epoch_seconds, spelling) in
        [(FIRST, "0001-01-01T00:00:00Z"), (LAST, "9999-12-31T23:59:59Z"), (-1, "1969-12-31T23:59:59Z")]
    {
        let instant = Value::Instant(Instant { epoch_seconds });
        let partials = mapping([("p", instant.clone())]);
        let result = read("x: $(p)\ny: at $(p)", &partials).unwrap();
        assert_eq!(result.get("x"), Some(&instant));
        assert_eq!(result.get("y"), Some(&text(&format!("at {spelling}"))));
    }
    for epoch_seconds in [FIRST - 1, LAST + 1, i64::MIN, i64::MAX] {
        let instant = Value::Instant(Instant { epoch_seconds });
        assert_eq!(refused(&mapping([("p", Value::Sequence(vec![instant]))])), at("p", "p[0]"));
    }
}

// §9.3: an interpolated float is spelt as ECMAScript's Number::toString spells it, in every binding.
#[test]
fn supplied_floats_interpolate_as_ecmascript_spells_them() {
    let cases = [
        (0.0, "0"),
        (3.0, "3"),
        (-0.5, "-0.5"),
        (2.5, "2.5"),
        (0.1 + 0.2, "0.30000000000000004"),
        (1e20, "100000000000000000000"),
        (1e21, "1e21"),
        (123456789012345680000.0, "123456789012345680000"),
        (1.5e21, "1.5e21"),
        (0.000001, "0.000001"),
        (1e-7, "1e-7"),
        (1.5e-7, "1.5e-7"),
        (5e-324, "5e-324"),
        (f64::MAX, "1.7976931348623157e308"),
        (9007199254740992.0, "9007199254740992"),
        (-1e-7, "-1e-7"),
        (123.456, "123.456"),
        (1e16, "10000000000000000"),
        (1.2345e-5, "0.000012345"),
        (-2.5e25, "-2.5e25"),
    ];
    for (value, spelling) in cases {
        let partials = mapping([("p", Value::Float(value))]);
        let result = read("x: [$(p)]\ny: <$(p)>", &partials).unwrap();
        assert_eq!(result.get("x"), Some(&Value::Sequence(vec![Value::Float(value)])));
        assert_eq!(result.get("y"), Some(&text(&format!("<{spelling}>"))), "{value:e}");
    }
}

// Number::toString takes the fewest digits that read back as the float and, of two such spellings equally close to
// it, the one whose last digit is even. Each float here lies midway between two: its exact decimal, which each sum
// gives without rounding, has one digit more than they and ends in 5.
#[test]
fn a_float_midway_between_two_spellings_takes_the_even_digit() {
    let cases = [
        (1e15 + 0.25, "1000000000000000.2"),
        (1e15 + 0.75, "1000000000000000.8"),
        (1e14 + 0.125, "100000000000000.12"),
        (1e14 + 0.375, "100000000000000.38"),
        (1e14 + 0.625, "100000000000000.62"),
        (1e14 + 0.875, "100000000000000.88"),
        (2f64.powi(50) + 0.25, "1125899906842624.2"),
        (2f64.powi(50) + 1.75, "1125899906842625.8"),
        // 2⁻²⁵ is 2.98023223876953125e-8.
        (2f64.powi(-25), "2.9802322387695312e-8"),
        // 2⁻²⁴ is 5.9604644775390625e-8, but the spelling with the even digit reads back as the float below it: a
        // power of two is nearer to its lower neighbour than to its upper one.
        (2f64.powi(-24), "5.960464477539063e-8"),
    ];
    for (value, spelling) in cases {
        for (value, sign) in [(value, ""), (-value, "-")] {
            let partials = mapping([("p", Value::Float(value))]);
            let result = read("x: $(p)\ny: <$(p)>", &partials).unwrap();
            assert_eq!(result.get("x"), Some(&Value::Float(value)));
            assert_eq!(result.get("y"), Some(&text(&format!("<{sign}{spelling}>"))), "{value:e}");
            // The spelling is one of the float: read as a number, it is that float again.
            assert_eq!(format!("{sign}{spelling}").parse(), Ok(value));
        }
    }
}

#[test]
fn supplied_scalars_interpolate_by_their_kind() {
    let list = vec![Value::Integer(1), Value::Float(2.5), text("a"), Value::Boolean(true), Value::Null];
    let partials = mapping([
        ("i", Value::Integer(-42)),
        ("b", Value::Boolean(false)),
        ("n", Value::Null),
        ("d", Value::Instant(Instant { epoch_seconds: -60_584_166_000 })),
        ("l", Value::Sequence(list)),
    ]);
    let result = member("x: $(i) $(b) [$(n)] $(d) $(l)", &partials, "x");
    assert_eq!(result, text("-42 false [] 0050-03-01T09:00:00Z 1, 2.5, a, true, "));
}

#[test]
fn an_interpolated_array_stops_at_the_string_bound() {
    let list = |second: usize| Value::Sequence(vec![text(&"x".repeat(9000)), text(&"y".repeat(second))]);
    let error = read("x: see $(p)", &mapping([("p", list(9000))])).unwrap_err();
    assert_eq!(error.code, LimaDiagnosticCode::ResourceLimit);
    assert_eq!((error.line, error.column, error.token.as_deref()), (Some(1), Some(8), Some("$(p)")));
    let at_bound = member("x: =$(p)", &mapping([("p", list(7381))]), "x");
    assert_eq!(at_bound.as_str().map(str::len), Some(16384));
}

#[test]
fn names_and_keys_are_visited_in_code_point_order() {
    let nan = || Value::Float(f64::NAN);
    // UTF-16 code units would order U+10000 (D800 DC00) before U+FFFF.
    let keys = mapping([("\u{10000}", nan()), ("\u{ffff}", nan())]);
    assert_eq!(refused(&mapping([("p", Value::Mapping(keys))])), at("p", "p.\u{ffff}"));
    assert_eq!(refused(&mapping([("b", nan()), ("a", nan())])), at("a", "a"));
    assert_eq!(refused(&mapping([("ab", nan()), ("a", nan())])), at("a", "a"));
    let lists = || Value::Sequence(vec![Value::Sequence(vec![Value::Integer(0)])]);
    assert_eq!(
        refused(&mapping([("p", Value::Mapping(mapping([("b", lists()), ("a", lists())])))])),
        at("p", "p.a[0]")
    );
}

#[test]
fn all_names_are_checked_before_any_value() {
    let nan = || Value::Float(f64::NAN);
    assert_eq!(refused(&mapping([("a", nan()), ("z.z", Value::Integer(1))])), name_only("z.z"));
    let long = "k".repeat(129);
    assert_eq!(refused(&mapping([("a", nan()), (&long, Value::Integer(1))])), name_only(&long));
    assert_eq!(refused(&mapping([("", Value::Integer(1))])), name_only(""));
    assert_eq!(refused(&mapping([("a b", Value::Integer(1))])), name_only("a b"));
    assert_eq!(refused(&mapping([("people/a", nan()), ("_b", Value::Integer(1))])), at("people/a", "people/a"));
    // A name is measured in code points: 128 characters of two or four bytes each are within the bound.
    for name in ["é".repeat(128), "𐀀".repeat(128)] {
        assert!(read("", &mapping([(&name, Value::Null)])).is_ok());
        let longer = format!("{name}a");
        assert_eq!(refused(&mapping([(&longer, Value::Null)])), name_only(&longer));
    }
}

#[test]
fn paths_keep_keys_verbatim() {
    let innermost = Value::Mapping(mapping([("[0]", Value::Float(f64::NAN))]));
    let list = Value::Sequence(vec![Value::Null, innermost]);
    let value = Value::Mapping(mapping([("", Value::Mapping(mapping([("x.y", list)])))]));
    assert_eq!(refused(&mapping([("p", value)])), at("p", "p..x.y[1].[0]"));
}

#[test]
fn keys_and_strings_are_measured_in_code_points() {
    let long_key = Value::Mapping(mapping([(&"k".repeat(129), Value::Integer(0))]));
    // An overlong key is reported at the mapping that holds it.
    assert_eq!(refused(&mapping([("p", Value::Mapping(mapping([("m", long_key)])))])), at("p", "p.m"));
    assert_eq!(refused(&mapping([("p", text(&"x".repeat(16385)))])), at("p", "p"));
    assert_eq!(refused(&mapping([("p", Value::Sequence(vec![text("x"), text(&"é".repeat(16385))]))])), at("p", "p[1]"));
    // At the bounds, in characters of several bytes, and with keys that no document key could spell.
    let keys = mapping([(&"𐀀".repeat(128), text("")), ("", Value::Null), ("a: b\n", Value::Null)]);
    let partials = mapping([("p", text(&"é".repeat(16384))), ("q", Value::Mapping(keys.clone()))]);
    let result = read("x: $(p)\ny: $(q)", &partials).unwrap();
    assert_eq!(result.get("x").and_then(Value::as_str).map(|x| x.chars().count()), Some(16384));
    assert_eq!(result.get("y"), Some(&Value::Mapping(keys)));
}

#[test]
fn a_sequence_holds_no_sequence_directly() {
    let inner = || Value::Sequence(vec![Value::Integer(2)]);
    assert_eq!(refused(&mapping([("p", Value::Sequence(vec![Value::Integer(1), inner()]))])), at("p", "p[1]"));
    // Through a mapping it may.
    let through = Value::Sequence(vec![Value::Mapping(mapping([("k", inner())]))]);
    assert_eq!(member("x: $(p)", &mapping([("p", through.clone())]), "x"), through);
}

#[test]
fn depth_is_reported_at_the_first_excess_container() {
    assert!(read("", &mapping([("p", nested(15))])).is_ok());
    assert_eq!(refused(&mapping([("p", nested(16))])), at("p", &format!("p{}", ".k".repeat(16))));
    let in_a_list = Value::Sequence(vec![nested(15)]);
    assert_eq!(refused(&mapping([("p", in_a_list)])), at("p", &format!("p[0]{}", ".k".repeat(15))));
    // A scalar at the same level is no container.
    let leaf = (0..16).fold(Value::Integer(1), |inner, _| Value::Mapping(mapping([("k", inner)])));
    assert!(read("", &mapping([("p", leaf)])).is_ok());
}

#[test]
fn a_value_counts_once_per_occurrence_against_one_budget_for_all_partials() {
    let zeros = |count: usize| Value::Sequence(vec![Value::Integer(0); count]);
    // A mapping holding two lists: 1 + 2 * (1 + 2046) nodes fit, 1 + 2 * (1 + 2047) exceed 4096.
    let twice = |list: Value| Value::Mapping(mapping([("a", list.clone()), ("b", list)]));
    assert!(read("", &mapping([("p", twice(zeros(2046)))])).is_ok());
    assert_eq!(refused(&mapping([("p", twice(zeros(2047)))])), (None, None));
    // The budget is one for the set: 2 * (1 + 2047) nodes fit, one more does not.
    assert!(read("", &mapping([("p", zeros(2047)), ("q", zeros(2047))])).is_ok());
    assert_eq!(refused(&mapping([("p", zeros(2047)), ("q", zeros(2047)), ("r", Value::Null)])), (None, None));
    // A node is charged before its value is validated: the 4097th node is the budget's error, not its own.
    let mut items = vec![Value::Integer(0); 4095];
    items.push(Value::Float(f64::NAN));
    assert_eq!(refused(&mapping([("p", Value::Sequence(items.clone()))])), (None, None));
    items.remove(0);
    assert_eq!(refused(&mapping([("p", Value::Sequence(items))])), at("p", "p[4094]"));
}

#[test]
fn the_partial_count_is_limited_and_unused_partials_are_validated() {
    let numbered = |count: i64| -> Mapping { (0..count).map(|i| (format!("p{i}"), Value::Integer(i))).collect() };
    assert!(read("", &numbered(128)).is_ok());
    assert_eq!(refused(&numbered(129)), (None, None));
    // The count precedes the names, and the names precede the values.
    let mut partials = numbered(128);
    partials.insert("bad name".to_owned(), Value::Float(f64::NAN));
    assert_eq!(refused(&partials), (None, None));
    assert_eq!(refused_with("a: 1", &mapping([("unused", Value::Float(f64::NAN))])), at("unused", "unused"));
}

#[test]
fn an_empty_set_of_partials_is_no_partial() {
    let error = read("a: $(p)", &Mapping::new()).unwrap_err();
    assert_eq!(error.code, LimaDiagnosticCode::UnresolvedReference);
    assert_eq!((error.line, error.column, error.token.as_deref()), (Some(1), Some(4), Some("$(p)")));
}

#[test]
fn the_result_owns_copies_of_the_supplied_values() {
    let supplied = Value::Mapping(mapping([("list", Value::Sequence(vec![Value::Integer(1), text("v")]))]));
    let mut partials = mapping([("p", supplied.clone())]);
    let result = read("x: $(p)\ny: $(p)", &partials).unwrap();
    partials.clear();
    assert_eq!(result.get("x"), Some(&supplied));
    assert_eq!(result.get("y"), Some(&supplied));
}
