# @limaformat/lima

**Lima reads your YAML front matter the way YAML does — or tells you why not.**
References (`${…}`, with `$$` for a literal `$`), partials (`$(…)`) and line joins (`^^`) are Lima's own additions on top.
Not every difference from YAML has a diagnostic: for `"x: |\n  a"`, a `|` body that ends the input without a line
break, Lima returns `"a\n"` where YAML 1.2.2 gives `"a"`. [Differences from the YAML baseline](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md#11-versions-and-the-yaml-boundary)

`country: NO` keeps the country code as text, avoiding YAML 1.1's “Norway problem”.
Strict Core uses the YAML 1.2 core schema plus the YAML 1.1 timestamp type as its baseline. For
`draft: True`, strict Core reports an unsupported YAML scalar. Write `true` for a
boolean or `"True"` for a string. Hard limits bound the document and its expansion. There are no aliases
or tags. The TypeScript tests run the Lima 2.1 conformance corpus on Bun and Node, checking the selected
error and its source position. [Corpus](https://github.com/limaformat/lima/tree/main/corpus/lima-2) · [YAML differential test](https://github.com/limaformat/lima/blob/main/compat/test/frontmatter.test.ts)

The front matter survey records agreement with the reference reader and counts each kind of refusal. [Measurement and migration table](https://github.com/limaformat/lima/blob/main/docs/migrating-from-yaml.md#measured-front-matter)

The Core reader contains <!-- facts:typescript_2.reader_words.lima_core.code -->6,880<!-- /facts --> code words, compared with <!-- facts:typescript_2.reader_words.js_yaml_load.code -->11,787<!-- /facts --> for js-yaml's `load` path.
The full TypeScript implementation, including References, the editor outline and the front matter splitter, contains <!-- facts:typescript_2.implementation_words.code -->10,690<!-- /facts --> code words.
The whole npm tarballs are <!-- facts:typescript_2.package_sizes.lima_npm_tarball_kilobytes_decimal -->53<!-- /facts --> kB for Lima and <!-- facts:typescript_2.package_sizes.js_yaml_npm_tarball_kilobytes_decimal -->338<!-- /facts --> kB for js-yaml.
The Lima specification is <!-- facts:word_counts.specifications.lima_2 -->21,115<!-- /facts --> words against <!-- facts:word_counts.specifications.yaml_1_2_2 -->21,961<!-- /facts --> for YAML 1.2.2. [Measurement method](https://github.com/limaformat/lima/blob/main/js/scripts/wordcount.md)

## Install and parse

Version <!-- facts:packages.versions.typescript -->2.1.0<!-- /facts --> runs on Bun or Node.js <!-- facts:packages.node_minimum_version -->24.18.0<!-- /facts --> or later, with <!-- facts:packages.runtime_dependencies_by_package.typescript -->0<!-- /facts --> runtime dependencies. Install with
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
| `parse(input, options?)` | `mode`, `partials`, `strict`, `onWarning` | Defaults to `mode: 'references'`. A lone token copies its value. A token embedded in text interpolates it. |
| `parseCore(input, options?)` | `strict`, `onWarning` | Reads Core directly. Token spellings and `$$` stay literal. `parse(input, { mode: 'core' })` uses this same reader. |
| `parseReferences` | Same as `parse` | Deprecated exact alias of `parse` throughout Lima 2.x. |

`strict` defaults to `true` for both readers. `partials` defaults to an empty mapping in References mode.
Supply names mapped to Lima-compatible values, including plain objects, dense arrays and valid dates.
All partials are validated and copied before the document is read, including unused entries. Invalid
names or values raise `INVALID_PARTIAL`. Core mode rejects a supplied partial set, even an empty one.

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
`2024-01-01 10:00:00 +0100` as an instant and a `[key: value]` pair as a mapping, each with a warning. Some failures still throw. `onWarning` receives
structured diagnostics as recovery happens, even if a later error ends the call. With no callback
warnings are discarded. Exceptions thrown by the callback propagate. [Errors and recoveries](https://github.com/limaformat/lima/blob/main/docs/lima-spec.md#10-diagnostics)

```ts
import { parseCore, type Diagnostic } from '@limaformat/lima'

const warnings: Diagnostic[] = []
const page = parseCore('draft: True', { strict: false, onWarning: w => warnings.push(w) })
// page.draft is "True". warnings[0].code is "UNSUPPORTED_YAML".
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
on the first line only. Lines end at CRLF, CR or LF. The result's `kind` is one of three:

| `kind` | Members |
| --- | --- |
| `none` | `body`, the whole input. The first line does not open. |
| `present` | `document` and `body`, `documentStartLine` (always 2), and the zero-based UTF-16 offsets `documentStart`, `documentEnd` (exclusive) and `bodyStart`. |
| `malformed` | `finding` with `id` `frontmatter/unclosed`, the one-based `line` and code-point `column` of the opener's first hyphen, and a `hint`. No line closes. |

The document keeps the line break before the closing fence, which a `|` or `>` body at its end reads. A diagnostic
at `line` of the document is at line `documentStartLine + line - 1` of the file, in the same column. An input that
is not a string is a call error.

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
