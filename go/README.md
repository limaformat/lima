# Lima for Go

**YAML front matter, without surprises.**
Lima reads your YAML front matter the way YAML does — or tells you why not.
References (`${…}`, with `$$` for a literal `$`), partials (`$(…)`) and line joins (`^^`) are Lima's own additions on top.
Quoted values interpolate source references and keep the result as text.
Not every difference from YAML has a diagnostic: for `"x: |\n  a"`, a `|` body that ends the input without a line
break, Lima returns `"a\n"` where YAML 1.2.2 gives `"a"`. [Differences from the YAML baseline](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md#11-versions-and-the-yaml-boundary)

Package `lima` implements Lima <!-- facts:language.version -->2.4.0<!-- /facts -->, Core and References, in Go 1.22 or later with <!-- facts:packages.runtime_dependencies_by_package.go -->0<!-- /facts --> dependencies outside the standard library. It is a port of the TypeScript reference, file by file, and passes every case of the Lima 2.4 conformance corpus that Go can express. [Specification](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md) · [Corpus](https://github.com/limaformat/lima/tree/main/corpus/lima-2) · [TypeScript package](https://github.com/limaformat/lima/tree/main/js)

## Install and parse

```sh
go get github.com/limaformat/lima/go/v2
```

```go
import "github.com/limaformat/lima/go/v2"
```

The package name is `lima`. Pass the text **between** the front matter fences. [`SplitFrontMatter`](#front-matter-fences) finds them in a Markdown file.

```go
text := "title: Field notes\npublished: 2026-12-07\nbyline: ${title} by $(author)"
page, err := lima.Parse(text, lima.ParseOptions{Partials: map[string]any{"author": "Ada"}})
if err != nil {
	log.Fatal(err)
}
fmt.Println(page["byline"])    // Field notes by Ada
fmt.Println(page["published"]) // 2026-12-07 00:00:00 +0000 UTC

core, err := lima.ParseCore(text, lima.CoreOptions{})
if err != nil {
	log.Fatal(err)
}
fmt.Println(core["byline"]) // ${title} by $(author)
```

| Entry point | Options | Reading |
| --- | --- | --- |
| `Parse(input, ParseOptions{Mode, Partials, Lenient, OnWarning})` | The zero value gives every default | A lone unquoted reference copies its value. Quoted values always interpolate to text. `Mode: lima.ModeCore` reads Core. |
| `ParseCore(input, CoreOptions{Lenient, OnWarning})` | The zero value gives every default | Reads Core directly. Token spellings and `$$` stay literal. |

`input` is a `string` or a `[]byte`, in UTF-8, or a value of a type defined on either, such as `json.RawMessage`. Both entry points return the root mapping and an error. The default is strict. `Lenient: true` applies the specified recoveries and reports each to `OnWarning`: every recovery warns. `ParseReferences` remains as a deprecated alias of `Parse`.

## Values

| Lima | Go |
| --- | --- |
| Mapping | `map[string]any` |
| Sequence | `[]any` |
| String, boolean, null | `string`, `bool`, `nil` |
| Integer, float | `int64` within ±(2⁵³ − 1) and `float64`, kept apart |
| UTC instant | `time.Time` in UTC with whole seconds |

This is the shape `encoding/json` gives an `any`, with `int64` and `time.Time` beside `float64` as the common YAML and TOML packages have them. A result goes into a type switch, a template or `json.Marshal` as it is, and back into `Partials`. A Go map has no order, and a Lima mapping has none. An empty sequence is an empty slice and never `nil`.

## Errors and warnings

```go
_, err := lima.Parse("a: 1\na: 2", lima.ParseOptions{})
var refused *lima.LimaError
if errors.As(err, &refused) {
	fmt.Println(refused.Code, refused.Line, refused.Key) // DUPLICATE_KEY 2 a
}

var warnings []lima.Diagnostic
meta, err := lima.Parse("a: 1\na: 2", lima.ParseOptions{
	Lenient:   true,
	OnWarning: func(d lima.Diagnostic) { warnings = append(warnings, d) },
})
fmt.Println(meta, err, len(warnings)) // map[a:2] <nil> 1
```

A refused document or partial is a `*LimaError`. It embeds a `Diagnostic`, the value `OnWarning` receives for each warning, in order: `Code`, `Message`, `Line`, `Column`, `Token`, `Key`, `Partial` and `Path`. A field that does not apply holds its zero value. A line and a column start at 1 and a token and a path are never empty, so zero says absent. A key and a partial name can be the empty string, so `HasKey` and `HasPartial` say whether they are there. A panic of the callback passes through the call. Without a callback, warnings go nowhere.

A call that breaks the call contract returns a `*CallError`, which has no Lima code: a `Mode` that is neither constant, or a `Partials` map, even an empty one, together with `ModeCore`.

## Partials

A partial is read by the kind of its values, through reflection that calls none of their methods: `nil`, strings, booleans, integers of every size, floats, `time.Time`, slices and arrays, and maps whose key type is a string type. So `[]string`, `map[string]int`, a named string type and the result of an earlier `Parse` are all partials. A nil slice or map is an empty collection. Anything else, such as a pointer, a struct, a function or a map with another key type, returns `INVALID_PARTIAL` at its path rather than being converted.

Integers stay integers through copies and interpolate in base ten. One outside ±(2⁵³ − 1) is refused. Floats interpolate in ECMAScript's notation (§9.3), so `1e21` reads `1e21` and `1e20` reads `100000000000000000000`. A `time.Time` is the instant it names whatever its location, rounded down to a whole second. Its UTC year must be 1 through 9999. All partials are validated and copied in code point order before the document is read, including unused entries. The node budget of §7 bounds what validation stores, not how long it scans. A supplied map is scanned in full, each key once. The budget can still reach one key for each node it has left, and one more. At most twice that many keys are held during the scan, and the first of them in sorted order are kept. Their values are validated in that order until the first failure.

## Writing Core front matter

Use `StringifyCore` to write the YAML-compatible Core document that goes between the front matter fences.
To keep the order of the keys, pass ordered pairs as an `OrderedMapping`. A plain map is written in ascending
Unicode code-point order. Choose either form at each mapping level. Slices of `Pair`, including named
slice types, use ordered-pair traversal.

An `OrderedMapping` is a mapping for `StringifyCore` and a sequence for the partials reader, which
accepts an empty slice as `[]` and refuses a nonempty one.

```go
document, err := lima.StringifyCore(lima.OrderedMapping{
	{Key: "title", Value: "Notes"},
	{Key: "draft", Value: false},
})
if err != nil {
	log.Fatal(err)
}
fmt.Print(document)
```

A `float32` is written with its exact value widened to binary64. For example, `float32(0.1)` writes
`0.10000000149011612`. Use `float64(0.1)` to write `0.1`.

Use `errors.As` to retrieve a `*lima.CoreWriteError` with its code, message and path. The path contains
string keys and zero-based integer indices.

## Front matter fences

```go
split := lima.SplitFrontMatter("---\ntitle: Field notes\n---\n# Field notes\n")
if split.Kind == lima.FrontMatterPresent {
	page, err := lima.ParseCore(split.Document, lima.CoreOptions{})
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(page["title"])     // Field notes
	fmt.Printf("%q\n", split.Body) // "# Field notes\n"
}
```

`SplitFrontMatter(input)` splits a Markdown file as the [front matter fences](https://github.com/limaformat/lima/blob/main/docs/front-matter-fences.md) companion specifies. The first line opens when it is three hyphens and optional spaces or tabs, after one optional byte order mark. The next line of three hyphens and optional spaces or tabs closes: a byte order mark is passed over on the first line only. Lines end at CRLF, CR or LF. The result is a `FrontMatterSplit`, and its `Kind` is one of three. A field that its kind does not list holds its zero value.

| `Kind` | Fields |
| --- | --- |
| `FrontMatterNone` | `Body`, the whole input. The first line does not open. |
| `FrontMatterPresent` | `Document` and `Body`, `DocumentStartLine` (always 2), and the zero-based byte offsets `DocumentStart`, `DocumentEnd` (exclusive) and `BodyStart`. |
| `FrontMatterMalformed` | `Finding`, a `FrontMatterFinding` with the `ID` `frontmatter/unclosed`, the one-based `Line` and code-point `Column` of the opener's first hyphen, and a `Hint`. No line closes. |

The document keeps the line break before the closing fence, which a `|` or `>` body at its end reads. A diagnostic at `Line` of the document is at line `DocumentStartLine + Line - 1` of the file, in the same column. The offsets count bytes, as Go indexes a string or a byte slice: `input[DocumentStart:DocumentEnd]` is the document and `input[BodyStart:]` the body.

`input` is a `string` or a `[]byte`, or a value of a type defined on either, as for `Parse`. A byte slice is copied, and `Document` and `Body` are strings. The split reads line breaks, hyphens, spaces, tabs and a leading byte order mark, and neither checks nor changes the rest: bytes that are not UTF-8 stay in the document or the body, and `ParseCore` refuses them in the document. So every input splits, and `SplitFrontMatter` returns no error.

## Where Go decides

The specification leaves these to the binding (§2).

| Choice | Go's reading |
| --- | --- |
| Names | `Parse`, `ParseCore` and the deprecated `ParseReferences`, which §2 keeps for a binding that offered it. |
| Options | Structs whose zero value gives every default. `Lenient` is the negation of `strict`, as §2 suggests. `Mode` is `ModeReferences`, the zero value, or `ModeCore`. A nil `Partials` map is the omitted option and so is a nil `OnWarning`. The compiler refuses an unknown or mistyped option, so those call errors cannot occur. |
| Error mechanism | `(map[string]any, error)`. The error is a `*LimaError` or a `*CallError`, for `errors.As`. No panic of the package leaves it. |
| Text | A `string` or a `[]byte`. Either can hold bytes that are not UTF-8: the first one is `INVALID_DOCUMENT` at its physical line, before the document's size is checked. The document bound counts bytes. Every other length and every column counts code points, as §1 does. A byte order mark stays U+FEFF. A byte slice within the bound is copied before it is read, and one over the bound is refused without being copied. |
| Instants | `time.Time` in UTC with zero nanoseconds, as §2 names it for Go. The count of seconds since the Unix epoch is `t.Unix()`. |
| Host values | Kinds, by reflection (above). Go has no accessors, holes or inherited members, so those checks of §8.1 have nothing to inspect. |
| `outline` | Not ported. The editor operation is outside the parse contract (§2). |

The readers recurse as the TypeScript reference does. The document bound limits how deep a document can nest to a few hundred levels, which the depth check then refuses.

## Conformance and tests

The corpus runner executes every Lima 2.4 case through a probe of this module, as text and as bytes, in both strict settings and as called, and compares values, selected errors and warnings. Calls that only JavaScript can express, such as option accessors, array holes or an unknown option, are listed with the reason Go cannot express them. A differential run compares the module with the TypeScript reference on generated documents. [Probe protocol](https://github.com/limaformat/lima/blob/main/corpus/lima-2/protocol.md)

The probe also runs every case of the [front matter fences suite](https://github.com/limaformat/lima/tree/main/corpus/front-matter), converting each byte offset of a split to the line and code-point column that a case writes, and a differential run compares the split with the TypeScript reference on generated Markdown files.

From `go/`, run the module's own tests with `go test ./...`. From `corpus/runner/`, run `bun src/lima-2.ts --probe go run -C ../../go ./internal/probe` for the corpus and `bun src/lima-2/differential.ts --probe go run -C ../../go ./internal/probe` for the differential, and `bun src/front-matter.ts` and `bun src/front-matter-differential.ts` with the same probe for the split.

[ISC license](https://github.com/limaformat/lima/blob/main/go/LICENSE) · [Unicode license of the key tables](https://github.com/limaformat/lima/blob/main/go/LICENSE-UNICODE)
