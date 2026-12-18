# Lima

**YAML front matter, without surprises.**
Lima reads your YAML front matter the way YAML does — or tells you why not.

- **No value changes silently.** A document reads to the value YAML gives it, or it is refused with an error code,
  a line, a column and a hint. On <!-- facts:front_matter_survey.blocks -->33,711<!-- /facts --> front matter blocks
  from public documentation, <!-- facts:front_matter_survey.different_value_in_words -->no value<!-- /facts --> differed.
  [Measured front matter](docs/migrating-from-yaml.md#measured-front-matter)
- **The same answer in every language.** TypeScript, Python, Go and Rust read the same value and report the same
  error at the same position, even which error wins when a document has several. One conformance corpus checks it
  in <!-- facts:typescript_2.corpus.cases -->1,196<!-- /facts --> cases. [Lima conformance corpus](corpus/lima-2/)
- **Check before you switch.** [`lima check`](cli/README.md) reads the front matter you have as Lima would, as a
  command, a GitHub Action, a pre-commit hook or in your editor, and `--fix` rewrites what Lima reads differently,
  checking that each fix keeps the value. Adapters for
  [gray-matter](js/README.md#read-and-write-front-matter-with-gray-matter) and
  [python-frontmatter](python/README.md#python-frontmatter) let existing code read Lima with a line of configuration.
- **Frozen values.** In Lima 2, the value of every document that strict mode accepts is frozen: no minor version
  changes it, whatever happens to YAML. A new minor version may accept what was an error and add warnings, but no
  accepted value changes.
  [Versions and the YAML boundary](docs/lima-spec.md#11-versions-and-the-yaml-boundary)

References (`${…}`, with `$$` for a literal `$`), partials (`$(…)`) and line joins (`^^`) are Lima's own additions
on top. Not every difference from YAML has a diagnostic: for `"x: |\n  a"`, a `|` body that ends the input without
a line break, Lima returns `"a\n"` where YAML 1.2.2 gives `"a"`. [Differences from the YAML baseline](docs/lima-spec.md#11-versions-and-the-yaml-boundary)

## How large are the reader and writer?

| Measurement | Lima | YAML comparison |
| --- | ---: | ---: |
| Reader code, in words | Core <!-- facts:typescript_2.reader_words.lima_core.code -->8,005<!-- /facts --> | js-yaml `load` path <!-- facts:typescript_2.reader_words.js_yaml_load.code -->11,787<!-- /facts --> |
| Writer code, in words | Core <!-- facts:typescript_2.writer_words.lima_core.code -->1,701<!-- /facts --> | js-yaml `dump` path <!-- facts:typescript_2.writer_words.js_yaml_dump.code -->8,621<!-- /facts --> |
| Complete implementation, in code words | <!-- facts:typescript_2.implementation_words.code -->14,357<!-- /facts --> including References, canonical Core writer, editor outline, front matter splitter, Core inspection, the Bun loader and the gray-matter engine | |
| Whole npm tarball, decimal kB | <!-- facts:typescript_2.package_sizes.lima_npm_tarball_kilobytes_decimal -->72.8<!-- /facts --> | js-yaml <!-- facts:typescript_2.package_sizes.js_yaml_npm_tarball_kilobytes_decimal -->338<!-- /facts --> |
| Specification, in words | Lima <!-- facts:word_counts.specifications.lima_2 -->25,095<!-- /facts --> | YAML 1.2.2 <!-- facts:word_counts.specifications.yaml_1_2_2 -->21,961<!-- /facts --> |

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
