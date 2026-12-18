# Lima

**Lima reads your YAML front matter the way YAML does — or tells you why not.**
References (`${…}`, with `$$` for a literal `$`), partials (`$(…)`) and line joins (`^^`) are Lima's own additions on top.
Not every difference from YAML has a diagnostic: for `"x: |\n  a"`, a `|` body that ends the input without a line
break, Lima returns `"a\n"` where YAML 1.2.2 gives `"a"`. [Differences from the YAML baseline](docs/lima-spec.md#11-versions-and-the-yaml-boundary)

## Why Lima?

A country code should survive a round trip through your publishing tools. Older YAML readers can turn
`country: NO` into a boolean (the “Norway problem”). In Lima it reads as the string `"NO"`.
Strict Core reports an unsupported YAML scalar for `draft: True`. Its hint says “Quote the value or use
Lima's spelling”. Write `draft: true` for the boolean or `draft: "True"` for text.
The baseline is the YAML 1.2 core schema with the YAML 1.1 timestamp type. [YAML boundary](docs/lima-spec.md#11-versions-and-the-yaml-boundary)

Lima bounds the input, nesting, strings and reference expansion. It reads a mapping of data with no
aliases or tags. When a document has several faults, conforming readers select the same error at the
same source position. One conformance corpus checks values and structured diagnostics across <!-- facts:typescript_2.corpus.cases -->1,157<!-- /facts --> cases. [Lima conformance corpus](corpus/lima-2/)

The [differential test](compat/test/frontmatter.test.ts) compares strict Core with the reference YAML.
The dated front matter survey records which documents both readers accepted and why others were refused. [Method, refusals and migration examples](docs/migrating-from-yaml.md#measured-front-matter)

## How large are the reader and writer?

| Measurement | Lima | YAML comparison |
| --- | ---: | ---: |
| Reader code, in words | Core <!-- facts:typescript_2.reader_words.lima_core.code -->7,539<!-- /facts --> | js-yaml `load` path <!-- facts:typescript_2.reader_words.js_yaml_load.code -->11,787<!-- /facts --> |
| Writer code, in words | Core <!-- facts:typescript_2.writer_words.lima_core.code -->1,701<!-- /facts --> | js-yaml `dump` path <!-- facts:typescript_2.writer_words.js_yaml_dump.code -->8,621<!-- /facts --> |
| Complete implementation, in code words | <!-- facts:typescript_2.implementation_words.code -->13,799<!-- /facts --> including References, canonical Core writer, editor outline, front matter splitter, Core inspection, the Bun loader and the gray-matter engine | |
| Whole npm tarball, decimal kB | <!-- facts:typescript_2.package_sizes.lima_npm_tarball_kilobytes_decimal -->69.5<!-- /facts --> | js-yaml <!-- facts:typescript_2.package_sizes.js_yaml_npm_tarball_kilobytes_decimal -->338<!-- /facts --> |
| Specification, in words | Lima <!-- facts:word_counts.specifications.lima_2 -->23,659<!-- /facts --> | YAML 1.2.2 <!-- facts:word_counts.specifications.yaml_1_2_2 -->21,961<!-- /facts --> |

The reader and writer comparisons count source code separately from comments and exclude generated Unicode data.
The tarballs include everything shipped. [Counting method](js/scripts/wordcount.md) · [Generated facts](docs/facts.lima)

## Read a document

Install `@limaformat/lima` with `npm install @limaformat/lima` or `bun add @limaformat/lima`.
`splitFrontMatter` splits a Markdown file at its front matter fences as the [companion specification](docs/front-matter-fences.md) says.
Pass the text between them to `parseCore` for YAML-style data or `parse` to enable references.

```ts
import { parse } from '@limaformat/lima'

const page = parse('country: NO\npublished: 2026-12-07\ntitle: Notes from ${country}')
// page.country is "NO", page.published is a Date at UTC midnight,
// and page.title is "Notes from NO".
```

[Writing front matter](docs/front-matter.md) · [Language guide](docs/guide.md) · [TypeScript API](js/README.md) · [Site generator integrations](docs/integrations.md)

## Implementations and editors

The TypeScript package implements Lima <!-- facts:language.version -->2.3.0<!-- /facts -->. [Package](js/) · [Specification](docs/lima-spec.md)
The Python package `limaformat` implements it too. [Package](python/)
So does the Go module `github.com/limaformat/lima/go/v2`. [Module](go/)
The Rust crate `lima` implements it as well. [Crate](rust/)
`lima check` reads the front matter of your Markdown files as Lima does and reports what Lima rejects and what it
reads differently, without anyone switching parsers. [Command-line checker](cli/) ·
[GitHub Action](cli/README.md#github-actions)
Editor support ships as a [VS Code extension](editors/vscode/) and a [Language Server Protocol server](editors/lsp/).

The name stands for *LIMA Is Metadata Annotation*.

[Website](https://limaformat.dev) · [Contributing and running the gate](CONTRIBUTING.md) · [Security](SECURITY.md) · [ISC license](LICENSE) · [Unicode license of the key tables](LICENSE-UNICODE)
