# Measuring the Lima reader and writer

The reader comparison counts the TypeScript code reached by `parseCore()` against the source modules on
js-yaml's `load()` path. The writer comparison counts the TypeScript code reached by `stringifyCore()`
against the source modules on js-yaml's `dump()` path. Counting the whole
Lima package also includes reference lookup, partial validation, expansion, the editor outline,
the front matter splitter, the Core inspection, the Bun loader and the gray-matter engine.
The npm tarball measures what an application downloads.

| Measurement | Lima | Comparison |
| --- | ---: | ---: |
| Reader code words | <!-- facts:typescript_2.reader_words.lima_core.code -->8,750<!-- /facts --> | js-yaml `load` <!-- facts:typescript_2.reader_words.js_yaml_load.code -->11,787<!-- /facts --> |
| Reader comment words | <!-- facts:typescript_2.reader_words.lima_core.comments -->3,079<!-- /facts --> | js-yaml `load` <!-- facts:typescript_2.reader_words.js_yaml_load.comments -->2,144<!-- /facts --> |
| Writer code words | <!-- facts:typescript_2.writer_words.lima_core.code -->1,701<!-- /facts --> | js-yaml `dump` <!-- facts:typescript_2.writer_words.js_yaml_dump.code -->8,621<!-- /facts --> |
| Writer comment words | <!-- facts:typescript_2.writer_words.lima_core.comments -->134<!-- /facts --> | js-yaml `dump` <!-- facts:typescript_2.writer_words.js_yaml_dump.comments -->3,657<!-- /facts --> |
| Complete implementation code words | <!-- facts:typescript_2.implementation_words.code -->15,232<!-- /facts --> | |
| Whole npm tarball, bytes | <!-- facts:typescript_2.package_sizes.lima_npm_tarball_bytes -->78,119<!-- /facts --> | js-yaml <!-- facts:typescript_2.package_sizes.js_yaml_npm_tarball_bytes -->338,050<!-- /facts --> |
| Specification words | <!-- facts:word_counts.specifications.lima_2 -->28,828<!-- /facts --> | YAML 1.2.2 <!-- facts:word_counts.specifications.yaml_1_2_2 -->21,961<!-- /facts --> |

## Counting source

The TypeScript scanner separates code and comments before counting words by whitespace. The manifest
selects Core declarations by name in shared modules and counts a selected declaration in full.
All Lima buckets exclude generated Unicode table data. Each js-yaml bucket starts at its entry module and
follows static value imports, side-effect imports and value re-exports. Type-only imports and re-exports
add no modules. Each reachable module is counted in full, including the schemas and tag implementations.
The installed js-yaml <!-- facts:word_counts.implementations.js_yaml_version -->5.2.3<!-- /facts --> source map supplies the original TypeScript. [Bucket manifest](wordcount.manifest.json)

From `js/`, run the following commands to see the contribution of each module.

```sh
bun scripts/wordcount.ts --manifest scripts/wordcount.manifest.json --bucket lima-2-core
bun scripts/wordcount.ts --manifest scripts/wordcount.manifest.json --bucket js-yaml-load
bun scripts/wordcount.ts --manifest scripts/wordcount.manifest.json --bucket lima-2-writer
bun scripts/wordcount.ts --manifest scripts/wordcount.manifest.json --bucket js-yaml-dump
bun scripts/wordcount.ts --manifest scripts/wordcount.manifest.json --bucket lima-2
```

## Counting specifications and packages

The Lima counts cover the raw specification Markdown, including tables and examples. They exclude
the marker lines around example tables and ordered list ordinals in prose.
The external YAML figure is the recorded word count for YAML 1.2.2. For the tarballs, the facts
script reads `size` from `npm pack --ignore-scripts --dry-run --json` for the built Lima package and
the installed js-yaml package. Exact compressed sizes are measured on Linux.

After building `js/`, run `bun scripts/facts.ts` at the repository root to regenerate the facts
and the marked sizes in documentation. Use `bun scripts/facts.ts --check` to verify them.
[Generated facts](../../docs/facts.lima)
