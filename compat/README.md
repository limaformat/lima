# Comparing Lima front matter with YAML

The differential test reads generated and hand-authored documents with strict `parseCore` and
js-yaml's YAML 1.2 core schema plus the YAML 1.1 timestamp type. Where both readers accept the
document, their values must agree. Lima `^^` line joins are marked separately. The test records
Lima diagnostics and reference rejections. It runs under Bun and Node in the gate. [Test](test/frontmatter.test.ts) · [YAML boundary](../docs/lima-spec.md#11-versions-and-the-yaml-boundary)

A second test reads, with non-strict `parseCore`, generated documents built inside the grammar that non-strict
Lima shares with YAML: block and flow collections, literal and folded block scalars, loose date-times, implicit
pairs in flow sequences, and whitespace other than space and tab wherever it is text in both languages. Every
document counts. Lima must report exactly the warnings its forms owe, js-yaml must accept the document, and the
values must agree. An instant has whole seconds, so the comparison drops js-yaml's fraction. js-yaml's timestamp
type reads an offset without its colon (`+0100`) as text, so the reference reads that document with the colon
inserted. The same file pins, value against value, the documents where the two readers part by intent. Set
`LIMA_SHARED_DOCUMENTS_PER_SEED` for a longer run. [Test](test/shared.test.ts) · [Generator](test/shared-generator.ts) · [YAML boundary](../docs/lima-spec.md#11-versions-and-the-yaml-boundary)

A third test reads generated documents that combine that whitespace with comments, quotes, closers, keys, items
and block scalars, many of them malformed. Every recovery warns, so where js-yaml accepts a document that Lima
reads with whitespace warnings only, their values must agree. It counts the documents that need another Lima
recovery and the reasons js-yaml refuses. Set `LIMA_WHITESPACE_DOCUMENTS_PER_SEED` for a longer run.
[Test](test/whitespace.test.ts) · [Whitespace](../docs/lima-spec.md#1-values-and-source-coordinates)

A fourth test needs no YAML reader. Over the documents of the cross-reader differential, with references and
partials, a non-strict call that reports no warning returns what strict mode returns, and one that returns where
strict mode refuses has reported a warning. Set `LIMA_RECOVERY_DOCUMENTS_PER_SEED` for a longer run.
[Test](test/recovery.test.ts) · [Diagnostics](../docs/lima-spec.md#10-diagnostics)

From `compat/` run `bun run test` or `bun run test:node`.

## Reports

- `bun run run` compares the repository's hand-authored front matter samples using the earlier
  report's settings, `strict: false` and js-yaml's `YAML11_SCHEMA`. Add `--json` for individual
  outcomes and path-level differences. One sample differs by intent: Lima reads Jekyll's
  `2023-11-04 09:00:00 -0500` as an instant, js-yaml as text. [Sample inventory](../fixtures/frontmatter-samples/)
- `bun scripts/measure-front-matter.ts` from the repository root compares public documentation
  repositories using strict Core and the differential test's reference YAML. This survey needs
  network access. [Method and dated results](../docs/migrating-from-yaml.md#measured-front-matter)
