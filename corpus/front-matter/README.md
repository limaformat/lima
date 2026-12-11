# Front matter fences conformance cases

Each JSON file is one case: a Markdown file and how it splits at its front matter fences. The suite checks the companion specification, which says where a caller finds the text that Lima reads, apart from the language and its corpus. Run `bun src/front-matter.ts` from `corpus/runner` to load and check the suite. The TypeScript tests compare `splitFrontMatter` with each case under Bun and Node. [Front matter fences](../../docs/front-matter-fences.md) · [Case schema](../schema/front-matter.schema.json) · [Loader](../runner/src/front-matter.ts)

With `--probe <command>`, the loader runs every case through the probe program of an implementation, as the Lima 2.1 suite runs through it, and `bun src/front-matter-differential.ts --probe <command>` compares the split of generated Markdown files between the TypeScript reference and that probe. A binding that does not split yet declares so in its probe, and the runs count its cases and files as not expressible. [Probe protocol](../lima-2/protocol.md#splitting-at-the-front-matter-fences)

## Rules

The companion's rules are named as the [Lima 2.1 cases](../lima-2/README.md#rule-and-example-identifiers) name the specification's: a step of a numbered list is `2/step-3/visit-the-following-lines`, and a row of a rule table is `3/kind-2/present`. The loader reads them with the same checker and its own classification of the companion's forms. Every rule is cited by a case, and every citation names a rule.

## Reading a case

- The filename is the case `id` followed by `.json`. A member name repeated within one object is refused. Every case specifies `specVersion` as `1.0`, cites one or more `rules` and may explain itself in `notes`.
- `input` is the whole file as a JSON string. A case file holds printable ASCII and LF only, so the input writes a byte order mark, a CR, a tab and every character beyond ASCII as an escape that shows.
- `expect` gives the result. `kind` is `none`, `present` or `malformed`. A `none` result gives the `body`, which is the whole input. A `present` result gives the `document` and the `body`, and the positions `documentStart`, `documentEnd` and `bodyStart`. A `malformed` result gives its `finding`: the `id` `frontmatter/unclosed`, its `line` and its `column`. No case compares the hint, whose wording is free.
- A position is a one-based `line` and a `column` in Unicode code points, as the companion states it (§4). Each is a JSON string holding its decimal spelling, as in the Lima 2.1 cases, and a position lies on a line of the input, at most one column after its last character. A binding converts a position to the offsets of its own strings. The TypeScript tests compare the UTF-16 offsets of `splitFrontMatter` with the positions, converted by the loader without the splitter's code. A probe goes the other way and reports the positions of its binding's offsets.
- `parseCore`, on a `present` case, reads its document. It cites the rules of the Lima specification that the reading shows and gives its outcomes as `expect` gives them in a Lima 2.1 case. The loader checks the reading as that case, with the document as its input and `parseCore` as its entry point, so the Lima 2.1 schema and decoder check it. These cases show that the line break before the closing fence reaches the reader. A run through a probe reads the document that the probe's own split returned.

## Conformance matrix

The suite aims at one thing: every distinction that the companion makes has a case that shows it. It does not aim at refusing every faulty splitter that someone can think of. Each row below is one distinction of a rule, the cases that witness it, and the member of the result that a splitter without the distinction gets wrong. A witness cites the rule of its row, every rule has a row and every case stands in one: the loader checks all three, so a case that is added or removed changes this table.

| Rule | Distinction | Witnesses | A splitter without it gets wrong |
| --- | --- | --- | --- |
| `2/step-1/read-physical-lines-from` | LF ends a line. | `line-feed-breaks` | `kind` |
| `2/step-1/read-physical-lines-from` | CRLF is one line break, not two. | `crlf-breaks`, `supplementary-character-before-positions` | `documentStart`, `documentEnd`, `bodyStart` |
| `2/step-1/read-physical-lines-from` | A lone CR ends a line, also a fence line in a file whose other lines end in LF. | `lone-cr-breaks`, `mixed-line-breaks`, `lone-cr-ends-fences-beside-line-feeds` | `kind` |
| `2/step-1/read-physical-lines-from` | The end of the input ends the last line: a line without a line break is a line, and an empty input is one empty line. | `padded-closer-at-end-of-input`, `empty-input` | `kind` |
| `2/step-1/read-physical-lines-from` | No other character ends a line: not a vertical tab, a form feed, U+001C to U+001E, U+0085, U+2028 or U+2029. | `line-separator-is-no-line-break`, `only-cr-and-lf-end-a-line` | `kind`, `document` |
| `2/step-2/on-the-first-line` | Three hyphens on the first line open. | `three-hyphen-opener-and-closer` | `kind` |
| `2/step-2/on-the-first-line` | Fewer or more hyphens do not. | `opener-two-hyphens`, `opener-fourth-hyphen` | `kind` |
| `2/step-2/on-the-first-line` | Three of another character do not. | `opener-plus-signs`, `opener-asterisks` | `kind` |
| `2/step-2/on-the-first-line` | The three hyphens stand in a row: hyphens apart, and two hyphens and another character, do not open. | `opener-hyphens-apart`, `opener-third-character-is-no-hyphen` | `kind` |
| `2/step-2/on-the-first-line` | Spaces alone, tabs alone, or both in any order may follow the hyphens, in any number. | `opener-trailing-padding`, `opener-long-mixed-padding`, `fences-padded-with-spaces-alone`, `fences-padded-with-tabs-alone` | `kind` |
| `2/step-2/on-the-first-line` | No other whitespace and no control character is padding. | `non-ascii-space-after-opener`, `form-feed-after-opener`, `line-separator-is-no-line-break` | `kind` |
| `2/step-2/on-the-first-line` | The whole line is compared: text after the hyphens or after the padding makes it no fence line. | `opener-text-after-hyphens`, `opener-padding-then-text` | `kind` |
| `2/step-2/on-the-first-line` | An indented first line does not open. | `indented-opener` | `kind` |
| `2/step-2/on-the-first-line` | One leading U+FEFF is passed over. | `byte-order-mark-before-opener`, `unclosed-after-byte-order-mark`, `supplementary-character-before-positions` | `kind` |
| `2/step-2/on-the-first-line` | Only one, and only on the first line. | `second-byte-order-mark`, `byte-order-mark-before-closer-stays-in-document` | `kind` |
| `2/step-2/on-the-first-line` | Only the first line opens: not a fence line after a blank line or after prose. | `blank-line-before-opener`, `prose-before-opener`, `markdown-without-front-matter`, `empty-input` | `kind` |
| `2/step-3/visit-the-following-lines` | The first fence line after the opener closes, and a later one is a line of the body. | `closer-is-the-first-fence-line`, `thematic-break-after-adjacent-fences` | `document`, `body` |
| `2/step-3/visit-the-following-lines` | Also the line right after the opener. | `adjacent-fences` | `kind` |
| `2/step-3/visit-the-following-lines` | A closer may have padding: spaces alone, tabs alone, or both in any order, in any number. | `three-hyphen-opener-and-closer`, `closer-trailing-padding`, `closer-long-mixed-padding`, `fences-padded-with-spaces-alone`, `fences-padded-with-tabs-alone` | `kind` |
| `2/step-3/visit-the-following-lines` | An indented `---` stays in the document, in a literal and in a folded block scalar. | `indented-fence-in-block-scalar`, `indented-fence-in-folded-block-scalar` | `document` |
| `2/step-3/visit-the-following-lines` | `...` stays in the document. | `closer-dots-stay-in-document` | `document` |
| `2/step-3/visit-the-following-lines` | Fewer or more hyphens stay in the document. | `shorter-hyphen-runs-stay-in-document`, `closer-fourth-hyphen-stays-in-document` | `document` |
| `2/step-3/visit-the-following-lines` | Three of another character stay in the document. | `other-markers-stay-in-document` | `document` |
| `2/step-3/visit-the-following-lines` | Hyphens apart, and two hyphens and another character, stay in the document. | `interrupted-hyphens-stay-in-document` | `document` |
| `2/step-3/visit-the-following-lines` | Hyphens with text after them stay in the document. | `closer-text-after-hyphens-stays-in-document` | `document` |
| `2/step-3/visit-the-following-lines` | Hyphens followed by other whitespace, a control character or a character that ends a line elsewhere stay in the document. | `non-ascii-space-after-closer-stays-in-document`, `control-characters-after-closer-stay-in-document`, `only-cr-and-lf-end-a-line` | `document` |
| `2/step-4/on-a-closer-the` | The document keeps the last line break before the closing line. The reading of a folded body shows it. | `folded-after-split`, `literal-clip-after-split`, `literal-strip-after-split` | `document` |
| `2/step-4/on-a-closer-the` | The body starts after the closing line and its line break, whichever of the three it is and whatever pads the closer. | `line-feed-breaks`, `crlf-breaks`, `lone-cr-breaks`, `closer-trailing-padding`, `closer-long-mixed-padding` | `body` |
| `2/step-4/on-a-closer-the` | The document may be empty. | `adjacent-fences` | `document` |
| `2/step-4/on-a-closer-the` | The body may be empty. | `three-hyphen-opener-and-closer` | `body` |
| `2/step-4/on-a-closer-the` | A closing line at the end of the input, without a line break, closes, with and without padding. | `closer-at-end-of-input`, `padded-closer-at-end-of-input` | `kind` |
| `2/step-4/on-a-closer-the` | The document and the body are the text of the input, unchanged: U+0000 stays, and a decomposed character stays decomposed. | `nul-stays-in-document-and-body`, `decomposed-character-stays-decomposed` | `document`, `body` |
| `2/step-5/at-the-end-of` | An opener without a closer is malformed, and not a file without front matter. | `opener-without-closer`, `unclosed-after-byte-order-mark`, `byte-order-mark-before-closer-stays-in-document` | `kind` |
| `2/step-5/at-the-end-of` | Also an input that is only `---`, with or without a line break. | `lone-opener-with-line-break`, `lone-opener-without-line-break` | `kind` |
| `3/kind-1/none` | A `none` result holds the whole input as its body, including a leading U+FEFF. | `second-byte-order-mark`, `markdown-without-front-matter`, `opener-two-hyphens`, `opener-plus-signs`, `opener-asterisks`, `form-feed-after-opener` | `body` |
| `3/kind-2/present` | A `present` result holds the document, the body and their positions. | `line-feed-breaks`, `byte-order-mark-before-opener`, `nul-stays-in-document-and-body`, `decomposed-character-stays-decomposed` | `document`, `body`, `documentStart`, `documentEnd`, `bodyStart` |
| `3/kind-3/malformed` | A `malformed` result holds its finding, with the identifier `frontmatter/unclosed`. | `opener-without-closer`, `lone-opener-with-line-break`, `lone-opener-without-line-break` | `finding` |
| `4/step-1/the-document-starts-at` | The document starts at line 2, column 1, also after a byte order mark and where the document is empty. | `adjacent-fences`, `byte-order-mark-before-opener`, `supplementary-character-before-positions` | `documentStart` |
| `4/step-2/the-document-ends-at` | The document ends at column 1 of the closing line. | `closer-at-end-of-input`, `supplementary-character-before-positions` | `documentEnd` |
| `4/step-2/the-document-ends-at` | The body starts at column 1 of the line after the closing line, or at the end of the input, after the closer and its padding. | `supplementary-character-before-positions`, `closer-at-end-of-input`, `padded-closer-at-end-of-input` | `bodyStart` |
| `4/step-3/a-position-at-line` | A line of the document is that line of the input, counted with each of the three line breaks, and a supplementary character before a boundary moves neither its line nor its column. | `mixed-line-breaks`, `supplementary-character-before-positions` | `documentEnd`, `bodyStart` |
| `4/step-4/the-finding-of-a` | The finding lies at line 1, column 1. | `opener-without-closer` | `finding` |
| `4/step-4/the-finding-of-a` | After a leading U+FEFF it lies at column 2. | `unclosed-after-byte-order-mark` | `finding` |

No case can show that a column counts code points and not UTF-16 code units. Every boundary of a result lies at the start of a line or after the hyphens and the padding of a closing line, and a finding after a byte order mark at most, so no character beyond the Basic Multilingual Plane stands before one on its line. The test of the worked example in `js/test/front-matter.test.ts` checks a column after such a character. A column in UTF-8 bytes is shown: after a byte order mark, which is three bytes, the finding of `unclosed-after-byte-order-mark` stands at column 2.

A requirement of the companion that turns out to have no witness becomes a case and a row here. The [differential run](../lima-2/protocol.md#differential-run) looks for interactions of these distinctions that no row names, and the [design notes](../../docs/corpus-design/README.md#14-differential-test) say when one of its findings reopens the generator.
