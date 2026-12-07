# @limaformat/lima

[![npm version](https://img.shields.io/npm/v/%40limaformat%2Flima.svg)](https://www.npmjs.com/package/@limaformat/lima)

**LIMA Is Metadata Annotation** — a small, predictable frontmatter format.
A deliberate, focused subset of YAML: the part frontmatter actually needs,
with well-defined types, no surprises, and zero runtime dependencies.

Use Bun or Node.js 24.18.0 or later.

```bash
npm install @limaformat/lima
# or
bun add @limaformat/lima
```

```ts
import { parse } from '@limaformat/lima'

const result = parse(`
title: Hello World
published: 2024-03-01
draft: false
tags:
  - javascript
  - webdev
`)

// {
//   title: 'Hello World',
//   published: 2024-03-01T00:00:00.000Z,  // a Date
//   draft: false,
//   tags: ['javascript', 'webdev']
// }
```

`parse` accepts the raw content **between** the frontmatter delimiters
(`---`) — stripping them is the caller's job.

Four functions are exported:

- `outline(input)` — editor keys, comments, reference tokens and diagnostics.
- `parseCore(input, options?)` — the base format only.
- `parse(input, options?)` — the primary References <!-- facts:language.references_version -->2.1<!-- /facts --> parser; adds
  `${key}` document references and `$(key)` external partials.
- `parseReferences(input, options?)` — deprecated compatibility alias for
  `parse` with the same References <!-- facts:language.references_version -->2.1<!-- /facts --> semantics.

```ts
parse(frontmatter, { strict: false }) // strict defaults to true
parse(frontmatter, { partials: { author: 'Alice' } })
parse(frontmatter, { mode: 'core' }) // same reference-unaware path as parseCore
```

## Editor outlines

```ts
import { outline } from '@limaformat/lima'

const { keys, comments, diagnostics } = outline('author: {name: Ada} # byline')
// keys: paths ['author'] and ['author', 'name'], with key and separator spans
```

`outline` tolerates unfinished content and returns keys in source order, including
all duplicate occurrences. Sequence paths include string indices, such as
`['authors', '0', 'name']`. Quoted keys are decoded; their spans include the quotes.
Comments run from `#` through the physical line's end, excluding its terminator.
Block scalar content contributes no keys or comments.

Spans are half-open. Lines and columns start at 1; columns and offsets count
UTF-16 code units (`offsetUnit: 'utf16-code-unit'`). Positions refer to the raw
input with a leading BOM removed; CRLF and tabs keep their original widths.
Diagnostics contain the first strict parse error and diagnostics from the recovering reader.

`references` lists each active token in source order, including tokens in block
scalars and earlier duplicate values. Each has a `kind` (document or partial),
the literal `token` and its `span`. A resolved document token's `target.key`
is the selected source key, including through mapping aliases. Its
`target.kind` is the source value's kind. Targets follow non-strict duplicate
handling and the parser's reference edge budget. If the document contains a
partial, a selected document path has the target `'needs-partials'`. Missing
paths and partial tokens have no target. A flow collection that cannot be read
even in non-strict mode also prevents navigation. Input limits suppress all spans.
A reference expansion limit suppresses keys, comments and navigation targets,
while the source tokens remain available for hover.

The **[guide](https://github.com/limaformat/lima/blob/main/docs/guide.md)**
covers Core <!-- facts:language.core_version -->1.3<!-- /facts --> and References <!-- facts:language.references_version -->2.1<!-- /facts --> syntax, resource limits, strict mode, and the
public API. The normative rules are defined in the
**[References <!-- facts:language.references_version -->2.1<!-- /facts --> specification](https://github.com/limaformat/lima/blob/main/docs/lima-references-2.0-spec.md)**.

Why Lima exists, the case against YAML, and security rationale:
**[repository README](https://github.com/limaformat/lima#readme)**.

The [Lima Core <!-- facts:language.core_version -->1.3<!-- /facts -->](https://github.com/limaformat/lima/blob/main/docs/lima-core-1.0-spec.md)
and [Lima References <!-- facts:language.references_version -->2.1<!-- /facts -->](https://github.com/limaformat/lima/blob/main/docs/lima-references-2.0-spec.md)
specifications are the source of truth for these public entry points. The
frozen References 1.0 implementation remains available internally to run its
independent conformance suite.

Migrating existing YAML frontmatter:
[docs/migrating-from-yaml.md](https://github.com/limaformat/lima/blob/main/docs/migrating-from-yaml.md).
Static site generator integration status:
[docs/integrations.md](https://github.com/limaformat/lima/blob/main/docs/integrations.md).

## License

ISC — see
[LICENSE](https://github.com/limaformat/lima/blob/main/js/LICENSE) (also
included in this package as `LICENSE`).
