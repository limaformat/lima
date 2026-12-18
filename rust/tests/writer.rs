use std::collections::BTreeMap;

use lima::{
    parse_core, stringify_core, CoreMapping, CoreOptions, CorePathPart, CoreValue, CoreWriteCode, OrderedMapping, Value,
};

fn ordered<'a>(entries: impl IntoIterator<Item = (&'static str, CoreValue<'a>)>) -> OrderedMapping<'a> {
    entries.into_iter().map(|(key, value)| (key.into(), value)).collect()
}

#[test]
fn native_maps_write_in_code_point_order_at_every_level() {
    let sorted = "a: true\na10: true\na2: true\nz: true\né: true\n𐐀: true\n";
    let keys = ["z", "𐐀", "a2", "é", "a", "a10"];
    let child: BTreeMap<_, _> = keys.map(|key| (key.into(), Value::Boolean(true))).into();
    let nested: String = sorted.lines().map(|line| format!("  {line}\n")).collect();
    assert_eq!(stringify_core(CoreMapping::Native(&child)).unwrap(), sorted);
    let root = BTreeMap::from([("root".into(), Value::Mapping(child))]);
    let text = stringify_core(CoreMapping::Native(&root)).unwrap();
    assert_eq!(text, format!("root:\n{nested}"));
    let read = parse_core(&text, CoreOptions::default()).unwrap();
    assert_eq!(read, Value::Mapping(root));
    assert_eq!(stringify_core(CoreMapping::Native(read.as_mapping().unwrap())).unwrap(), text);
}

#[test]
fn ordered_pairs_keep_order_below_native_maps_and_in_items() {
    let row = || CoreValue::from(ordered([("z", Value::Integer(1).into()), ("a", Value::Float(1.0).into())]));
    let sorted = BTreeMap::from([("z".into(), row()), ("a".into(), row())]);
    let root = ordered([("z", CoreValue::Sequence(vec![row()])), ("a", CoreValue::Mapping(sorted.clone()))]);
    assert_eq!(
        stringify_core(CoreMapping::Ordered(&root)).unwrap(),
        "z:\n  - z: 1\n    a: 1.0\na:\n  a:\n    z: 1\n    a: 1.0\n  z:\n    z: 1\n    a: 1.0\n"
    );
    assert_eq!(stringify_core(CoreMapping::Sorted(&sorted)).unwrap(), "a:\n  z: 1\n  a: 1.0\nz:\n  z: 1\n  a: 1.0\n");
}

#[test]
fn sorted_children_write_empty_and_compact_mappings() {
    let row = CoreValue::Mapping(BTreeMap::from([
        ("b".into(), CoreValue::Mapping(BTreeMap::new())),
        ("a".into(), Value::Mapping(BTreeMap::new()).into()),
    ]));
    let root = BTreeMap::from([("rows".into(), CoreValue::Sequence(vec![row]))]);
    assert_eq!(stringify_core(CoreMapping::Sorted(&root)).unwrap(), "rows:\n  - a: {}\n    b: {}\n");
}

#[test]
fn both_sorted_roots_enforce_the_entry_limit() {
    let native = (0..129).map(|i| (format!("key{i}"), Value::Null)).collect();
    let sorted = (0..129).map(|i| (format!("key{i}"), Value::Null.into())).collect();
    for root in [CoreMapping::Native(&native), CoreMapping::Sorted(&sorted)] {
        let error = stringify_core(root).unwrap_err();
        assert_eq!(error.code, CoreWriteCode::ResourceLimit);
        assert!(error.path.is_empty());
        assert_eq!(error.message, "top-level entries exceeds 128");
    }
}

#[test]
fn repeated_key_is_checked_at_its_later_occurrence() {
    use CorePathPart::{Index, Key};
    use CoreWriteCode::InvalidValue;

    let invalid = || Value::Float(f64::NAN).into();
    let before = ordered([("z", invalid()), ("z", Value::Null.into())]);
    let error = stringify_core(CoreMapping::Ordered(&before)).unwrap_err();
    assert_eq!(error.code, InvalidValue);
    assert_eq!(error.path, [Key("z".into())]);
    assert!(error.message.contains("finite"));

    let repeated = ordered([("z", Value::Null.into()), ("z", invalid())]);
    let root = ordered([("rows", CoreValue::Sequence(vec![repeated.into()]))]);
    let error = stringify_core(CoreMapping::Ordered(&root)).unwrap_err();
    assert_eq!(error.code, InvalidValue);
    assert_eq!(error.path, [Key("rows".into()), Index(0)]);
    assert!(error.message.contains("repeated"));
}

#[test]
fn native_subtrees_enforce_the_same_bounds_and_layout() {
    let root = BTreeMap::from([
        ("empty".into(), Value::Sequence(vec![])),
        ("items".into(), Value::Sequence(vec![Value::Sequence(vec![])])),
    ]);
    let error = stringify_core(CoreMapping::Native(&root)).unwrap_err();
    assert_eq!(error.code, CoreWriteCode::InvalidValue);
    assert_eq!(error.path, [CorePathPart::Key("items".into()), CorePathPart::Index(0)]);

    let too_large = BTreeMap::from([("v".into(), Value::Integer(-9_007_199_254_740_992))]);
    let error = stringify_core(CoreMapping::Native(&too_large)).unwrap_err();
    assert_eq!(error.code, CoreWriteCode::InvalidValue);
    assert_eq!(error.path, [CorePathPart::Key("v".into())]);
}

/// §13 step 5.8. A key that holds a slash is a name and is written plain; one that starts with a slash is quoted.
#[test]
fn a_key_that_holds_a_slash_is_written_plain_and_read_from_either_spelling() {
    let root = BTreeMap::from([
        ("Autor/in".into(), Value::from("x")),
        ("path".into(), Value::from("/a")),
        ("/b".into(), Value::from("z")),
    ]);
    let text = stringify_core(CoreMapping::Native(&root)).unwrap();
    assert_eq!(text, "\"/b\": z\nAutor/in: x\npath: \"/a\"\n");
    let quoted = parse_core("\"Autor/in\": x\npath: \"/a\"\n\"/b\": z", CoreOptions::default()).unwrap();
    assert_eq!(parse_core(&text, CoreOptions::default()).unwrap(), quoted);
    assert_eq!(quoted, Value::Mapping(root));
}

#[test]
fn writer_limit_errors_name_the_quantity_and_maximum() {
    let wrap = |value| ordered([("v", value)]);
    let depth = (0..17).fold(ordered([]), |child, _| wrap(child.into()));
    for (root, quantity) in [
        (depth, "container depth exceeds 16"),
        (vec![("x".repeat(129), Value::Null.into())], "mapping key length exceeds 128"),
        (wrap(Value::from("a".repeat(16_385)).into()), "string length exceeds 16384"),
        (wrap(Value::from("\0".repeat(11_000)).into()), "document bytes exceeds 65536"),
    ] {
        let error = stringify_core(CoreMapping::Ordered(&root)).unwrap_err();
        assert_eq!(error.code, CoreWriteCode::ResourceLimit);
        assert_eq!(error.message, quantity);
    }
    let root = (0..129).map(|i| (format!("key{i}"), Value::Null.into())).collect();
    let error = stringify_core(CoreMapping::Ordered(&root)).unwrap_err();
    assert_eq!(error.code, CoreWriteCode::ResourceLimit);
    assert_eq!(error.message, "top-level entries exceeds 128");
}
