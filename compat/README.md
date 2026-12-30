# Comparing Lima front matter with YAML

## YAML test suite

The comparison covers 161 cases from the YAML test suite at tag `data-2022-01-17`.
Select each `test.event` with exactly one `+DOC` whose next event is a block `+MAP` (without `{}`). Exclude
T833, a malformed flow mapping. Refusals whose events never reach a block `+MAP` fall outside the selection,
including 9KBC, CXX2, Y79Y/006–009, C2SP and 2CMS. The full selection was checked once against the tag.
Each selected case or numbered subcase is kept in full under its upstream ID, and the gate checks its event
stream against the rule.
[Upstream suite](https://github.com/yaml/yaml-test-suite/tree/data-2022-01-17) · [Local cases and licence](yaml-test-suite/)

The test calls `parseCore` in both modes. An `error` marker takes precedence over `in.json`. The 14 cases with
neither file are valid YAML with null or collection keys. Lima requires string keys, so it must refuse or warn.
A Lima instant matches a suite JSON string when the §11 reference schema reads the string as that instant.
An equal value counts as equal even if Lima warned. A difference counts as diagnosed when Lima refuses the
document or warns anywhere in it. The gate checks the exact counts in each mode.

Every silent difference must match a named §11 exception and its exact Lima value. Three derived cases isolate
the value lines of 5U3A, S4GJ and X4QW so a warning elsewhere in the document cannot mask a silent acceptance.
Seven more test block mapping values starting with colon-space, flow punctuation, a percent sign or a literal
block scalar indicator.
Four further cases compare chomping at unterminated end of input. Literal clip follows L24T/01 and literal strip
follows 96NN/01. The suite has no folded case there. For folded clip and folded strip the comparison follows
YAML 1.2.2 §8.1.1.2, which supplies no final LF when the input ends without a break.
[Comparison and exceptions](test/yaml-test-suite.test.ts)

## Reader comparisons

The differential test reads generated and hand-authored documents with strict `parseCore` and
js-yaml's YAML 1.2 core schema plus the YAML 1.1 timestamp type. Where both readers accept the
document, their values must agree. Lima `^^` line joins are marked separately. The test records
Lima diagnostics and js-yaml rejections. A disagreement with js-yaml identifies a candidate to check against
the suite or the specification. It runs under Bun and Node in the gate. [Test](test/frontmatter.test.ts) · [YAML boundary](../docs/lima-spec.md#11-versions-and-the-yaml-boundary)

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

A fourth test holds the test of a plain key candidate (§3 step 4.5) against YAML readers. It builds number and date
spellings from their parts: one sign or two, digits, underscores, commas, points, exponents, base prefixes, groups
of base sixty, and dates with fields of one and of two digits before a clock and a zone. Each is the key of a
document of one entry, read by non-strict `parse`, by the `yaml` that the command-line checker bundles, as YAML 1.1
and as the core schema with timestamps, and by js-yaml with its YAML 1.1 schema and with the reference schema. No
spelling for which one of these readers returns a key other than the string of its spelling may be a plain key
candidate, and none that one of them rejects. The two are counted apart: a rejected document has no typed key. A
`name` and a typed key are keys by §3 step 3, also where a reader types them, and are not compared. One group of
spellings is pinned as open: an exponent with no digit and no point before it, such as `-e5` or `e+5`, is a number
for `yaml` as YAML 1.1 and a plain key candidate for Lima. Two readers that front matter tools use were run once
against such spellings and are not part of the test: goccy/go-yaml 1.19.2, which Hugo uses, and SafeYAML 1.0.5,
which Jekyll uses, read none of the candidates as anything other than the string of its spelling. Psych, called
directly, reads a candidate that starts with `:`, such as `:x`, as a Ruby symbol; that is neither a number nor a
date, so it is outside what the test promises. SafeYAML reads it as a string. [Test](test/plain-keys.test.ts)

From `compat/` run `bun run test` or `bun run test:node`.

## Reports

- `bun run run` compares the repository's hand-authored front matter samples using the earlier
  report's settings, `strict: false` and js-yaml's `YAML11_SCHEMA`. Add `--json` for individual
  outcomes and path-level differences. One sample differs by intent: Lima reads Jekyll's
  `2023-11-04 09:00:00 -0500` as an instant, js-yaml as text. [Sample inventory](../fixtures/frontmatter-samples/)
- `bun scripts/measure-front-matter.ts` from the repository root compares public documentation
  repositories using strict Core and the differential test's reference YAML. This survey needs
  network access. [Method and dated results](../docs/migrating-from-yaml.md#measured-front-matter)
