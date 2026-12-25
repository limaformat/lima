# Comparing Lima front matter with YAML

The differential test reads generated and hand-authored documents with strict `parseCore` and
js-yaml's YAML 1.2 core schema plus the YAML 1.1 timestamp type. Where both readers accept the
document, their values must agree. Lima `^^` line joins are marked separately. The test records
Lima diagnostics and reference rejections. It runs under Bun and Node in the gate. [Test](test/frontmatter.test.ts) · [YAML boundary](../docs/lima-spec.md#11-versions-and-the-yaml-boundary)

A second test reads, with non-strict `parseCore`, generated documents built inside the grammar that non-strict
Lima shares with YAML: block and flow collections, literal and folded block scalars, loose date-times, implicit
pairs in flow sequences, quoted values that close on a later line, the scalars of YAML that Lima reads with YAML's
value, plain keys, and whitespace other than space and tab wherever it is text in both languages. Every
document counts, and value equality is claimed for this grammar only. Lima must report exactly the warnings the
generator expects, those of its six forms and one for each reported whitespace character, js-yaml must accept the
document, and the values must agree. An instant has whole seconds, so the comparison drops js-yaml's fraction.
js-yaml's timestamp type reads an offset without its colon (`+0100`) as text, so the reference reads that document
with the colon inserted. A folded `>` body whose last line ends the input without a line break is left out:
js-yaml supplies a final break there, which YAML 1.2.2 and Lima do not, and the conformance corpus pins that
spelling beside the cases of the YAML test suite. Three spellings of a quoted value over several lines are left out
for the same reason: js-yaml drops an empty line after an escaped line break, which YAML 1.2.2 reads as a line
feed, and it accepts a tab on an empty line that has fewer spaces than the text needs and a later line that holds
only an escaped line break, where YAML 1.2.2 rejects the scalar. Lima follows YAML 1.2.2 in all three, and the
conformance corpus pins them. The same file pins, value against value, the documents where the two readers part.
Set `LIMA_SHARED_DOCUMENTS_PER_SEED` for a longer run. [Test](test/shared.test.ts) · [Generator](test/shared-generator.ts) · [YAML boundary](../docs/lima-spec.md#11-versions-and-the-yaml-boundary)

A third test needs no YAML reader. Its documents come from the cross-reader differential, with references and
partials: the strict generator's, the grammar above, and a generator that combines whitespace other than space and
tab with comments, quotes, closers, keys, items and block scalars, many of them malformed. A non-strict call that
reports no warning returns what strict mode returns, and one that returns where strict mode refuses has reported
a warning. A reading with whitespace warnings only can still differ from YAML's, as `^^` in a literal body does.
Set `LIMA_RECOVERY_DOCUMENTS_PER_SEED` for a longer run.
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
