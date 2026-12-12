# Measuring the Lima reader

The first comparison is the TypeScript code reached by Lima Core against the source modules on
js-yaml's `load()` path. These entry points both turn document text into values. Counting the whole
Lima package also includes reference lookup, partial validation, expansion, the editor outline,
the front matter splitter, the Core inspection and the Bun loader.
The npm tarball measures what an application downloads.

| Measurement | Lima | Comparison |
| --- | ---: | ---: |
| Reader code words | <!-- facts:typescript_2.reader_words.lima_core.code -->7,264<!-- /facts --> | js-yaml `load` <!-- facts:typescript_2.reader_words.js_yaml_load.code -->11,787<!-- /facts --> |
| Reader comment words | <!-- facts:typescript_2.reader_words.lima_core.comments -->1,797<!-- /facts --> | js-yaml `load` <!-- facts:typescript_2.reader_words.js_yaml_load.comments -->2,144<!-- /facts --> |
| Complete implementation code words | <!-- facts:typescript_2.implementation_words.code -->12,171<!-- /facts --> | |
| Whole npm tarball, bytes | <!-- facts:typescript_2.package_sizes.lima_npm_tarball_bytes -->61,140<!-- /facts --> | js-yaml <!-- facts:typescript_2.package_sizes.js_yaml_npm_tarball_bytes -->338,050<!-- /facts --> |
| Specification words | <!-- facts:word_counts.specifications.lima_2 -->21,115<!-- /facts --> | YAML 1.2.2 <!-- facts:word_counts.specifications.yaml_1_2_2 -->21,961<!-- /facts --> |

## Counting source

The TypeScript scanner separates code and comments before counting words by whitespace. The manifest
selects Core declarations by name in shared modules and counts a selected declaration in full.
Both Lima buckets exclude generated Unicode table data. The js-yaml bucket counts whole source
modules reachable from `load`, including the schemas and tag implementations they import. The
installed js-yaml <!-- facts:word_counts.implementations.js_yaml_version -->5.2.3<!-- /facts --> source map supplies the original TypeScript. [Bucket manifest](wordcount.manifest.json)

From `js/`, run the following commands to see the contribution of each module.

```sh
bun scripts/wordcount.ts --manifest scripts/wordcount.manifest.json --bucket lima-2-core
bun scripts/wordcount.ts --manifest scripts/wordcount.manifest.json --bucket js-yaml-load
bun scripts/wordcount.ts --manifest scripts/wordcount.manifest.json --bucket lima-2
```

## Counting specifications and packages

The Lima count covers the entire raw specification Markdown, including tables and examples. It leaves out
the two marker lines around each example table, which render as nothing.
The external YAML figure is the recorded word count for YAML 1.2.2. For the tarballs, the facts
script reads `size` from `npm pack --ignore-scripts --dry-run --json` for the built Lima package and
the installed js-yaml package. Exact compressed sizes are measured on Linux.

After building `js/`, run `bun scripts/facts.ts` at the repository root to regenerate the facts
and the marked sizes in documentation. Use `bun scripts/facts.ts --check` to verify them.
[Generated facts](../../docs/facts.lima)
