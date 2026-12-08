# Comparing Lima front matter with YAML

The differential test reads generated and hand-authored documents with strict `parseCore` and
js-yaml's YAML 1.2 core schema plus the YAML 1.1 timestamp type. Where both readers accept the
document, their values must agree. Lima `^^` line joins are marked separately. The test records
Lima diagnostics and reference rejections. It runs under Bun and Node in the gate. [Test](test/frontmatter.test.ts) · [YAML boundary](../docs/lima-spec.md#11-versions-and-the-yaml-boundary)

A second test reads generated documents that combine whitespace other than space and tab with comments, quotes,
closers, keys, items and block scalars, now with non-strict `parseCore`. Lima reads that whitespace as text, as
YAML does, so where js-yaml accepts a document that Lima reads with whitespace warnings only, their values must
agree. Some Lima recoveries warn nothing, so a document counts only if strict Lima also accepts it with each such
character replaced by a letter. It counts documents that need another Lima recovery and the reasons js-yaml
refuses. Set
`LIMA_WHITESPACE_DOCUMENTS_PER_SEED` for a longer run. [Test](test/whitespace.test.ts) · [Whitespace](../docs/lima-spec.md#1-values-and-source-coordinates)

From `compat/` run `bun run test` or `bun run test:node`.

## Reports

- `bun run run` compares the repository's hand-authored front matter samples using the earlier
  report's settings, `strict: false` and js-yaml's `YAML11_SCHEMA`. Add `--json` for individual
  outcomes and path-level differences. [Sample inventory](../fixtures/frontmatter-samples/)
- `bun scripts/measure-front-matter.ts` from the repository root compares public documentation
  repositories using strict Core and the differential test's reference YAML. This survey needs
  network access. [Method and dated results](../docs/migrating-from-yaml.md#measured-front-matter)
