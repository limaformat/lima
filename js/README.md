# @limaformat/lima

**YAML front matter, without surprises.**
Lima reads your YAML front matter the way YAML does — or tells you why not.
References (`${…}`, with `$$` for a literal `$`), partials (`$(…)`) and line joins (`^^`) are Lima's own additions on top.
Quoted values interpolate source references and keep the result as text.
Not every difference from YAML has a diagnostic: for `"x: |\n  a"`, a `|` body that ends the input without a line
break, Lima returns `"a\n"` where YAML 1.2.2 gives `"a"`. [Differences from the YAML baseline](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md#11-versions-and-the-yaml-boundary)

`country: NO` keeps the country code as text, avoiding YAML 1.1's “Norway problem”.
Strict Core uses the YAML 1.2 core schema plus the YAML 1.1 timestamp type as its baseline. For
`draft: True`, strict Core reports an unsupported YAML scalar. Write `true` for a
boolean or `"True"` for a string. Hard limits bound the document and its expansion. There are no aliases
or tags. The TypeScript tests run the Lima 2.4 conformance corpus on Bun and Node, checking the selected
error and its source position. [Corpus](https://github.com/limaformat/lima/tree/main/corpus/lima-2) · [YAML differential test](https://github.com/limaformat/lima/blob/main/compat/test/frontmatter.test.ts)

The front matter survey records agreement with the reference reader and counts each kind of refusal. [Measurement and migration table](https://github.com/limaformat/lima/blob/main/docs/migrating-from-yaml.md#measured-front-matter)

| Measurement | Lima | Comparison |
| --- | ---: | ---: |
| Reader code words | Core <!-- facts:typescript_2.reader_words.lima_core.code -->8,734<!-- /facts --> | js-yaml `load` path <!-- facts:typescript_2.reader_words.js_yaml_load.code -->12,201<!-- /facts --> |
| Writer code words | Core <!-- facts:typescript_2.writer_words.lima_core.code -->1,701<!-- /facts --> | js-yaml `dump` path <!-- facts:typescript_2.writer_words.js_yaml_dump.code -->9,081<!-- /facts --> |
| Complete implementation code words | <!-- facts:typescript_2.implementation_words.code -->15,291<!-- /facts --> | |
| Whole npm tarball, decimal kB | <!-- facts:typescript_2.package_sizes.lima_npm_tarball_kilobytes_decimal -->78.1<!-- /facts --> | js-yaml <!-- facts:typescript_2.package_sizes.js_yaml_npm_tarball_kilobytes_decimal -->401<!-- /facts --> |
| Specification words | <!-- facts:word_counts.specifications.lima_2 -->28,981<!-- /facts --> | YAML 1.2.2 <!-- facts:word_counts.specifications.yaml_1_2_2 -->21,961<!-- /facts --> |

The full TypeScript implementation includes References, the canonical Core writer, the editor outline, the front matter splitter, the Core inspection, the Bun loader and the gray-matter engine. [Measurement method](https://github.com/limaformat/lima/blob/main/js/scripts/wordcount.md)

## Install and parse

Version <!-- facts:packages.versions.typescript -->2.5.0<!-- /facts --> runs on Bun or Node.js <!-- facts:packages.node_minimum_version -->24.18.0<!-- /facts --> or later, with <!-- facts:packages.runtime_dependencies_by_package.typescript -->0<!-- /facts --> runtime dependencies. Install with
`npm install @limaformat/lima` or `bun add @limaformat/lima`. Pass the raw string **between** the
front matter fences. [`splitFrontMatter`](#front-matter-fences) finds them in a Markdown file.

```ts
import { parse, parseCore } from '@limaformat/lima'

const text = 'title: Field notes\npublished: 2026-12-07\nbyline: ${title} by $(author)'
const page = parse(text, { partials: { author: 'Ada' } })
// page.byline is "Field notes by Ada". page.published is a Date at UTC midnight.

const core = parseCore(text)
// core.byline is the literal string "${title} by $(author)".
```

Every mapping, including the root, has a null prototype. Sequences are arrays, numbers are JavaScript
`number` values, and instants are `Date` objects at whole-second precision.

| Entry point | Options | Reading |
| --- | --- | --- |
| `parse(input, options?)` | `mode`, `partials`, `strict`, `onWarning` | Defaults to `mode: 'references'`. A lone unquoted reference copies its value. Quoted values always interpolate to text. |
| `parseCore(input, options?)` | `strict`, `onWarning` | Reads Core directly. Token spellings and `$$` stay literal. `parse(input, { mode: 'core' })` uses this same reader. |
| `parseReferences` | Same as `parse` | Deprecated exact alias of `parse` throughout Lima 2.x. |

`strict` defaults to `true` for both readers. `partials` defaults to an empty mapping in References mode.
Supply names mapped to Lima-compatible values, including plain objects, dense arrays and valid dates.
All partials are validated and copied before the document is read, including unused entries. Invalid
names or values raise `INVALID_PARTIAL`. Core mode rejects a supplied partial set, even an empty one.

### Write canonical Core

```ts
import { CoreNumber, stringifyCore } from '@limaformat/lima'

const text = stringifyCore(new Map<string, unknown>([
  ['title', 'Field notes'],
  ['scale', new CoreNumber('float', 1)],
  ['published', new Date('2026-12-07T00:00:00Z')],
]))
// title: Field notes\nscale: 1.0\npublished: 2026-12-07\n
```

`stringifyCore` takes one plain object or `Map` with string keys. It preserves object enumeration order or map
insertion order at every level. Dense arrays, primitive strings and booleans, `null`, finite numbers and whole-second
`Date` instants are valid values. Arrays can come from any realm. The writer recognizes maps and dates with
`instanceof Map` and `instanceof Date` in its own realm. A sequence cannot directly contain another sequence.
Cycles, accessors, array holes, `undefined`, subsecond instants and values outside the Core limits are refused.

`Number.isSafeInteger` selects integer for native numbers, including `-0`. Other finite numbers are floats. Use
`new CoreNumber('int', value)` or `new CoreNumber('float', value)` to supply the kind explicitly. A typed float
such as `new CoreNumber('float', 1)` writes `1.0`. Both kinds normalize signed zero. Use `inspectCore` to recover
the numeric kinds and order of all keys when writing a document back from its reading.

An empty root writes `''`. Other documents end with LF and are ready to place between front matter fences. The same
ordered, typed value produces the same canonical bytes across patch versions; until the language is declared stable,
a minor version may change them. A wrong call throws `TypeError`.
`CoreWriteError` carries `code` (`INVALID_VALUE` or `RESOURCE_LIMIT`), `message` and a `path` of string keys and numeric
indices. The root path is `[]`. [Canonical Core writing](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md#13-canonical-core-writing)

### Call errors and document errors

A bad call throws a `TypeError` without a Lima `code`. The input must be a string. Options must be a plain
object, omitted, `undefined` or `null`. Lima inspects own enumerable properties. An unknown option, an
accessor for a declared option, a wrong option type or an unknown mode is a call error. A declared
option whose value is `undefined` counts as omitted. Supply `strict` as a boolean, `onWarning` as a
function and `partials` as a plain object.

```ts
import { LimaError, parseCore } from '@limaformat/lima'

try {
  parseCore('title: One\ntitle: Two')
} catch (error) {
  if (!(error instanceof LimaError)) throw error
  console.log(error.code, error.line, error.key) // DUPLICATE_KEY 2 title
}
```

Each `LimaError` carries `code` and `message`. Additional fields depend on the failure.

| Field | When present |
| --- | --- |
| `line` | One-based physical line in the input for a document error. |
| `column`, `token` | One-based Unicode code-point column of the dollar sign and its original token spelling for a reference diagnostic. A malformed opener identifies just `${` or `$(`. |
| `key` | Decoded key at the later occurrence of a duplicate. |
| `partial`, `path` | Partial name when known. A value failure also locates the offending value or containing mapping within that partial. Set-wide failures can omit both. |

Set `strict: false` to use the recoveries in the diagnostics table. For example, a duplicate keeps the
last value and warns. Every recovery warns, so a call that reports no warning returns what strict mode
returns. It also reads a folded block scalar (`>`) as YAML 1.2.2 defines it, a date-time such as Jekyll's
`2024-01-01 10:00:00 +0100` as an instant, a `[key: value]` pair as a mapping, a quoted value that closes on a
later line as YAML 1.2.2 folds it, a `yaml-shared-scalar` (§6) such as `True`, `+3` or `0x10` with the value that YAML
readers give it, and a plain key candidate (§3 step 4) such as `long name`, each with a warning. A plain key
candidate is an unquoted key that YAML reads as a plain scalar and that does not start as a number or a date does
(§3 step 4.5). A candidate, a key that §3 step 3 left, stays malformed where it starts so: `-1`, and also
`2 words`, which YAML reads as a string.
Some failures still throw. `onWarning` receives
structured diagnostics as recovery happens, even if a later error ends the call. With no callback
warnings are discarded. Exceptions thrown by the callback propagate. [Errors and recoveries](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md#10-diagnostics)

```ts
import { parseCore, type Diagnostic } from '@limaformat/lima'

const warnings: Diagnostic[] = []
const page = parseCore('draft: True', { strict: false, onWarning: w => warnings.push(w) })
// page.draft is true. warnings[0].code is "UNSUPPORTED_YAML".
```

### Import Lima files in Bun

Add the preload to `bunfig.toml` for `bun run` and `bun test`.

```toml
preload = ["@limaformat/lima/bun/preload"]

[test]
preload = ["@limaformat/lima/bun/preload"]
```

TypeScript users can opt in to the `*.lima` declaration with a type-only import.
The `@limaformat/lima/bun` types come with the package and need no additional type package.

```ts
import type {} from '@limaformat/lima/bun/preload'
import config from './site.lima'
```

The default export has the value and type returned by `parse`. With the preload, `require('./site.lima').default`
returns the same value. The loader reads UTF-8 Lima documents in strict mode and resolves References using the
default options. With the plugin active, every `.lima` import is parsed, including imports that carry
`with { type: 'text' }`, so use `await Bun.file('./site.lima').text()` to read the text.
An error message starts with the file path followed by
the line and column when the diagnostic supplies them. Bun does not watch `.lima` files for reloads.
For a parsing diagnostic, `error.cause instanceof LimaError` holds even if Bun loads the same version of the
package twice.

For `Bun.build()`, pass the plugin in `plugins`.

```ts
import lima from '@limaformat/lima/bun'

await Bun.build({ entrypoints: ['./app.ts'], outdir: './dist', plugins: [lima] })
```

### Front matter fences

```ts
import { parseCore, splitFrontMatter } from '@limaformat/lima'

const split = splitFrontMatter('---\ntitle: Field notes\n---\n# Field notes\n')
if (split.kind === 'present') {
  const page = parseCore(split.document)
  // page.title is "Field notes". split.body is "# Field notes\n".
}
```

`splitFrontMatter(input)` splits a Markdown file as the [front matter fences](https://github.com/limaformat/lima/blob/main/docs/front-matter-fences.md)
companion specifies. The first line opens when it is three hyphens and optional spaces or tabs, after one optional
byte order mark. The next line of three hyphens and optional spaces or tabs closes: a byte order mark is passed over
on the first line only. Lines end at CRLF, CR, LF or the end of the input. The result's `kind` is one of three:

| `kind` | Members |
| --- | --- |
| `none` | `body`, the whole input. The first line does not open. |
| `present` | `document` and `body`, `documentStartLine` (always 2), and the zero-based UTF-16 offsets `documentStart`, `documentEnd` (exclusive) and `bodyStart`. |
| `malformed` | `finding` with `id` `frontmatter/unclosed`, the one-based `line` and code-point `column` of the opener's first hyphen, and a `hint`. No line closes. |

The document keeps the line break before the closing fence, which a `|` or `>` body at its end reads. A diagnostic
at `line` of the document is at line `documentStartLine + line - 1` of the file, in the same column. An input that
is not a string is a call error.

### Read and write front matter with gray-matter

A project that reads front matter with [gray-matter](https://github.com/jonschlinkert/gray-matter) reads and writes
Lima through the same calls with the engine of `@limaformat/lima/gray-matter`. The engine imports nothing from
gray-matter, and the package keeps no runtime dependency. The tests run it through gray-matter 4.0.3.

```ts
import matter from 'gray-matter'
import { limaEngine } from '@limaformat/lima/gray-matter'

const options = { engines: { lima: limaEngine() }, language: 'lima' }
const file = matter('---\ntitle: Field notes\nbyline: ${title} by $(author)\nprice: $$$$10\n---\n# Field notes\n', options)
// file.data.byline is "${title} by $(author)": Core keeps it as written.
const text = matter.stringify(file, { draft: false }, options)
// ---\ntitle: Field notes\nbyline: ${title} by $(author)\nprice: $$$$10\ndraft: false\n---\n# Field notes\n
```

`limaEngine(options?)` takes the options of `parse` (`mode`, `partials`, `strict`, `onWarning`) and reads them once, as
`parse` reads them: a wrong option throws when the engine is made. gray-matter reads text after the opening `---` as
the name of an engine, a tag that Lima's [fences](https://github.com/limaformat/lima/blob/main/docs/front-matter-fences.md)
do not have, so the language belongs in gray-matter's options, as `language: 'lima'` above. Text after `---` on the
first line, and CR-only line breaks, are therefore gray-matter's to decide, not Lima's, and may select another engine
or throw.

- **Core by default.** Strict Core reads the canonical text that `matter.stringify` writes back to the value written
  (§13). With the default options and fences that gray-matter and Lima both take, a successful
  `matter.stringify(file, {}, options)` of a `file` that `matter(text, options)` read keeps each value as it was read,
  its `${…}`, `$(…)` and `$$` spellings included, but for a top-level `__proto__` key (below). Writing can refuse what
  was read, such as a document that canonical quoting takes over the byte limit, or whitespace that gray-matter would
  trim. `limaEngine({ mode: 'references', partials })` resolves references and partials, and `matter.stringify` then
  writes the resolved values: `${title}` is gone from the file, and `$$$$10`, read as `$$10`, is written `$$10` and
  reads `$10` next time.
- **Values read as Lima reads them.** `file.data` is what `parse` returns, mappings with a null prototype.
  gray-matter's YAML engine, js-yaml 3, reads `country: no`, `scale: 1.0` and `published: 2026-12-07` as Lima does,
  and `draft: True` and `color: 0x1F` as `true` and `31`, which strict Lima refuses and non-strict Lima reads alike
  with a warning. A refused document throws
  `LimaError`, whose line 1 is the first line after the opening fence. gray-matter passes its own options to the
  engine as well, and they do not reach Lima.
- **Canonical Core written.** `matter.stringify` writes the data with `stringifyCore` between the fences, such as
  `published: 2026-12-07` where js-yaml writes `2026-12-07T00:00:00.000Z`. A value that Core cannot hold throws
  `CoreWriteError`. Empty data writes the content without front matter, as for YAML. gray-matter trims the text that
  an engine writes, which would drop wide whitespace such as U+3000 at the end of a `|` body on the last line: the
  engine throws an `Error` that names it, and before another key the value keeps its whitespace.

gray-matter, not Lima, finds the front matter and handles the file around it, and the engine does not repair that.
Where a caller needs Lima's fences exactly, `splitFrontMatter` finds them and `parse` or `parseCore` reads its
`document`. [`lima check`](https://github.com/limaformat/lima/blob/main/cli/README.md) reads the fences that way and
reports one that no line closes as `frontmatter/unclosed`.

- **The fences.** gray-matter closes at the first line that starts with `---`, also `---oops` or `----`, and keeps
  the rest of that line in the content, as it keeps the spaces and tabs after a closing `---`. With other
  `delimiters`, a line of the front matter can close it, such as `end: 1` for `end`.
- **An unclosed fence.** For an opening `---` that no line closes, gray-matter reads the rest of the file as front
  matter and returns empty content. It passes the engine the same text as for a closed block, so the engine reads it
  with a final LF too: one byte more, which a document at the byte limit exceeds, and with `strict: false` a folded
  value at the end keeps its line break. A Markdown heading there reads as a Lima comment, and a paragraph is refused.
- **Empty front matter.** An empty block, or one of only whitespace and `#` comments, gives gray-matter's own `{}`,
  a plain object, without the engine, so Lima's checks do not run on it: an ill-formed character, wide whitespace or
  a document over the byte limit there is no error. A line of `#` alone reaches the engine where lines end with LF,
  and not with CRLF.
- **Writing.** `matter.stringify(file, data, options)` merges explicit `data` shallowly over `file.data` into a plain
  object, `Object.assign({}, file.data, data)`, before the engine sees it. A key of `data` replaces that of `file.data`
  whole, a top-level `__proto__` key is lost in the merge or makes the write fail, a `Map` gives no entries, and a
  getter runs in the merge, where `stringifyCore` alone would refuse it. A successful `stringifyCore(file.data)` keeps
  every key. Without options, gray-matter has no `lima` engine and throws. `file.stringify({}, options)` writes what
  `matter.stringify(file, {}, options)` writes, though gray-matter's types declare it with a language name alone.
- **The cache.** gray-matter caches a reading by its text only for a call without options (`matter.cache`), and such
  a call reads with gray-matter's own engines: YAML, or one that a tag after the opening fence names, such as
  `---json`. A call with the engine passes options, so gray-matter reads the file each time and never returns a cached
  reading.

### Core inspection

```ts
import { inspectCore } from '@limaformat/lima'

const { value, diagnostics, keys, scalars } = inspectCore('version: 1.10\ndraft: True')
// value is { version: 1.1, draft: true }.
// diagnostics[0] is the UNSUPPORTED_YAML warning for True, with severity "warning",
// position { line: 2, column: 8, offset: 21 }, detail "unsupported YAML scalar: \"True\""
// and hint "Quote the value or use Lima's spelling".
// keys[1] is the key at path ["draft"], with its span from column 1 to column 6 of line 2.
// scalars[0] is the float at path ["version"], with spelling "1.10" and its span.
```

`inspectCore(input)` reads a document exactly as `parseCore(input, { strict: false })` does and returns what a
checking tool reports: where each diagnostic, each key and each scalar stands, and how the scalar is spelled. It is a tooling
interface of this package, outside the language specification: a position, a severity, a detail and a hint are no
fields of the specification's diagnostics, and the conformance corpus does not test them. It reads Core only and takes no options.
An input that is not a string is a call error.

| Member | Content |
| --- | --- |
| `value` | The mapping that `parseCore` returns. Absent where `parseCore` throws. |
| `diagnostics` | Every warning that `onWarning` receives, in that order, then the error that `parseCore` throws, if any. The inspection stops at that error and does not read on as `outline` does. Each diagnostic keeps its fields (`code`, `message`, `line`, `key`) and adds `severity` (`warning` or `error`), `position`, `detail`, and `hint` where its message ends with one. The `message` is `Lima: `, the `detail`, ` at line ` with the `line`, and after `. ` the `hint`: a tool that names the place itself reports the `detail` and the `hint`. |
| `keys` | The key of every mapping member of `value` in the order of the input, also of a member whose value is a collection: its `path`, which ends with the key, and its `span` (`start` and exclusive `end`), which covers the key as written, a quoted key with its quotes. Of two duplicate keys it is the later one, whose value the member has. |
| `scalars` | Every scalar of `value` in the order of the input: its `path` (an item of a sequence by its index), `kind` (`string`, `int`, `float`, `bool`, `null` or `instant`), `spelling` (the text in the input, a quoted string with its quotes) and `span`. A quoted value that stands over several lines also has `lines`: for each of its lines the `span` of its text, that `text` as the value has it, and the `separator` that joins it to the text before, a space, line breaks or nothing. |

A position is `{ line, column, offset }`, as `splitFrontMatter` gives its boundaries: a one-based line, a one-based
column in Unicode code points and a zero-based offset in UTF-16 code units from the start of the input. For the place
in a Markdown file, add `documentStartLine - 1` to the line and `documentStart` to the offset.

A float's spelling is the text that the reader converted: `1.10` for the value `1.1`. The span of a block scalar runs
from its `|` or `>` to the end of the body that the reader took for it: to the start of the first line after the body,
with the body's last line break, or to the end of the input. The span of a quoted value over several lines runs from
its opening quote to its closing one. A null that no text spells, as in an entry without a
value or an empty flow item, has an empty span where its text would start.

The `position` of a diagnostic points at one character. A condition of the whole document has the position
`'document'` and no column.

| Condition | Code | The column points at |
| --- | --- | --- |
| Ill-formed input text | `INVALID_DOCUMENT` | The first ill-formed character |
| Document byte limit, top-level entry limit or depth limit | `RESOURCE_LIMIT` | Nothing: the position is `'document'` |
| Key length | `RESOURCE_LIMIT` | The first character of the key |
| String length of an inline value | `RESOURCE_LIMIT` | The first character of the value |
| Block scalar length | `RESOURCE_LIMIT` | The first character of the header's key |
| Duplicate key | `DUPLICATE_KEY` | The first character of the later key |
| Tab in indentation | `INVALID_INDENTATION` | The tab |
| Skipped line | `INVALID_INDENTATION`, `UNRECOGNIZED_LINE` | The first character after the line's indentation |
| Item with an invalid key, with a second dash, a flow sequence or a bare `\|` | `INVALID_FLOW_SYNTAX`, `INVALID_INDENTATION`, `UNRECOGNIZED_LINE`, `UNSUPPORTED_YAML` | The item's dash, the outer of two |
| Unclosed quote, or text after a closing quote | `INVALID_QUOTE` | The opening quote |
| Quoted value over several lines | `INVALID_QUOTE` | The opening quote |
| Invalid escape | `INVALID_ESCAPE` | The backslash |
| Unclosed or mismatched flow collection, or text after its closer | `INVALID_FLOW_SYNTAX` | The collection's opening bracket or brace |
| Forbidden nested flow collection | `INVALID_FLOW_SYNTAX` | The nested collection's opening bracket or brace |
| Empty flow item | `INVALID_FLOW_SYNTAX` | The comma that ends the item |
| Trailing comma | `INVALID_FLOW_SYNTAX` | That comma |
| Flow mapping item without a separator or with an invalid key, or a pair in a flow sequence | `INVALID_FLOW_SYNTAX` | The first character of the item |
| Unsupported YAML spelling of a value, number out of range, or invalid date or date-time | `INVALID_DATE`, `INVALID_NUMBER`, `UNSUPPORTED_YAML` | The first character of the value |
| Folded header, comment after a `\|` header, or `\|` in a flow collection | `UNSUPPORTED_YAML` | The header's `\|` or `>` |
| Explicit key indicator | `UNSUPPORTED_YAML` | The `?` |
| Unquoted key that requires quotes: a typed scalar or a plain key | `UNSUPPORTED_YAML` | The first character of the key |
| Whitespace other than a space or tab at a boundary | `UNSUPPORTED_YAML` | That character |
| Tab on an empty block scalar line | `INVALID_INDENTATION` | The first tab of the line |
| Excess indentation on a leading empty block scalar line | `INVALID_INDENTATION` | The first space beyond the indentation of the first line of text |

### Editor outlines

```ts
import { outline } from '@limaformat/lima'

const page = outline('author: {name: Ada}\nby: ${author.name} # byline')
// page.keys includes the path ['author', 'name'].
// page.references[0].target identifies that key and its value kind.
```

`outline(input)` tolerates unfinished text and returns `keys`, `comments`, `references`, `diagnostics`
and `offsetUnit`. Keys include their paths and separator spans. Reference kinds are `document`,
`partial` and `escape` (`$$`). A document reference may have a navigation target. Partial lookup needs
caller data. Spans are half-open in the BOM-free buffer, with zero-based offsets and one-based lines
and columns. Editor offsets and columns count UTF-16 code units. Parse diagnostics count columns in
Unicode code points.

[Project README](https://github.com/limaformat/lima#readme) · [Writing Lima](https://github.com/limaformat/lima/blob/main/docs/guide.md) · [Changelog](https://github.com/limaformat/lima/blob/main/js/CHANGELOG.md) · [ISC license](https://github.com/limaformat/lima/blob/main/js/LICENSE) · [Unicode license of the key tables](https://github.com/limaformat/lima/blob/main/js/LICENSE-UNICODE)
